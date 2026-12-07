import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  Map as MapLibre,
  ScaleControl,
  type GeoJSONSource,
  type LngLatBoundsLike,
  type Map as MapLibreMap,
  type MapLayerMouseEvent,
  type MapMouseEvent,
  type PaddingOptions,
} from 'maplibre-gl';
import type { FeatureCollection, LineString } from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import './setupMaplibre';
import { Camera, Construction, Droplets, Leaf, Minus, OctagonX, Plus, BrushCleaning } from 'lucide-react';
import type { Dataset } from '../data/types';
import type { LonLat, RunResult } from '../engine/types';
import { useI18n } from '../i18n/i18n';
import { fmtNum, fmtPct, withUnit } from '../lib/format';
import { growBBox, midpoint } from '../lib/geo';
import { arykStreet, nodeLabel } from '../lib/labels';
import type { Selection } from '../state/simState';
import { isBasemapError, watchBasemap, type BasemapState } from './basemap';
import { BASEMAP_ENABLED } from './cityBasemap';
import { HtmlMarker } from './HtmlMarker';
import { readMapTokens } from './mapTokens';
import { ParticleOverlay } from './particles';
import { pickStreetLabels } from './streetLabels';
import { declutterChips, zoneDiameter } from './zoneChips';
import { buildStyle, CHEVRON_IMAGE, chevronImage, LAYER, SRC } from './style';
import type { MessageKey } from '../i18n/i18n';

const MIN_ZOOM = 12.5;
const MAX_ZOOM = 18;
// Wide enough for a fit with large overlay padding (legend, sheet) without maxBounds clamping it.
const MAX_BOUNDS_MARGIN_M = 2000;
/** With the city basemap drawn: zoom out to the whole city for context (the start frame stays the area). */
const CITY_MIN_ZOOM = 11;
const CITY_MARGIN_M = 15_000;
const LABEL_MIN_ZOOM = 13.5;
const PULSE_MAX = 8;
const FLY = { zoom: 16.5, duration: 1400 } as const;
const FIT_POINTS_MAX_ZOOM = 16.5;
const POINT_MARGIN = 40;
/** zone circle radius plus its volume chip above the anchor */
const POINT_MARGIN_TOP = 72;

/**
 * Top-down frame of `bounds` with `padding` measured from the screen edges. MapLibre 6 adds
 * fitBounds padding to the map's current padding (left there by the last flyTo), so the camera
 * is computed with `absolutePadding` and applied with easeTo, pitch and bearing reset.
 */
function frame(map: MapLibreMap, bounds: LngLatBoundsLike, padding: PaddingOptions, duration: number, maxZoom?: number): void {
  const camera = map.cameraForBounds(bounds, { padding, absolutePadding: true, bearing: 0, pitch: 0, ...(maxZoom ? { maxZoom } : {}) });
  if (!camera) return;
  map.stop();
  map.easeTo({ ...camera, padding, bearing: 0, pitch: 0, duration });
}

/** MapLibre UI strings (canvas label, attribution toggle, scale units) in the interface language. */
function mapLocale(t: (key: MessageKey) => string): Record<string, string> {
  return {
    'Map.Title': t('map.aria'),
    'AttributionControl.ToggleAttribution': t('map.attribution.toggle'),
    'NavigationControl.ZoomIn': t('map.zoomIn'),
    'NavigationControl.ZoomOut': t('map.zoomOut'),
    'Marker.Title': t('map.marker'),
    'ScaleControl.Meters': t('unit.m'),
    'ScaleControl.Kilometers': t('unit.km'),
  };
}

export interface CameraOptions {
  duration?: number;
  zoom?: number;
  pitch?: number;
  curve?: number;
  linear?: boolean;
  /** Overrides the screen padding (e.g. room for the jury caption). */
  padding?: PaddingOptions;
}

export interface FitOptions {
  duration?: number;
  padding?: PaddingOptions;
  maxZoom?: number;
}

export interface MapHandle {
  flyTo: (at: LonLat, options?: CameraOptions) => void;
  /** The whole network, top-down (pitch 0, bearing 0). `home: true` is exactly the start frame. */
  fitArea: (options?: FitOptions & { home?: boolean }) => void;
  /** Frame a set of points top-down, e.g. a clogged aryk together with the zone it floods. */
  fitPoints: (points: readonly LonLat[], options?: FitOptions) => void;
  /** Cancel any running camera animation. */
  stop: () => void;
  edgeMidpoint: (edgeId: string) => LonLat | null;
}

interface MapViewProps {
  dataset: Dataset;
  result: RunResult;
  selection: Selection;
  culprits: readonly string[];
  padding: PaddingOptions;
  /** Padding of the start frame (no card, no caption): the frame the jury scenario returns to. */
  homePadding: PaddingOptions;
  mobile: boolean;
  reducedMotion: boolean;
  /** Markers of recommendations are shown only after the jury step or when the list is open. */
  showRecMarkers: boolean;
  activeZone: string | null;
  interactive: boolean;
  onSelectEdge: (id: string | null) => void;
  onSelectZone: (id: string) => void;
  /** First complete frame drawn: the network is on screen and clickable. */
  onReady?: () => void;
  /** Attribution folded to its (i) button: phones, narrow desktops, or an open segment card. */
  compactAttribution: boolean;
  /** Point-picking mode (photo check): a click reports its point instead of selecting an aryk. */
  onPickPoint?: ((at: LonLat) => void) | null;
  /** Marker of the checked photo. */
  photoPin?: PhotoPin | null;
}

export interface PhotoPin {
  at: LonLat;
  kind: 'draft' | 'pilot' | 'city';
  /** Shown next to the marker (outside the pilot area). */
  caption: string | null;
}

/** OSM (+ elevation source) attribution from the graph's meta; the optional raster brings its own. */
function dataAttribution(graph: Dataset['graph']): string {
  const fromMeta = graph.meta.attribution;
  return typeof fromMeta === 'string' && fromMeta.trim() ? fromMeta : '© OpenStreetMap contributors';
}


export const MapView = forwardRef<MapHandle, MapViewProps>(function MapView(props, ref) {
  const {
    dataset,
    result,
    selection,
    culprits,
    padding,
    homePadding,
    mobile,
    reducedMotion,
    showRecMarkers,
    activeZone,
    interactive,
    onSelectEdge,
    onSelectZone,
    onReady,
    compactAttribution,
    onPickPoint = null,
    photoPin = null,
  } = props;
  const { t, lang } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const particlesRef = useRef<ParticleOverlay | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [zoom, setZoom] = useState(14);
  const [viewKey, setViewKey] = useState(0);
  const resultRef = useRef(result);
  resultRef.current = result;
  const paddingRef = useRef(padding);
  paddingRef.current = padding;
  const homePaddingRef = useRef(homePadding);
  homePaddingRef.current = homePadding;
  const tRef = useRef(t);
  tRef.current = t;
  /** Camera request made before the first frame (a list row, a scenario chip): the latest one runs on load. */
  const pendingCamera = useRef<((instance: MapLibreMap) => void) | null>(null);
  const handlers = useRef({ onSelectEdge, onSelectZone, onReady, interactive, onPickPoint });
  handlers.current = { onSelectEdge, onSelectZone, onReady, interactive, onPickPoint };
  const [basemap, setBasemap] = useState<BasemapState>('local');

  const { graph, bbox, background, buildings } = dataset;
  const tokens = useMemo(() => readMapTokens(), []);
  const labels = useMemo(() => pickStreetLabels(graph, lang), [graph, lang]);

  // --- map lifecycle -------------------------------------------------------
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const instance = new MapLibre({
      container,
      style: buildStyle({ graph, background, buildings, bbox, tokens, reducedMotion }),
      bounds: bbox as LngLatBoundsLike,
      fitBoundsOptions: { padding: homePaddingRef.current },
      locale: mapLocale(tRef.current),
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      // Fixed for the map's life (see basemap.ts): city-wide when the basemap may be drawn.
      maxBounds: growBBox(bbox, BASEMAP_ENABLED ? CITY_MARGIN_M : MAX_BOUNDS_MARGIN_M) as LngLatBoundsLike,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: true, customAttribution: dataAttribution(graph) },
      keyboard: true,
    });
    instance.touchZoomRotate.disableRotation();
    instance.addControl(new ScaleControl({ unit: 'metric', maxWidth: 96 }), 'bottom-right');
    // Registered before 'load' so MapLibre does not log expected basemap tile failures
    // (offline mode is handled by watchBasemap). Any other error is still reported.
    instance.on('error', (e: object) => {
      if (!isBasemapError(e)) console.error((e as { error?: unknown }).error ?? e);
    });

    let stopBasemap: (() => void) | null = null;
    // The reduced-motion chevron layer asks for its icon before 'load'; supply it on demand.
    instance.setMissingStyleImageResolver((id) => {
      if (id !== CHEVRON_IMAGE || instance.hasImage(id)) return;
      const image = chevronImage();
      if (image) instance.addImage(id, image, { sdf: true, pixelRatio: 2 });
    });
    instance.on('load', () => {
      // Overlays (legend, sheet) are measured after the map was created: fit again with the
      // padding as it is now, without animation.
      instance.fitBounds(bbox as LngLatBoundsLike, { padding: homePaddingRef.current, absolutePadding: true, duration: 0 });
      pendingCamera.current?.(instance);
      pendingCamera.current = null;
      stopBasemap = watchBasemap(instance, { tokens, minZoom: { local: MIN_ZOOM, city: CITY_MIN_ZOOM }, onChange: setBasemap });
      setZoom(instance.getZoom());
      setMap(instance);
      handlers.current.onReady?.();
    });
    instance.on('zoomend', () => setZoom(instance.getZoom()));
    // Relative screen positions of markers change only with zoom and pitch (not with panning).
    instance.on('pitchend', () => setViewKey((n) => n + 1));
    instance.on('resize', () => setViewKey((n) => n + 1));

    let hovered: string | null = null;
    const setHover = (id: string | null) => {
      if (hovered === id) return;
      if (hovered) instance.setFeatureState({ source: SRC.aryks, id: hovered }, { hover: false });
      hovered = id;
      if (id) instance.setFeatureState({ source: SRC.aryks, id }, { hover: true });
      instance.getCanvas().style.cursor = id ? 'pointer' : '';
    };
    const featureId = (e: MapLayerMouseEvent): string | null => {
      const id = e.features?.[0]?.properties?.id;
      return typeof id === 'string' ? id : null;
    };
    instance.on('mousemove', LAYER.hit, (e: MapLayerMouseEvent) => handlers.current.interactive && !handlers.current.onPickPoint && setHover(featureId(e)));
    instance.on('mouseleave', LAYER.hit, () => setHover(null));
    instance.on('click', (e: MapMouseEvent) => {
      if (!handlers.current.interactive) return;
      const pick = handlers.current.onPickPoint;
      if (pick) {
        pick([e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      const hit = instance.queryRenderedFeatures(e.point, { layers: [LAYER.hit] })[0];
      const id = hit?.properties?.id;
      handlers.current.onSelectEdge(typeof id === 'string' ? id : null);
    });

    return () => {
      stopBasemap?.();
      setMap(null);
      instance.remove();
    };
    // Created once per dataset; motion preference changes are applied by the effect below.
  }, [graph, background, buildings, bbox, tokens]);

  // --- language: MapLibre's own labels (canvas, attribution button) ------------------
  useEffect(() => {
    if (!map) return;
    const container = map.getContainer();
    map.getCanvas().setAttribute('aria-label', t('map.aria'));
    const toggle = container.querySelector('.maplibregl-ctrl-attrib-button');
    toggle?.setAttribute('aria-label', t('map.attribution.toggle'));
    toggle?.setAttribute('title', t('map.attribution.toggle'));
  }, [map, t]);

  // The attribution starts unfolded where there is room and folds the way MapLibre itself does
  // (after the first drag). Once the user has dragged the map or used the (i) button, it is
  // never unfolded again on its own. Where there is no room it is folded; the licence stays one
  // tap away behind the (i) button.
  const attribTouched = useRef(false);
  useEffect(() => {
    if (!map) return undefined;
    const button = map.getContainer().querySelector('.maplibregl-ctrl-attrib-button');
    const touch = () => {
      attribTouched.current = true;
    };
    button?.addEventListener('click', touch);
    map.once('drag', touch);
    return () => {
      button?.removeEventListener('click', touch);
      map.off('drag', touch);
    };
  }, [map]);
  useEffect(() => {
    if (!map) return;
    const attrib = map.getContainer().querySelector<HTMLDetailsElement>('details.maplibregl-ctrl-attrib');
    if (!attrib) return;
    if (compactAttribution) {
      attrib.open = false;
      attrib.classList.remove('maplibregl-compact-show');
    } else if (!attribTouched.current) {
      attrib.open = true;
      attrib.classList.add('maplibregl-compact-show');
    }
  }, [map, compactAttribution]);

  // --- reduced motion: particles vs chevrons ---------------------------------
  useEffect(() => {
    if (!map) return;
    map.setLayoutProperty(LAYER.chevrons, 'visibility', reducedMotion ? 'visible' : 'none');
    if (reducedMotion) return;
    // Right above the WebGL canvas, below the HTML markers that MapLibre adds to the same container.
    const canvas = document.createElement('canvas');
    canvas.className = 'map-particles';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.dataset.testid = 'particles';
    const host = map.getCanvasContainer();
    host.insertBefore(canvas, map.getCanvas().nextSibling);
    const overlay = new ParticleOverlay(map, canvas, graph, { mobile, tokens });
    particlesRef.current = overlay;
    overlay.update(graph, resultRef.current);
    overlay.start();
    return () => {
      overlay.destroy();
      canvas.remove();
      particlesRef.current = null;
    };
  }, [map, graph, mobile, reducedMotion, tokens]);

  // --- result → feature states and particles ----------------------------------
  useEffect(() => {
    if (!map) return;
    for (const a of graph.aryks) {
      map.setFeatureState({ source: SRC.aryks, id: a.id }, { load: result.edges[a.id]?.load ?? 0 });
    }
    const minFlow = dataset.params.street_flow_min_lps;
    const shown = result.surface_links.filter((l) => l.flow_lps >= minFlow && l.street_id !== null);
    const qMax = result.surface_links.reduce((m, l) => (l.flow_lps >= minFlow ? Math.max(m, l.flow_lps) : m), 0);
    const qn = new Map(shown.map((l) => [l.street_id as string, qMax > 0 ? Math.min(l.flow_lps / qMax, 1) : 0]));
    for (const s of graph.streets) map.setFeatureState({ source: SRC.streets, id: s.id }, { qn: qn.get(s.id) ?? 0 });
    // Links without a street between their nodes: a straight line (architecture §6.2).
    const direct = result.surface_links.filter((l) => l.flow_lps >= minFlow && l.street_id === null);
    const lines: FeatureCollection<LineString> = {
      type: 'FeatureCollection',
      features: direct.flatMap((l) => {
        const a = graph.nodeById.get(l.from);
        const b = graph.nodeById.get(l.to);
        if (!a || !b) return [];
        return [{
          type: 'Feature' as const,
          properties: { qn: qMax > 0 ? Math.min(l.flow_lps / qMax, 1) : 0 },
          geometry: { type: 'LineString' as const, coordinates: [[a.lon, a.lat], [b.lon, b.lat]] },
        }];
      }),
    };
    map.getSource<GeoJSONSource>(SRC.directWater)?.setData(lines);
    particlesRef.current?.update(graph, result);
  }, [map, graph, result, dataset.params.street_flow_min_lps, reducedMotion]);

  const selectedEdge = selection?.type === 'edge' ? selection.id : null;
  useEffect(() => {
    if (!map || !selectedEdge) return;
    map.setFeatureState({ source: SRC.aryks, id: selectedEdge }, { selected: true });
    return () => {
      if (map.getSource(SRC.aryks)) map.setFeatureState({ source: SRC.aryks, id: selectedEdge }, { selected: false });
    };
  }, [map, selectedEdge]);

  useEffect(() => {
    if (!map) return;
    for (const id of culprits) map.setFeatureState({ source: SRC.aryks, id }, { culprit: true });
    return () => {
      if (!map.getSource(SRC.aryks)) return;
      for (const id of culprits) map.setFeatureState({ source: SRC.aryks, id }, { culprit: false });
    };
  }, [map, culprits]);

  // --- imperative camera ----------------------------------------------------------
  useImperativeHandle(ref, (): MapHandle => {
    const camera = (move: (instance: MapLibreMap) => void) => {
      if (map) move(map);
      else pendingCamera.current = move;
    };
    return {
      flyTo: (at, o = {}) =>
        camera((m) => {
          const options = { center: at, zoom: o.zoom ?? FLY.zoom, pitch: o.pitch ?? 0, bearing: 0, padding: o.padding ?? paddingRef.current };
          if (reducedMotion) m.jumpTo(options);
          else if (o.linear) m.easeTo({ ...options, duration: o.duration ?? FLY.duration, easing: (x) => x });
          else m.flyTo({ ...options, duration: o.duration ?? FLY.duration, curve: o.curve ?? 1.42, essential: false });
        }),
      fitArea: (o = {}) =>
        camera((m) => {
          const padding = o.padding ?? (o.home ? homePaddingRef.current : paddingRef.current);
          frame(m, bbox as LngLatBoundsLike, padding, reducedMotion ? 0 : (o.duration ?? 1200), o.maxZoom);
        }),
      fitPoints: (points, o = {}) => {
        if (points.length === 0) return;
        const bounds = points.reduce<[number, number, number, number]>(
          ([w, s2, e, n], [lon, lat]) => [Math.min(w, lon), Math.min(s2, lat), Math.max(e, lon), Math.max(n, lat)],
          [Infinity, Infinity, -Infinity, -Infinity],
        );
        camera((m) => {
          const base = o.padding ?? paddingRef.current;
          // points are marker anchors: leave room for the markers drawn around them
          const padding = {
            top: (base.top ?? 0) + POINT_MARGIN_TOP,
            bottom: (base.bottom ?? 0) + POINT_MARGIN,
            left: (base.left ?? 0) + POINT_MARGIN,
            right: (base.right ?? 0) + POINT_MARGIN,
          };
          frame(m, bounds, padding, reducedMotion ? 0 : (o.duration ?? 1200), o.maxZoom ?? FIT_POINTS_MAX_ZOOM);
        });
      },
      stop: () => {
        pendingCamera.current = null;
        map?.stop();
      },
      edgeMidpoint: (id) => {
        const a = graph.arykById.get(id);
        return a ? midpoint(a.coords) : null;
      },
    };
  }, [map, bbox, graph, reducedMotion]);

  // --- derived marker data ----------------------------------------------------------
  const chips = useMemo(() => {
    if (!map) return new Map<string, { shown: boolean; extra: number }>();
    return declutterChips(
      result.zones.map((z) => {
        const p = map.project([z.lon, z.lat]);
        return { id: z.node_id, x: p.x, y: p.y, d: zoneDiameter(z.volume_m3, zoom), volume: z.volume_m3, text: withUnit(fmtNum(z.volume_m3), t('unit.m3')) };
      }),
    );
    // viewKey: re-project after pitch or resize; panning does not change relative positions.
  }, [map, result.zones, zoom, viewKey, t]);

  const clogMarkers = useMemo(
    () =>
      graph.aryks
        .map((a) => ({ aryk: a, k: result.edges[a.id]?.k_clog ?? 0 }))
        .filter((c) => c.k > 0)
        .map((c) => ({ ...c, at: midpoint(c.aryk.coords) })),
    [graph, result],
  );

  const recMarkers = useMemo(() => {
    if (!showRecMarkers) return [];
    const seen = new Set<string>();
    const out: { key: string; action: 'clean' | 'rebuild'; at: LonLat; street: string; edgeId: string | null }[] = [];
    for (const rec of result.recommendations) {
      const edgeId = rec.action === 'clean' ? rec.clean_edges[0]?.edge_id : rec.overloaded_edges[0]?.edge_id;
      const aryk = edgeId ? graph.arykById.get(edgeId) : undefined;
      const gapNode = rec.gap_nodes[0] ? graph.nodeById.get(rec.gap_nodes[0]) : undefined;
      const key = `${rec.action}:${edgeId ?? gapNode?.id ?? rec.node_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (aryk) out.push({ key, action: rec.action, at: midpoint(aryk.coords), street: arykStreet(graph, aryk.id, lang), edgeId: aryk.id });
      else if (gapNode) out.push({ key, action: rec.action, at: [gapNode.lon, gapNode.lat], street: nodeLabel(graph, gapNode.id, lang), edgeId: null });
    }
    return out;
  }, [showRecMarkers, result, graph, lang]);

  const streetName = (id: string) => arykStreet(graph, id, lang);

  return (
    <div className={`map-root ${onPickPoint ? 'is-picking' : ''}`} data-testid="map" data-ready={map ? 'true' : 'false'} data-basemap={basemap}>
      <div ref={containerRef} className="map-canvas" role="application" aria-label={t('map.aria')} />
      {map && (
        <>
          {zoom >= LABEL_MIN_ZOOM &&
            labels.map((l) => (
              <HtmlMarker key={l.name} map={map} lngLat={l.at} rotation={l.angle} className="street-label">
                <span aria-hidden="true">{l.name}</span>
              </HtmlMarker>
            ))}
          {clogMarkers.map(({ aryk, k, at }) => (
            <HtmlMarker key={`clog-${aryk.id}`} map={map} lngLat={at}>
              <button
                type="button"
                className={`marker-clog ${k >= 0.6 ? 'is-heavy' : ''}`}
                aria-label={t('clog.marker', { pct: fmtPct(k), street: streetName(aryk.id) })}
                data-testid="clog-marker"
                onClick={() => interactive && onSelectEdge(aryk.id)}
              >
                <span className="marker-clog__shape" aria-hidden="true">
                  {k >= 0.6 ? <OctagonX size={14} strokeWidth={2} /> : <Leaf size={14} strokeWidth={2} />}
                </span>
                <span className="marker-clog__label num">{withUnit(fmtPct(k), t('unit.pct'))}</span>
              </button>
            </HtmlMarker>
          ))}
          {recMarkers.map((m) => (
            <HtmlMarker key={m.key} map={map} lngLat={m.at}>
              <button
                type="button"
                className={`marker-rec is-${m.action}`}
                aria-label={t(m.action === 'clean' ? 'recs.marker.clean' : 'recs.marker.rebuild', { street: m.street })}
                data-testid={`rec-marker-${m.action}`}
                onClick={() => interactive && m.edgeId && onSelectEdge(m.edgeId)}
              >
                <span className="marker-rec__shape" aria-hidden="true">
                  {m.action === 'clean' ? <BrushCleaning size={16} strokeWidth={2} /> : <Construction size={16} strokeWidth={2} />}
                </span>
              </button>
            </HtmlMarker>
          ))}
          {result.zones.map((z, i) => {
            const d = zoneDiameter(z.volume_m3, zoom);
            const chip = chips.get(z.node_id) ?? { shown: true, extra: 0 };
            return (
              <HtmlMarker key={`zone-${z.node_id}`} map={map} lngLat={[z.lon, z.lat]}>
                <button
                  type="button"
                  className={`marker-zone ${activeZone === z.node_id ? 'is-active' : ''} ${i < PULSE_MAX ? 'is-pulsing' : ''}`}
                  style={{ ['--d' as string]: `${d}px`, ['--delay' as string]: `${i * 350}ms` }}
                  aria-label={t('zones.marker', { label: nodeLabel(graph, z.node_id, lang), volume: fmtNum(z.volume_m3) })}
                  data-testid="zone-marker"
                  onClick={() => interactive && onSelectZone(z.node_id)}
                >
                  <span className="marker-zone__circle" aria-hidden="true" />
                  {chip.shown && (
                    <span className="marker-zone__chip num" aria-hidden="true">
                      <Droplets size={12} strokeWidth={2} />
                      {withUnit(fmtNum(z.volume_m3), t('unit.m3'))}
                      {chip.extra > 0 && <span className="marker-zone__more">+{chip.extra}</span>}
                    </span>
                  )}
                </button>
              </HtmlMarker>
            );
          })}
          {photoPin && (
            <HtmlMarker key={`photo-${photoPin.kind}`} map={map} lngLat={photoPin.at} anchor="bottom">
              <div className={`marker-photo is-${photoPin.kind}`} role="img" aria-label={photoPin.caption ? `${t('photo.marker')}. ${photoPin.caption}` : t('photo.marker')} data-testid="photo-marker" data-kind={photoPin.kind}>
                <span className="marker-photo__pin" aria-hidden="true">
                  <Camera size={16} strokeWidth={2} />
                </span>
                {photoPin.caption && (
                  <span className="marker-photo__caption" aria-hidden="true">
                    {photoPin.caption}
                  </span>
                )}
              </div>
            </HtmlMarker>
          )}
        </>
      )}
      <div className="map-controls">
        <button type="button" className="btn-icon" aria-label={t('map.zoomIn')} onClick={() => map?.zoomIn()}>
          <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="btn-icon" aria-label={t('map.zoomOut')} onClick={() => map?.zoomOut()}>
          <Minus size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <span className="map-north" aria-hidden="true">
          {t('map.north')}
        </span>
      </div>
    </div>
  );
});
