import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ArrowRight, ZoomIn } from 'lucide-react';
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
import type { FeatureCollection, LineString, Point } from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import './setupMaplibre';
import { Camera, Construction, Droplets, Leaf, Minus, OctagonX, Plus, BrushCleaning, Users } from 'lucide-react';
import { AREA_IDS, areaHref } from '../data/areas';
import { loadOutline } from '../data/dataset';
import type { AreaOutline, Dataset } from '../data/types';
import type { LonLat, OutletKind, RunResult, Zone } from '../engine/types';
import { useI18n } from '../i18n/i18n';
import { fmtM3s, fmtNum, fmtPct, withUnit } from '../lib/format';
import { growBBox, midpoint } from '../lib/geo';
import { arykStreet, nodeLabel, outletLabel, riverNamesKk } from '../lib/labels';
import { isPlainClick } from '../lib/router';
import type { SignalMark } from '../signals/api';
import type { Selection } from '../state/simState';
import { isBasemapError, watchBasemap, type BasemapState } from './basemap';
import { BASEMAP_ENABLED } from './cityBasemap';
import { localAttribution } from './attribution';
import { HtmlMarker } from './HtmlMarker';
import { readMapTokens } from './mapTokens';
import { ParticleOverlay } from './particles';
import { pickStreetLabels } from './streetLabels';
import { buildDenseLabelIndex, pickDenseLabels } from './denseLabels';
import { declutterChips, pickDomZones, zoneDiameter } from './zoneChips';
import {
  buildStyle,
  CHEVRON_IMAGE,
  chevronImage,
  DENSE_DETAIL_ZOOM,
  EMPTY_POINTS,
  HOT_LOAD,
  LAYER,
  OUTLET_IMAGE,
  OUTLET_LAYERS,
  outletImage,
  outlineLines,
  SRC,
} from './style';
import type { MessageKey } from '../i18n/i18n';
import { AssumedBadge } from '../components/AssumedBadge';

const MIN_ZOOM = 12.5;
const MAX_ZOOM = 18;
/** Dense area before its fit is known (the real minimum is set on load: fit − 0.5, DESIGN.md §10.4). */
const DENSE_PROVISIONAL_MIN_ZOOM = 9;
const DENSE_MIN_ZOOM_BELOW_FIT = 0.5;
/** §10.5 overview hint: "zoom in to see the flow" brings the camera here. */
const HINT_TARGET_ZOOM = 14.5;
const HINT_EASE_MS = 800;
/** §10.4: the neighbour's label is shown while its centre is in view and zoom is below this. */
const NEIGHBOUR_LABEL_MAX_ZOOM = 14.5;
/** Half the label's width plus a margin: how far from the panel edge a moved label stands, px. */
const NEIGHBOUR_LABEL_INSET_PX = 110;
/** §10.5: zones with a DOM marker (chip) in a dense area; the rest are GL circles. */
const DOM_ZONES = { desktop: 12, mobile: 6 } as const;
const OUTLET_HIT_PX = 12;
/** Closer than this to the top (under the top bar), the outlet tooltip opens below its symbol. */
const OUTLET_TIP_FLIP_PX = 160;
/** --ease-in-out (tokens.css) for MapLibre, which needs a function. */
const easeInOut = (x: number): number => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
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
  /** Live resident marks (GET /signals), one per ~50 m cell. */
  signals?: readonly SignalMark[];
  /** Title of another area (the neighbour's label on the map). */
  areaTitle: (area: string) => string;
  /** The neighbour's label was clicked: open that area. */
  onOpenArea: (area: string) => void;
}

const NO_SIGNALS: readonly SignalMark[] = [];

export interface PhotoPin {
  at: LonLat;
  /** `area`: next to an aryk of the open area; `other`: in another built area; `city`: outside all. */
  kind: 'draft' | 'area' | 'other' | 'city';
  /** Shown next to the marker (outside the pilot area). */
  caption: string | null;
}


/** Widest side of a bbox, m: a local map of a big area must be allowed to show all of it. */
function bboxSpanM([w, s, e, n]: Dataset['bbox']): number {
  const kx = 111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180);
  return Math.max((e - w) * kx, (n - s) * 111_320);
}

interface Neighbour {
  area: string;
  outline: AreaOutline;
  center: LonLat;
}

function ringCenter(ring: readonly LonLat[]): LonLat {
  const lons = ring.map((p) => p[0]);
  const lats = ring.map((p) => p[1]);
  return [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
}

interface OutletTip {
  id: string;
  x: number;
  y: number;
}

const OUTLET_KIND_KEY: Record<OutletKind, MessageKey> = {
  river: 'outlet.river',
  collector: 'outlet.collector',
  boundary: 'outlet.boundary',
};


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
    signals = NO_SIGNALS,
    areaTitle,
    onOpenArea,
  } = props;
  const { t, lang } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const particlesRef = useRef<ParticleOverlay | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [zoom, setZoom] = useState(14);
  const [viewKey, setViewKey] = useState(0);
  /** Marker and label choices that depend on what is in view; bumped on moveend. */
  const [moveKey, setMoveKey] = useState(0);
  const [outletTip, setOutletTip] = useState<OutletTip | null>(null);
  const [neighbours, setNeighbours] = useState<Neighbour[]>([]);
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

  const { graph, bbox, background, buildings, outline, traits } = dataset;
  const { dense, drains } = traits;
  const tokens = useMemo(() => readMapTokens(), []);
  const labels = useMemo(() => (dense ? [] : pickStreetLabels(graph, lang)), [graph, lang, dense]);
  const denseIndex = useMemo(() => (dense ? buildDenseLabelIndex(graph, background, outline.ring, traits) : null), [dense, graph, background, outline, traits]);
  /** Edge → load last written to the map: feature states are set only for edges that changed (§18.6). */
  const shownLoads = useRef(new Map<string, number>());

  // --- map lifecycle -------------------------------------------------------
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    shownLoads.current = new Map();
    const localMargin = dense ? Math.max(MAX_BOUNDS_MARGIN_M, bboxSpanM(bbox)) : MAX_BOUNDS_MARGIN_M;
    const instance = new MapLibre({
      container,
      style: buildStyle({ graph, background, buildings, outline, traits, tokens, reducedMotion }),
      bounds: bbox as LngLatBoundsLike,
      fitBoundsOptions: { padding: homePaddingRef.current },
      locale: mapLocale(tRef.current),
      minZoom: dense ? DENSE_PROVISIONAL_MIN_ZOOM : MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      // Fixed for the map's life (see basemap.ts): city-wide when the basemap may be drawn.
      maxBounds: growBBox(bbox, BASEMAP_ENABLED ? CITY_MARGIN_M : localMargin) as LngLatBoundsLike,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: true, customAttribution: localAttribution(graph.meta.attribution) },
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
    const outletKinds = Object.entries(OUTLET_IMAGE) as [OutletKind, string][];
    instance.setMissingStyleImageResolver((id) => {
      if (instance.hasImage(id)) return;
      if (id === CHEVRON_IMAGE) {
        const image = chevronImage();
        if (image) instance.addImage(id, image, { sdf: true, pixelRatio: 2 });
        return;
      }
      const kind = outletKinds.find(([, image]) => image === id)?.[0];
      const image = kind ? outletImage(kind, tokens) : null;
      if (image) instance.addImage(id, image, { pixelRatio: 2 });
    });
    instance.on('load', () => {
      // Overlays (legend, sheet) are measured after the map was created: fit again with the
      // padding as it is now, without animation.
      instance.fitBounds(bbox as LngLatBoundsLike, { padding: homePaddingRef.current, absolutePadding: true, duration: 0 });
      // §10.4: a dense area may not be zoomed out further than half a step below its own fit
      const minZoom = dense ? instance.getZoom() - DENSE_MIN_ZOOM_BELOW_FIT : null;
      if (minZoom !== null) instance.setMinZoom(minZoom);
      pendingCamera.current?.(instance);
      pendingCamera.current = null;
      stopBasemap = watchBasemap(instance, {
        tokens,
        minZoom: minZoom === null ? { local: MIN_ZOOM, city: CITY_MIN_ZOOM } : { local: minZoom, city: minZoom },
        onChange: setBasemap,
      });
      setZoom(instance.getZoom());
      setMap(instance);
      handlers.current.onReady?.();
    });
    instance.on('zoomend', () => setZoom(instance.getZoom()));
    instance.on('movestart', () => setOutletTip(null));
    // what is in view decides the neighbour label (any area) and markers and labels of a dense area
    instance.on('moveend', () => setMoveKey((n) => n + 1));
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

    // §10.2: outlet symbols explain themselves on hover or tap (24 px hit area)
    const outletAt = (x: number, y: number): OutletTip | null => {
      const box: [[number, number], [number, number]] = [
        [x - OUTLET_HIT_PX, y - OUTLET_HIT_PX],
        [x + OUTLET_HIT_PX, y + OUTLET_HIT_PX],
      ];
      const layers = OUTLET_LAYERS.filter((id) => instance.getLayer(id));
      const id = layers.length > 0 ? instance.queryRenderedFeatures(box, { layers })[0]?.properties?.id : undefined;
      const node = typeof id === 'string' ? graph.nodeById.get(id) : undefined;
      if (!node) return null;
      const p = instance.project([node.lon, node.lat]);
      return { id: node.id, x: p.x, y: p.y };
    };
    if (drains) {
      instance.on('mousemove', (e: MapMouseEvent) => {
        if (handlers.current.onPickPoint) return;
        const tip = outletAt(e.point.x, e.point.y);
        setOutletTip((prev) => (tip?.id === prev?.id ? prev : tip));
        if (tip) instance.getCanvas().style.cursor = 'pointer';
      });
    }

    instance.on('click', (e: MapMouseEvent) => {
      if (!handlers.current.interactive) return;
      const pick = handlers.current.onPickPoint;
      if (pick) {
        pick([e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      if (drains) {
        const tip = outletAt(e.point.x, e.point.y);
        setOutletTip(tip);
        if (tip) return;
      }
      if (dense && instance.getLayer(LAYER.zoneCircles)) {
        const zone = instance.queryRenderedFeatures(e.point, { layers: [LAYER.zoneCircles] })[0]?.properties?.id;
        if (typeof zone === 'string') {
          handlers.current.onSelectZone(zone);
          return;
        }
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
  }, [graph, background, buildings, bbox, outline, traits, dense, drains, tokens]);

  // --- neighbouring areas: outline "shadow" and a label (DESIGN.md §10.4); never their network --
  useEffect(() => {
    if (!map || dataset.isMock) return undefined;
    let cancelled = false;
    const others = AREA_IDS.filter((id) => id !== dataset.area);
    Promise.all(others.map((area) => loadOutline(area).then((o) => ({ area, outline: o, center: ringCenter(o.ring) }))))
      .then((list) => {
        if (cancelled) return;
        map.getSource<GeoJSONSource>(SRC.neighbours)?.setData(outlineLines(list.map((n) => n.outline.ring)));
        setNeighbours(list);
      })
      // a missing neighbour is only a missing shadow, never an error of this area
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [map, dataset.area, dataset.isMock]);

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
    const overlay = new ParticleOverlay(map, canvas, graph, { mobile, tokens, dense });
    particlesRef.current = overlay;
    overlay.update(graph, resultRef.current);
    overlay.start();
    return () => {
      overlay.destroy();
      canvas.remove();
      particlesRef.current = null;
    };
  }, [map, graph, mobile, reducedMotion, tokens, dense]);

  // --- result → feature states and particles ----------------------------------
  useEffect(() => {
    if (!map) return;
    const shown = shownLoads.current;
    for (const a of graph.aryks) {
      const load = result.edges[a.id]?.load ?? 0;
      if (shown.get(a.id) === load) continue;
      shown.set(a.id, load);
      map.setFeatureState({ source: SRC.aryks, id: a.id }, { load });
    }
    if (dense) {
      const hot: FeatureCollection<LineString> = {
        type: 'FeatureCollection',
        features: graph.aryks
          .filter((a) => (result.edges[a.id]?.load ?? 0) >= HOT_LOAD)
          .map((a) => ({
            type: 'Feature' as const,
            properties: { id: a.id, width_class: a.width_class, load: result.edges[a.id]?.load ?? 0 },
            geometry: { type: 'LineString' as const, coordinates: a.coords },
          })),
      };
      map.getSource<GeoJSONSource>(SRC.hotAryks)?.setData(hot);
    }
    const minFlow = dataset.params.street_flow_min_lps;
    const streetLinks = result.surface_links.filter((l) => l.flow_lps >= minFlow && l.street_id !== null);
    const qMax = result.surface_links.reduce((m, l) => (l.flow_lps >= minFlow ? Math.max(m, l.flow_lps) : m), 0);
    const qn = new Map(streetLinks.map((l) => [l.street_id as string, qMax > 0 ? Math.min(l.flow_lps / qMax, 1) : 0]));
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
  }, [map, graph, result, dataset.params.street_flow_min_lps, reducedMotion, dense]);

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
  /** Zones drawn as DOM markers: all in the pilot; the biggest in view in a dense area (§10.5). */
  const domZones = useMemo<Zone[]>(() => {
    if (!dense) return result.zones;
    if (!map) return [];
    const b = map.getBounds();
    const inView = (z: Zone) => b.contains([z.lon, z.lat]);
    return pickDomZones(result.zones, inView, mobile ? DOM_ZONES.mobile : DOM_ZONES.desktop);
    // moveKey: the view changed
  }, [dense, map, result.zones, mobile, moveKey]);

  // dense area: every zone without a DOM marker is a GL circle (same click)
  useEffect(() => {
    if (!map || !dense) return;
    const dom = new Set(domZones.map((z) => z.node_id));
    const circles: FeatureCollection<Point> = {
      type: 'FeatureCollection',
      features: result.zones
        .filter((z) => !dom.has(z.node_id))
        .map((z) => ({
          type: 'Feature' as const,
          properties: { id: z.node_id, r: zoneDiameter(z.volume_m3, DENSE_DETAIL_ZOOM) / 2 },
          geometry: { type: 'Point' as const, coordinates: [z.lon, z.lat] },
        })),
    };
    map.getSource<GeoJSONSource>(SRC.zoneCircles)?.setData(circles.features.length > 0 ? circles : EMPTY_POINTS);
  }, [map, dense, domZones, result.zones]);

  const chips = useMemo(() => {
    if (!map) return new Map<string, { shown: boolean; extra: number }>();
    return declutterChips(
      domZones.map((z) => {
        const p = map.project([z.lon, z.lat]);
        return { id: z.node_id, x: p.x, y: p.y, d: zoneDiameter(z.volume_m3, zoom), volume: z.volume_m3, text: withUnit(fmtNum(z.volume_m3), t('unit.m3')) };
      }),
    );
    // viewKey: re-project after pitch or resize; panning does not change relative positions.
  }, [map, domZones, zoom, viewKey, t]);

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
    // dense area: recommendations of the zones that have a DOM marker (the 80-marker budget, §18.6)
    const dom = new Set(domZones.map((z) => z.node_id));
    for (const rec of result.recommendations) {
      if (dense && !dom.has(rec.node_id)) continue;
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
  }, [showRecMarkers, result, graph, lang, dense, domZones]);

  /** §10.4: shown while the neighbour's centre is in view; kept clear of the panels (moved into the free map area). */
  const visibleNeighbours = useMemo(() => {
    if (!map || zoom >= NEIGHBOUR_LABEL_MAX_ZOOM) return [];
    const b = map.getBounds();
    const canvas = map.getCanvas();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const pad = paddingRef.current;
    const clamp = (v: number, lo: number, hi: number) => (lo > hi ? v : Math.min(hi, Math.max(lo, v)));
    return neighbours
      .filter((n) => b.contains(n.center))
      .map((n) => {
        const p = map.project(n.center);
        const x = clamp(p.x, (pad.left ?? 0) + NEIGHBOUR_LABEL_INSET_PX, w - (pad.right ?? 0) - NEIGHBOUR_LABEL_INSET_PX);
        const y = clamp(p.y, (pad.top ?? 0) + NEIGHBOUR_LABEL_INSET_PX, h - (pad.bottom ?? 0) - NEIGHBOUR_LABEL_INSET_PX);
        const at = x === p.x && y === p.y ? n.center : (map.unproject([x, y]).toArray() as LonLat);
        return { area: n.area, at };
      });
    // moveKey / viewKey: the view changed; padding: a panel opened or closed
  }, [map, neighbours, zoom, moveKey, viewKey, padding]);

  // dense area labels: after the markers, which win any overlap (§10.5)
  const denseLabels = useMemo(() => {
    if (!map || !denseIndex) return [];
    const b = map.getBounds();
    const markerPoints = [
      ...domZones.map((z) => map.project([z.lon, z.lat])),
      ...clogMarkers.map((c) => map.project(c.at)),
      ...recMarkers.map((m) => map.project(m.at)),
      ...visibleNeighbours.map((n) => map.project(n.at)),
    ];
    return pickDenseLabels(
      denseIndex,
      { zoom, inView: (at) => b.contains(at), project: (at) => map.project(at) },
      markerPoints,
      lang,
      (name) => t('map.river', { name }),
    );
    // moveKey / viewKey: the view changed
  }, [map, denseIndex, zoom, moveKey, viewKey, domZones, clogMarkers, recMarkers, visibleNeighbours, lang, t]);

  const streetName = (id: string) => arykStreet(graph, id, lang);
  const tipNode = outletTip ? graph.nodeById.get(outletTip.id) : undefined;
  const riversKk = useMemo(() => riverNamesKk(background.features), [background]);
  const tipKind = tipNode?.outlet_kind ?? null;
  const showZoomHint = dense && map !== null && zoom < DENSE_DETAIL_ZOOM;
  const zoomToFlow = () => {
    if (!map) return;
    const options = { center: map.getCenter(), zoom: HINT_TARGET_ZOOM };
    if (reducedMotion) map.jumpTo(options);
    else map.easeTo({ ...options, duration: HINT_EASE_MS, easing: easeInOut });
  };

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
          {denseLabels.map((l) => (
            <HtmlMarker key={l.key} map={map} lngLat={l.at} rotation={l.angle} className={l.kind === 'river' ? 'river-label' : 'street-label'}>
              <span aria-hidden="true">{l.name}</span>
            </HtmlMarker>
          ))}
          {visibleNeighbours.map((n) => (
            <HtmlMarker key={`neighbour-${n.area}`} map={map} lngLat={n.at}>
              <a
                href={areaHref(n.area)}
                className="neighbour-label"
                aria-label={t('area.open', { title: areaTitle(n.area) })}
                data-testid={`neighbour-${n.area}`}
                onClick={(e) => {
                  if (!isPlainClick(e)) return;
                  e.preventDefault();
                  onOpenArea(n.area);
                }}
              >
                {areaTitle(n.area)}
                <ArrowRight size={14} strokeWidth={2} aria-hidden="true" />
              </a>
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
          {domZones.map((z, i) => {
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
          {signals.map((m) => {
            const ago = m.minutes < 1 ? t('signals.ago.now') : t('signals.ago.min', { n: m.minutes });
            const label = t('signals.marker', { verdict: t(`photo.verdict.${m.verdict}` as MessageKey), ago });
            return (
              <HtmlMarker key={`signal-${m.key}`} map={map} lngLat={m.at}>
                <div className={`marker-signal is-${m.verdict}`} role="img" aria-label={m.more > 0 ? `${label}, ${t('signals.more', { n: m.more })}` : label} data-testid="signal-marker" data-verdict={m.verdict}>
                  <span className="marker-signal__dot" aria-hidden="true">
                    <Users size={10} strokeWidth={2.25} />
                  </span>
                  <span className="marker-signal__ago num" aria-hidden="true">
                    {ago}
                    {m.more > 0 && <span className="marker-signal__more"> +{m.more}</span>}
                  </span>
                </div>
              </HtmlMarker>
            );
          })}
          {photoPin && (
            <HtmlMarker key={`photo-${photoPin.kind}`} map={map} lngLat={photoPin.at} anchor="bottom" hostClassName="map-marker-host--top">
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
      {tipNode && tipKind && outletTip && (
        <div
          className={`outlet-tip ${outletTip.y < OUTLET_TIP_FLIP_PX ? 'is-below' : ''}`}
          style={{ left: outletTip.x, top: outletTip.y }}
          role="tooltip"
          data-testid="outlet-tip"
        >
          <p className="outlet-tip__title">{outletLabel(graph, tipNode.id, lang, riversKk, (name) => t('map.river', { name }))}</p>
          <p className="outlet-tip__line num">
            {t('outlet.took', { kind: t(OUTLET_KIND_KEY[tipKind]), flow: withUnit(fmtM3s(result.nodes[tipNode.id]?.to_collector_lps ?? 0), t('unit.m3s')) })}
          </p>
          {tipKind === 'collector' && (
            <p className="outlet-tip__note">
              {t('outlet.assumed')} <AssumedBadge />
            </p>
          )}
        </div>
      )}
      {showZoomHint && (
        <div className="zoom-hint-anchor">
          <button type="button" className="zoom-hint" onClick={zoomToFlow} data-testid="zoom-hint">
            <ZoomIn size={14} strokeWidth={1.75} aria-hidden="true" />
            {t('map.zoomHint')}
          </button>
        </div>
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
