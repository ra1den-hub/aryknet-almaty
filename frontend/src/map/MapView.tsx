import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Map as MapLibre, ScaleControl, type LngLatBoundsLike, type Map as MapLibreMap, type MapLayerMouseEvent, type MapMouseEvent, type PaddingOptions } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './setupMaplibre';
import { Construction, Droplets, Leaf, Minus, OctagonX, Plus, BrushCleaning } from 'lucide-react';
import type { Dataset } from '../data/types';
import type { LonLat, RunResult } from '../engine/types';
import { useI18n } from '../i18n/i18n';
import { fmtNum, fmtPct, withUnit } from '../lib/format';
import { growBBox, midpoint } from '../lib/geo';
import { arykStreet, nodeLabel } from '../lib/labels';
import type { Selection } from '../state/simState';
import { isBasemapError, watchBasemap, type BasemapState } from './basemap';
import { HtmlMarker } from './HtmlMarker';
import { readMapTokens } from './mapTokens';
import { ParticleOverlay } from './particles';
import { pickStreetLabels } from './streetLabels';
import { buildStyle, CHEVRON_IMAGE, chevronImage, LAYER, SRC } from './style';

const MIN_ZOOM = 12.5;
const MAX_ZOOM = 18;
// Wide enough for a fit with large overlay padding (legend, sheet) without maxBounds clamping it.
const MAX_BOUNDS_MARGIN_M = 2000;
const LABEL_MIN_ZOOM = 13.5;
const PULSE_MAX = 8;
const FLY = { zoom: 16.5, duration: 1400 } as const;

export interface CameraOptions {
  duration?: number;
  zoom?: number;
  pitch?: number;
  curve?: number;
  linear?: boolean;
}

export interface MapHandle {
  flyTo: (at: LonLat, options?: CameraOptions) => void;
  fitArea: (options?: CameraOptions) => void;
  edgeMidpoint: (edgeId: string) => LonLat | null;
}

interface MapViewProps {
  dataset: Dataset;
  result: RunResult;
  selection: Selection;
  culprits: readonly string[];
  padding: PaddingOptions;
  mobile: boolean;
  reducedMotion: boolean;
  /** Markers of recommendations are shown only after the jury step or when the list is open. */
  showRecMarkers: boolean;
  activeZone: string | null;
  interactive: boolean;
  onSelectEdge: (id: string | null) => void;
  onSelectZone: (id: string) => void;
  onBasemapChange: (state: BasemapState) => void;
}

/** OSM (+ elevation source) attribution from the graph's meta; the optional raster brings its own. */
function dataAttribution(graph: Dataset['graph']): string {
  const fromMeta = graph.meta.attribution;
  return typeof fromMeta === 'string' && fromMeta.trim() ? fromMeta : '© OpenStreetMap contributors';
}

const zoneDiameter = (v: number) => Math.min(128, Math.max(28, 28 + 4.4 * Math.sqrt(v)));

export const MapView = forwardRef<MapHandle, MapViewProps>(function MapView(props, ref) {
  const {
    dataset,
    result,
    selection,
    culprits,
    padding,
    mobile,
    reducedMotion,
    showRecMarkers,
    activeZone,
    interactive,
    onSelectEdge,
    onSelectZone,
    onBasemapChange,
  } = props;
  const { t, lang } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const particlesRef = useRef<ParticleOverlay | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [zoom, setZoom] = useState(14);
  const resultRef = useRef(result);
  resultRef.current = result;
  const paddingRef = useRef(padding);
  paddingRef.current = padding;
  const mobileRef = useRef(mobile);
  mobileRef.current = mobile;
  const handlers = useRef({ onSelectEdge, onSelectZone, onBasemapChange, interactive });
  handlers.current = { onSelectEdge, onSelectZone, onBasemapChange, interactive };

  const { graph, bbox, background } = dataset;
  const tokens = useMemo(() => readMapTokens(), []);
  const labels = useMemo(() => pickStreetLabels(graph, lang), [graph, lang]);

  // --- map lifecycle -------------------------------------------------------
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const instance = new MapLibre({
      container,
      style: buildStyle({ graph, background, bbox, tokens, reducedMotion }),
      bounds: bbox as LngLatBoundsLike,
      fitBoundsOptions: { padding: paddingRef.current },
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      maxBounds: growBBox(bbox, MAX_BOUNDS_MARGIN_M) as LngLatBoundsLike,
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
      instance.fitBounds(bbox as LngLatBoundsLike, { padding: paddingRef.current, duration: 0 });
      // Phones: the compact attribution starts expanded and covers the legend button. Collapse it
      // the way MapLibre does after the first drag; the (i) button still expands it.
      if (mobileRef.current) {
        const attrib = container.querySelector<HTMLDetailsElement>('details.maplibregl-ctrl-attrib');
        attrib?.removeAttribute('open');
        attrib?.classList.remove('maplibregl-compact-show');
      }
      stopBasemap = watchBasemap(instance, (s) => handlers.current.onBasemapChange(s));
      setZoom(instance.getZoom());
      setMap(instance);
    });
    instance.on('zoomend', () => setZoom(instance.getZoom()));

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
    instance.on('mousemove', LAYER.hit, (e: MapLayerMouseEvent) => handlers.current.interactive && setHover(featureId(e)));
    instance.on('mouseleave', LAYER.hit, () => setHover(null));
    instance.on('click', (e: MapMouseEvent) => {
      if (!handlers.current.interactive) return;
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
  }, [graph, background, bbox, tokens]);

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
    const qMax = shown.reduce((m, l) => Math.max(m, l.flow_lps), 0);
    const qn = new Map(shown.map((l) => [l.street_id as string, qMax > 0 ? Math.min(l.flow_lps / qMax, 1) : 0]));
    for (const s of graph.streets) map.setFeatureState({ source: SRC.streets, id: s.id }, { qn: qn.get(s.id) ?? 0 });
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
  useImperativeHandle(
    ref,
    (): MapHandle => ({
      flyTo: (at, o = {}) => {
        if (!map) return;
        const options = { center: at, zoom: o.zoom ?? FLY.zoom, pitch: o.pitch ?? 0, padding: paddingRef.current };
        if (reducedMotion) map.jumpTo(options);
        else if (o.linear) map.easeTo({ ...options, duration: o.duration ?? FLY.duration, easing: (x) => x });
        else map.flyTo({ ...options, duration: o.duration ?? FLY.duration, curve: o.curve ?? 1.42, essential: false });
      },
      fitArea: (o = {}) => {
        if (!map) return;
        map.fitBounds(bbox as LngLatBoundsLike, {
          padding: paddingRef.current,
          pitch: o.pitch ?? 0,
          duration: reducedMotion ? 0 : (o.duration ?? 1200),
        });
      },
      edgeMidpoint: (id) => {
        const a = graph.arykById.get(id);
        return a ? midpoint(a.coords) : null;
      },
    }),
    [map, bbox, graph, reducedMotion],
  );

  // --- derived marker data ----------------------------------------------------------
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
    <div className="map-root" data-testid="map">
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
            const d = zoneDiameter(z.volume_m3);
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
                  <span className="marker-zone__chip num" aria-hidden="true">
                    <Droplets size={12} strokeWidth={2} />
                    {withUnit(fmtNum(z.volume_m3), t('unit.m3'))}
                  </span>
                </button>
              </HtmlMarker>
            );
          })}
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
