import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { Layers, MapPin, TriangleAlert, X } from 'lucide-react';
import type { PaddingOptions } from 'maplibre-gl';
import { areaFromSearch, areaHref, JURY_AREA } from '../data/areas';
import { loadDataset, RUNTIME_PARAMS } from '../data/dataset';
import type { Dataset } from '../data/types';
import { drainBreakdown, run } from '../engine/graphEngine';
import type { LonLat, Recommendation, Zone } from '../engine/types';
import { useI18n } from '../i18n/i18n';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useElementHeight } from '../hooks/useElementHeight';
import { useIsMobile, useIsTablet, useMediaQuery, useReducedMotion } from '../hooks/useMediaQuery';
import { fmtNum } from '../lib/format';
import { navigate, useLocation } from '../lib/router';
import type { MapHandle, PhotoPin } from '../map/MapView';
import { initialSimState, normalizeDuration, normalizeRain, simReducer, toSimInput, type SimState } from '../state/simState';
import { allStoryPoints, clogStory } from '../state/clogStory';
import { useJuryScenario } from '../state/useJuryScenario';
import { AreaSwitcher, areaTitle, requestFocusAfterSwitch } from '../components/AreaSwitcher';
import { BottomSheet, snapHeight, type SheetSnap } from '../components/BottomSheet';
import { JuryButton, JuryElsewhere } from '../components/JuryButton';
import { JuryCaption } from '../components/JuryCaption';
import { MapLoader } from '../components/MapLoader';
import { MapShell, sheetPeekStyle } from '../components/MapShell';
import { Disclaimer, Legend } from '../components/Legend';
import { RainPanel } from '../components/RainPanel';
import { ScenarioChips } from '../components/ScenarioChips';
import { ResultTabs, recTarget, type ResultTab } from '../components/ResultTabs';
import { SegmentCard } from '../components/SegmentCard';
import { ChatButton } from '../components/StageTwoStubs';
import type { ChatScenario } from '../chat/api';
import { PhotoButton } from '../components/PhotoButton';
import { TopBar } from '../components/TopBar';
import { TotalsPanel } from '../components/TotalsPanel';
import { useToast } from '../components/Toasts';
import { arykStreet } from '../lib/labels';
import type { PhotoPinState } from '../photo/PhotoPanel';
import { photoFrame, snapToAryk } from '../photo/place';
import { signalMarks, SIGNALS_API_URL } from '../signals/api';
import { useSignals } from '../signals/useSignals';
import { realTimeRain, type WeatherState } from '../weather/openMeteo';
import { WeatherBanner, type WeatherMode } from '../weather/WeatherBanner';
import { useWeather, useWeatherMode } from '../weather/useWeather';

// MapLibre (1.1 MB) is its own chunk: the panels work while it is still on the way (see map/preload.ts).
const MapView = lazy(() => import('../map/MapView').then((m) => ({ default: m.MapView })));
// The photo check is its own chunk, loaded on the first open (or on hover of its button).
const PhotoPanel = lazy(() => import('../photo/PhotoPanel'));
const ChatPanel = lazy(() => import('../chat/ChatPanel'));

type LoadState =
  | { status: 'loading'; area: string }
  | { status: 'error'; area: string; message: string }
  | { status: 'ready'; area: string; dataset: Dataset };

/** Rain and duration: the only state that survives an area switch (DESIGN.md §10.1). */
interface Weather {
  rain: number;
  duration: number;
}

/** A photo's clog to apply once its area has opened (architecture §18.7). */
interface PhotoHandoff {
  area: string;
  edgeId: string | null;
  k: number;
  at: LonLat;
}

/**
 * The map page of one area at a time (`/map?area=`). Switching areas remounts the page for the
 * new area: clogs, the selection and the photo point belong to the area's edges and are dropped;
 * rain and duration carry over. While an area loads, the top bar, the switcher and the rain
 * controls stay on screen; the map area shows the loader, or the error with a retry.
 */
export default function MapPage() {
  const { t, lang } = useI18n();
  const toast = useToast();
  const { search } = useLocation();
  const area = areaFromSearch(search);
  const [weather, setWeather] = useState<Weather>({ rain: RUNTIME_PARAMS.default_rain_mm_h, duration: RUNTIME_PARAMS.default_duration_min });
  const [state, setState] = useState<LoadState>({ status: 'loading', area });
  const [attempt, setAttempt] = useState(0);
  const [handoff, setHandoff] = useState<PhotoHandoff | null>(null);
  /** The open area has clogs set: a switch drops them, and says so. */
  const hasClogs = useRef(false);
  const weatherRef = useRef(weather);
  weatherRef.current = weather;
  const shownArea = useRef(area);
  /** Not the first area of the visit: the loader names it and the arrival is announced. */
  const [switched, setSwitched] = useState(false);
  // real weather (Open-Meteo) lives above the areas: an area switch neither refetches nor resets it
  const realWeather = useWeather();
  const [weatherMode, setWeatherMode] = useWeatherMode();

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading', area });
    loadDataset(area)
      .then((dataset) => !cancelled && setState({ status: 'ready', area, dataset }))
      .catch((error: unknown) => !cancelled && setState({ status: 'error', area, message: error instanceof Error ? error.message : String(error) }));
    return () => {
      cancelled = true;
    };
  }, [area, attempt]);

  // the address changed area (switcher, neighbour label, photo, Back): say what was dropped
  useEffect(() => {
    if (shownArea.current === area) return;
    shownArea.current = area;
    setSwitched(true);
    const { rain, duration } = weatherRef.current;
    if (hasClogs.current) toast(t('area.switched', { rain, duration }));
    hasClogs.current = false;
    // a photo's clog is meant for its own area only: leaving for another one drops it
    setHandoff((h) => (h && h.area !== area ? null : h));
  }, [area, toast, t]);

  const onClogs = useCallback((any: boolean) => {
    hasClogs.current = any;
  }, []);

  const openArea = useCallback((next: string, photo: PhotoHandoff | null = null) => {
    setHandoff(photo);
    navigate(areaHref(next), { scroll: false });
  }, []);

  const consumeHandoff = useCallback(() => setHandoff(null), []);

  if (state.status === 'ready' && state.area === area) {
    return (
      <MapScreen
        key={area}
        dataset={state.dataset}
        weather={weather}
        onWeather={setWeather}
        onClogs={onClogs}
        onOpenArea={openArea}
        handoff={handoff?.area === area ? handoff : null}
        onHandoffDone={consumeHandoff}
        realWeather={realWeather}
        weatherMode={weatherMode}
        onWeatherMode={setWeatherMode}
        announce={switched ? t('area.opened', { title: areaTitle(area, lang) }) : null}
      />
    );
  }
  const error = state.status === 'error' && state.area === area ? state.message : null;
  return (
    <AreaLoading
      area={area}
      named={switched}
      weather={weather}
      onWeather={setWeather}
      error={error}
      onRetry={() => setAttempt((n) => n + 1)}
    />
  );
}

/**
 * An area on its way (DESIGN.md §10.1): the real top bar and switcher, the rain controls working,
 * the rest as skeletons; the map area shows the loader with the area's name — or the error with a
 * retry. Never the dev mock.
 */
function AreaLoading({
  area,
  named,
  weather,
  onWeather,
  error,
  onRetry,
}: {
  area: string;
  named: boolean;
  weather: Weather;
  onWeather: (w: Weather) => void;
  error: string | null;
  onRetry: () => void;
}) {
  const { t, lang } = useI18n();
  const mobile = useIsMobile();
  const text = named ? t('map.loadingNamed', { title: areaTitle(area, lang) }) : undefined;
  // the technical reason is for the console; the screen gets a plain message and a retry
  useEffect(() => {
    if (error !== null) console.error(`Area "${area}" failed to load: ${error}`);
  }, [area, error]);
  const status: ReactNode = error !== null && (
    <div className="map-status map-status--area" role="alert" data-testid="area-error">
      <p className="map-status__error">
        <TriangleAlert size={20} strokeWidth={1.75} aria-hidden="true" />
        {t('area.error')}
      </p>
      <button type="button" className="btn btn-secondary" onClick={onRetry} data-testid="area-retry">
        {t('map.retry')}
      </button>
    </div>
  );
  const rain = (
    <RainPanel
      rain={weather.rain}
      duration={weather.duration}
      presets={RUNTIME_PARAMS.rain_presets_mm_h}
      onRain={(value) => onWeather({ ...weather, rain: normalizeRain(value) })}
      onDuration={(value) => onWeather({ ...weather, duration: normalizeDuration(value) })}
    />
  );
  return (
    <MapShell area={area} loaderText={text} panel={mobile ? null : (
      <>
        <AreaSwitcher current={area} />
        {rain}
      </>
    )} busy={error === null}>
      {status}
    </MapShell>
  );
}

type MobileTab = 'rain' | 'totals' | 'advice' | 'segment';

const PANEL = { desktop: 380, tablet: 320 } as const;
const CARD = { desktop: 340, tablet: 300 } as const;
const GAP = 12;
/** Phone legend button (btn-sm, 44 px touch height on phones) and its gap above the sheet. */
const LEGEND_BUTTON_ROOM = 44 + GAP;
const TOPBAR_OFFSET = 68;
/** The caption clears the chat FAB (48 px + gaps) on the right. */
const CAPTION_BOTTOM_MIN = 84;
/** Caption height before it is measured (two lines). */
const CAPTION_RESERVE = 88;
/** Largest zone circle radius (64 px) plus the volume chip above it, minus the top bar gap. */
const ZONE_MARKER_ROOM = 64;
const DEBOUNCE_MS = 120;
const PHOTO_PANEL_ID = 'photo-panel';
const CHAT_PANEL_ID = 'chat-panel';
/** Camera zoom on a point from the map or geolocation: street level, the aryks are visible. */
const PHOTO_POINT_ZOOM = 16;
/** A photo outside the pilot area: the city around it. */
const PHOTO_CITY_ZOOM = 14;
/** If the map cannot draw (no WebGL), stop waiting for it after this long: the loader goes away. */
const BOOT_MAX_MS = 8000;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target instanceof HTMLInputElement ? target.type !== 'range' : target instanceof HTMLTextAreaElement;
}

interface MapScreenProps {
  dataset: Dataset;
  /** Rain and duration carried over from the previous area. */
  weather: Weather;
  onWeather: (weather: Weather) => void;
  /** Whether the user has clogs set in this area (an area switch drops them). */
  onClogs: (any: boolean) => void;
  onOpenArea: (area: string, photo?: PhotoHandoff | null) => void;
  /** A photo's clog to apply on arrival (it was taken in this area). */
  handoff: PhotoHandoff | null;
  onHandoffDone: () => void;
  /** "Открыт Алмалинский район", said once the map is drawn after a switch. */
  announce: string | null;
  /** Real weather in Almaty (null: unknown or failed, the banner is hidden). */
  realWeather: WeatherState | null;
  weatherMode: WeatherMode;
  onWeatherMode: (mode: WeatherMode) => void;
}

function MapScreen({ dataset, weather, onWeather, onClogs, onOpenArea, handoff, onHandoffDone, announce, realWeather, weatherMode, onWeatherMode }: MapScreenProps) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const { graph, params, traits } = dataset;
  const juryHere = dataset.area === JURY_AREA || dataset.isMock;
  const titleOf = useCallback((area: string) => areaTitle(area, lang), [lang]);
  const mobile = useIsMobile();
  const tablet = useIsTablet();
  const shortScreen = useMediaQuery('(max-height: 719.98px)');
  // DESIGN.md §10.3: the runoff split with its caveat stays in view — the rain section gives room
  const lowPanel = useMediaQuery('(max-height: 999.98px)');
  const veryLowPanel = useMediaQuery('(max-height: 799.98px)');
  const rainDensity = !traits.drains || mobile ? 'full' : veryLowPanel ? 'sliders' : lowPanel ? 'compact' : 'full';
  /** Below this the full attribution line runs into the rain panel: fold it to the (i) button. */
  const narrowDesktop = useMediaQuery('(max-width: 1279.98px)');
  const reducedMotion = useReducedMotion();
  const mapRef = useRef<MapHandle>(null);

  const [sim, dispatch] = useReducer(simReducer, params, (p): SimState => ({ ...initialSimState(p), rain: weather.rain, duration: weather.duration }));
  useEffect(() => onWeather({ rain: sim.rain, duration: sim.duration }), [sim.rain, sim.duration, onWeather]);
  useEffect(() => onClogs(Object.values(sim.clog).some((k) => k > 0)), [sim.clog, onClogs]);
  // Panels work from the first render; until the network is drawn the loader covers the map
  // (no clicks into an empty canvas) and the jury scenario waits for it (fallback: BOOT_MAX_MS).
  const [mapReady, setMapReady] = useState(false);
  const [juryQueued, setJuryQueued] = useState(false);
  const onMapReady = useCallback(() => setMapReady(true), []);
  useEffect(() => {
    const id = window.setTimeout(() => setMapReady(true), BOOT_MAX_MS);
    return () => window.clearTimeout(id);
  }, []);
  const [tab, setTab] = useState<ResultTab>('zones');
  const [recsVisible, setRecsVisible] = useState(true);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [snap, setSnap] = useState<SheetSnap>('peek');
  const [mobileTab, setMobileTab] = useState<MobileTab>('rain');
  const [legendOpen, setLegendOpen] = useState(false);
  const [legendAnchor, setLegendAnchor] = useState<HTMLDivElement | null>(null);
  const legendHeight = useElementHeight(legendAnchor);
  const [captionAnchor, setCaptionAnchor] = useState<HTMLDivElement | null>(null);
  const captionHeight = useElementHeight(captionAnchor);
  const simRef = useRef(sim);
  simRef.current = sim;

  // --- photo check (lazy panel; the page owns the point, the map and the simulation) ---------
  const [photoOpen, setPhotoOpen] = useState(false);
  /** Mounted but folded away (mobile while picking or after "apply", or the segment card took its place). */
  const [photoHidden, setPhotoHidden] = useState(false);
  const [picking, setPicking] = useState(false);
  const [photoPoint, setPhotoPoint] = useState<LonLat | null>(null);
  const [photoPinState, setPhotoPinState] = useState<PhotoPinState>({ kind: 'draft', caption: null });
  const photoButtonRef = useRef<HTMLButtonElement>(null);
  const photoVisible = photoOpen && !photoHidden;
  const photoPin = useMemo<PhotoPin | null>(
    () => (photoOpen && photoPoint ? { at: photoPoint, ...photoPinState } : null),
    [photoOpen, photoPoint, photoPinState],
  );
  const juryPaddingRef = useRef<PaddingOptions>({ top: 0, bottom: 0, left: 0, right: 0 });
  // live resident marks: polled while the page is open (none without a backend)
  const live = useSignals(SIGNALS_API_URL);
  const liveMarks = useMemo(() => signalMarks(live.signals, live.receivedAt, live.now), [live.signals, live.receivedAt, live.now]);

  const jury = useJuryScenario(dataset, dispatch, mapRef, {
    setTab: (next) => {
      setTab(next);
      if (next === 'recs') setMobileTab('advice');
    },
    setShowRecs: setRecsVisible,
    setHighlight,
    onStart: () => {
      setSnap('peek');
      setPhotoOpen(false);
      setPicking(false);
    },
    cameraPadding: () => juryPaddingRef.current,
    snapshot: () => {
      const { rain, duration, clog, scenarioId } = simRef.current;
      return { rain, duration, clog, scenarioId };
    },
  });

  const input = useMemo(() => toSimInput(sim), [sim.rain, sim.duration, sim.clog]);
  const debounced = useDebouncedValue(input, jury.running ? 0 : DEBOUNCE_MS);
  const result = useMemo(() => run(graph, params, debounced), [graph, params, debounced]);
  const breakdown = useMemo(() => (traits.drains ? drainBreakdown(graph, result) : null), [traits.drains, graph, result]);
  const pending = input !== debounced;

  const selectedEdgeId = sim.selection?.type === 'edge' ? sim.selection.id : null;
  const selectedZoneId = sim.selection?.type === 'zone' ? sim.selection.id : null;
  const activeZone = highlight ?? selectedZoneId;
  const selectedAryk = selectedEdgeId ? graph.arykById.get(selectedEdgeId) : undefined;

  const culprits = useMemo(() => {
    if (!activeZone) return [];
    const rec = result.recommendations.find((r) => r.node_id === activeZone);
    if (!rec) return [];
    return rec.action === 'clean' ? rec.clean_edges.map((c) => c.edge_id) : rec.overloaded_edges.map((o) => o.edge_id);
  }, [activeZone, result]);

  const cardOpen = !mobile && Boolean(selectedAryk) && !photoVisible;
  /** The right column holds the segment card or the photo panel (same width). */
  const rightOpen = !mobile && (cardOpen || photoVisible);
  const viewportH = typeof window === 'undefined' ? 800 : window.innerHeight;
  /** Start frame: panels and the (collapsed or open) legend, no card, no caption. On phones the legend button
   *  floats above the sheet: LEGEND_BUTTON_ROOM keeps markers and their labels from hiding under it (QA). */
  const homePadding = useMemo<PaddingOptions>(() => {
    // a dense area's zones stand on its north edge: their circles and chips must clear the top bar
    const chipRoom = traits.dense ? ZONE_MARKER_ROOM : 0;
    if (mobile) return { top: 64 + chipRoom, left: GAP, right: GAP, bottom: snapHeight('peek', viewportH) + GAP + LEGEND_BUTTON_ROOM };
    const panel = tablet ? PANEL.tablet : PANEL.desktop;
    // The floating legend sits over the map's bottom edge: keep the network above it.
    const bottom = legendHeight > 0 ? legendHeight + 2 * GAP : GAP;
    return { top: TOPBAR_OFFSET + chipRoom, bottom, left: panel + 2 * GAP, right: GAP };
  }, [mobile, tablet, legendHeight, viewportH, traits.dense]);
  const padding = useMemo<PaddingOptions>(() => {
    if (mobile) return { ...homePadding, bottom: snapHeight(snap === 'full' ? 'half' : snap, viewportH) + GAP + LEGEND_BUTTON_ROOM };
    const card = tablet ? CARD.tablet : CARD.desktop;
    return { ...homePadding, right: rightOpen ? card + 2 * GAP : GAP };
  }, [mobile, tablet, rightOpen, snap, viewportH, homePadding]);
  // Jury steps frame the scene above the caption (its bottom edge is the CSS --caption-bottom).
  const captionBottom = mobile ? snapHeight('peek', viewportH) + GAP : Math.max(CAPTION_BOTTOM_MIN, legendHeight + 2 * GAP);
  juryPaddingRef.current = {
    ...padding,
    // zones of the jury story sit on the north edge: room for the circle and its volume chip
    top: (padding.top ?? 0) + ZONE_MARKER_ROOM,
    bottom: captionBottom + (captionHeight || CAPTION_RESERVE) + GAP,
  };

  // --- selection handlers -----------------------------------------------------------
  const selectEdge = useCallback(
    (id: string | null) => {
      dispatch({ type: 'select', selection: id ? { type: 'edge', id } : null });
      setHighlight(null);
      // the card takes the right column; the photo panel keeps its state and comes back from the top bar
      if (id) setPhotoHidden(true);
      if (id && mobile) {
        setMobileTab('segment');
        setSnap('half');
      }
    },
    [mobile],
  );

  // --- photo check -------------------------------------------------------------------------
  // --- «Спросить ArykNet» (lazy panel; answers that change the scenario are applied here) -----
  const [chatOpen, setChatOpen] = useState(false);
  const chatScenario = useMemo<ChatScenario>(() => ({ rain_mm_h: sim.rain, duration_min: sim.duration, clog: sim.clog }), [sim.rain, sim.duration, sim.clog]);
  const applyChatScenario = useCallback((scenario: ChatScenario) => {
    dispatch({
      type: 'restore',
      snapshot: { rain: normalizeRain(scenario.rain_mm_h), duration: normalizeDuration(scenario.duration_min), clog: scenario.clog, scenarioId: null },
    });
    dispatch({ type: 'select', selection: null });
  }, []);
  const closeChat = useCallback(() => setChatOpen(false), []);

  const togglePhoto = useCallback(() => {
    setChatOpen(false);
    if (!photoOpen || photoHidden) {
      setPhotoOpen(true);
      setPhotoHidden(false);
      setPicking(false);
    } else {
      setPhotoHidden(true);
    }
  }, [photoOpen, photoHidden]);

  const closePhoto = useCallback(() => {
    setPhotoOpen(false);
    setPhotoHidden(false);
    setPicking(false);
    setPhotoPoint(null);
    photoButtonRef.current?.focus();
  }, []);
  const toggleChat = useCallback(() => {
    setChatOpen((open) => {
      // one side panel at a time: the photo check folds away (its state is kept)
      if (!open && photoOpen) setPhotoHidden(true);
      return !open;
    });
  }, [photoOpen]);

  const startPicking = useCallback(() => {
    setPicking(true);
    // phones: the panel covers the map; it folds away until the point is set
    if (mobile) {
      setPhotoHidden(true);
      setSnap('peek');
    }
  }, [mobile]);

  const cancelPicking = useCallback(() => {
    setPicking(false);
    setPhotoHidden(false);
  }, []);

  const setPointFromUser = useCallback((at: LonLat | null) => {
    setPhotoPoint(at);
    if (at) mapRef.current?.flyTo(at, { zoom: PHOTO_POINT_ZOOM });
  }, []);

  const onPickPoint = useCallback((at: LonLat) => {
    setPhotoPoint(at);
    setPicking(false);
    setPhotoHidden(false);
  }, []);

  const onPhotoPin = useCallback((pin: PhotoPinState) => setPhotoPinState(pin), []);

  const undoPhotoClog = useCallback((edgeId: string) => dispatch({ type: 'resetClog', edgeId }), []);

  const applyPhotoClog = useCallback(
    (edgeId: string, k: number, at: LonLat) => {
      dispatch({ type: 'setClog', edgeId, value: k });
      dispatch({ type: 'select', selection: null });
      setHighlight(null);
      // phones and tablets: the panel covers too much of the map — it folds away (top bar brings it back)
      const fold = mobile || tablet;
      if (fold) {
        setPhotoHidden(true);
        setSnap('peek');
        // the panel with its "undo" is gone: the toast carries it (QA: undo was out of reach on phones)
        toast(t('photo.applied.toast', { pct: fmtNum(k * 100), street: arykStreet(graph, edgeId, lang) }), 'info', {
          label: t('photo.undo'),
          onClick: () => undoPhotoClog(edgeId),
        });
      }
      // the "clog → zone" frame of the scenario chips (clogStory), plus the photo point
      const points = photoFrame(dataset, simRef.current, edgeId, k, at);
      mapRef.current?.fitPoints(points, fold ? { padding: homePadding } : {});
    },
    [mobile, tablet, toast, t, graph, lang, dataset, homePadding, undoPhotoClog],
  );

  /** A photo outside the pilot area: fold the panel away and look at its point (the point stays). */
  const showPhotoOnMap = useCallback(() => {
    setPhotoHidden(true);
    setSnap('peek');
    if (photoPoint) mapRef.current?.flyTo(photoPoint, { zoom: PHOTO_CITY_ZOOM });
  }, [photoPoint]);

  // Toasts sit where captions do: above the folded sheet on phones, above the legend and the chat FAB
  // elsewhere. They live outside the page, so the offset is put on the root.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--toasts-bottom', `${captionBottom}px`);
    return () => {
      root.style.removeProperty('--toasts-bottom');
    };
  }, [captionBottom]);

  const applyPhotoElsewhere = useCallback(
    (area: string, edgeId: string | null, k: number, at: LonLat) => onOpenArea(area, { area, edgeId, k, at }),
    [onOpenArea],
  );

  // arrived from another area with a photo's clog: apply it here (architecture §18.7)
  const handoffDone = useRef(false);
  useEffect(() => {
    if (!handoff || handoffDone.current) return;
    handoffDone.current = true;
    onHandoffDone();
    const edgeId = handoff.edgeId && graph.arykById.has(handoff.edgeId) ? handoff.edgeId : (snapToAryk(graph, handoff.at)?.edgeId ?? null);
    if (!edgeId) {
      toast(t('photo.handoff.none'), 'error');
      mapRef.current?.flyTo(handoff.at, { zoom: PHOTO_POINT_ZOOM });
      return;
    }
    dispatch({ type: 'setClog', edgeId, value: handoff.k });
    toast(t('photo.applied.toast', { pct: fmtNum(handoff.k * 100), street: arykStreet(graph, edgeId, lang) }), 'info', {
      label: t('photo.undo'),
      onClick: () => undoPhotoClog(edgeId),
    });
    const points = photoFrame(dataset, { ...simRef.current, clog: {} }, edgeId, handoff.k, handoff.at);
    mapRef.current?.fitPoints(points, mobile ? { padding: homePadding } : {});
  }, [handoff, onHandoffDone, graph, toast, t, lang, dataset, mobile, homePadding, undoPhotoClog]);

  // a photo outside this area: show it on the city map
  useEffect(() => {
    if (photoPin?.kind === 'city' || photoPin?.kind === 'other') mapRef.current?.flyTo(photoPin.at, { zoom: PHOTO_CITY_ZOOM });
  }, [photoPin?.kind, photoPin?.at]);

  const selectZone = useCallback(
    (zone: Pick<Zone, 'node_id' | 'lon' | 'lat'>) => {
      dispatch({ type: 'select', selection: { type: 'zone', id: zone.node_id } });
      setHighlight(null);
      if (mobile) setSnap('peek');
      mapRef.current?.flyTo([zone.lon, zone.lat]);
    },
    [mobile],
  );

  const onZoneMarker = useCallback(
    (id: string) => {
      const zone = result.zones.find((z) => z.node_id === id);
      if (zone) selectZone(zone);
      setTab('zones');
      if (mobile) setMobileTab('totals');
    },
    [result.zones, selectZone, mobile],
  );

  const onRec = useCallback(
    (rec: Recommendation) => {
      const target = recTarget(graph, rec, lang);
      setHighlight(rec.node_id);
      if (target.edgeId) {
        dispatch({ type: 'select', selection: { type: 'edge', id: target.edgeId } });
        const at = mapRef.current?.edgeMidpoint(target.edgeId);
        if (at) mapRef.current?.flyTo(at);
        if (mobile) {
          setMobileTab('segment');
          setSnap('half');
        }
      } else {
        const node = graph.nodeById.get(rec.gap_nodes[0] ?? rec.node_id);
        if (node) mapRef.current?.flyTo([node.lon, node.lat]);
        if (mobile) setSnap('peek');
      }
    },
    [graph, mobile, lang],
  );

  /** DESIGN.md §10.1: the jury scenario lives in the pilot; elsewhere J and the button open it there. */
  const openJuryArea = useCallback(() => {
    requestFocusAfterSwitch('jury');
    onOpenArea(JURY_AREA);
  }, [onOpenArea]);

  const startJury = useCallback(() => {
    if (!juryHere) {
      openJuryArea();
      return;
    }
    if (!jury.available) {
      toast(t('jury.unavailable'), 'error');
      return;
    }
    // The scenario drives the camera: started before the first frame, it would play without it.
    if (mapReady) jury.start();
    else setJuryQueued(true);
  }, [jury, toast, t, mapReady, juryHere, openJuryArea]);

  useEffect(() => {
    if (!mapReady || !juryQueued) return;
    setJuryQueued(false);
    jury.start();
  }, [mapReady, juryQueued, jury]);

  // --- keyboard: J, and Space / → / Esc during the scenario (DESIGN.md §6) -----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || isTypingTarget(e.target)) return;
      if (picking && e.key === 'Escape') {
        cancelPicking();
        return;
      }
      if (jury.running) {
        if (e.key === ' ') {
          e.preventDefault();
          jury.togglePause();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          jury.next();
        } else if (e.key === 'Escape') {
          jury.stop();
        }
        return;
      }
      if (e.key === 'j' || e.key === 'J' || e.key === 'о' || e.key === 'О') {
        const el = e.target as HTMLElement | null;
        if (el?.closest('[role="application"]')) return;
        startJury();
      } else if (e.key === 'Escape' && sim.selection) {
        dispatch({ type: 'select', selection: null });
        setHighlight(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [jury, startJury, sim.selection, picking, cancelPicking]);

  const locked = jury.running;

  // --- real time: the model runs on the real rain until the user leaves for the simulator ---------------
  const liveRain = realWeather ? realTimeRain(realWeather) : null;
  const realTime = weatherMode === 'live' && liveRain !== null;
  /** The rain real time last put into the model (null: not in real time). */
  const appliedLiveRain = useRef<number | null>(null);
  const juryRunningRef = useRef(jury.running);
  juryRunningRef.current = jury.running;
  useEffect(() => {
    if (!realTime || liveRain === null) {
      appliedLiveRain.current = null;
      return;
    }
    if (jury.running) return; // the jury scenario drives the rain; its end restores this one
    appliedLiveRain.current = liveRain;
    if (simRef.current.rain !== liveRain) dispatch({ type: 'setRain', value: liveRain });
  }, [realTime, liveRain, jury.running]);
  // Any other change of the rain (slider, preset, scenario chip, the assistant) means the simulator.
  useEffect(() => {
    const applied = appliedLiveRain.current;
    if (applied === null || juryRunningRef.current || sim.rain === applied) return;
    appliedLiveRain.current = null;
    onWeatherMode('sim');
    // only the rain decides: the other effect's deps would re-run it on entering real time
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sim.rain]);
  const clogOf = (id: string) => sim.clog[id] ?? graph.arykById.get(id)?.k_clog ?? 0;

  const rainPanel = (
    <RainPanel
      rain={sim.rain}
      duration={sim.duration}
      presets={params.rain_presets_mm_h}
      onRain={(value) => dispatch({ type: 'setRain', value })}
      onDuration={(value) => dispatch({ type: 'setDuration', value })}
      collapsible={!mobile && shortScreen && !traits.drains}
      density={rainDensity}
      disabled={locked}
      hideTitle={mobile}
    />
  );
  const weatherBanner = (
    <WeatherBanner
      weather={realWeather}
      mode={weatherMode}
      onMode={onWeatherMode}
      onShowRain={(value) => {
        dispatch({ type: 'setRain', value });
        toast(t('weather.shown', { rain: value }));
      }}
      disabled={locked}
      compact={locked}
    />
  );
  const scenarioChips = (
    <ScenarioChips
      scenarios={dataset.scenarios}
      activeId={sim.scenarioId}
      hasClogs={Object.values(sim.clog).some((k) => k > 0)}
      onApply={(scenario) => {
        dispatch({ type: 'applyScenario', scenario });
        // Frame the whole story: the clogs, the surface path and the zones they flood.
        const story = clogStory(dataset, scenario);
        if (story) mapRef.current?.fitPoints(allStoryPoints(story));
      }}
      onReset={() => dispatch({ type: 'resetAllClogs' })}
      disabled={locked}
    />
  );
  const juryButton = juryHere ? (
    <JuryButton running={jury.running} waiting={juryQueued} progress={jury.progress} onStart={startJury} onStop={jury.stop} />
  ) : (
    <JuryElsewhere title={titleOf(JURY_AREA)} onOpen={openJuryArea} />
  );
  const totals = <TotalsPanel totals={result.totals} zones={result.zones.length} pending={pending} hideTitle={mobile} breakdown={breakdown} />;
  const legendDrains = traits.drains ? traits : null;
  const [switcherFocus, setSwitcherFocus] = useState(0);
  const switcher = <AreaSwitcher current={dataset.area} final focusSignal={switcherFocus} />;
  const openAreaMenu = () => {
    setSnap('half');
    setMobileTab('rain');
    setSwitcherFocus((n) => n + 1);
  };
  const liveArea = (
    <p className="visually-hidden" aria-live="polite" data-testid="area-announce">
      {announce && mapReady ? announce : ''}
    </p>
  );
  const segmentCard = selectedAryk ? (
    <SegmentCard
      aryk={selectedAryk}
      edge={result.edges[selectedAryk.id]}
      kClog={clogOf(selectedAryk.id)}
      onClog={(value) => dispatch({ type: 'setClog', edgeId: selectedAryk.id, value })}
      onReset={() => dispatch({ type: 'resetClog', edgeId: selectedAryk.id })}
      onClose={mobile ? undefined : () => selectEdge(null)}
      disabled={locked}
      autoFocus={!mobile && !jury.running}
    />
  ) : null;

  const tabsProps = {
    drains: traits.drains,
    graph,
    result,
    tab,
    onTab: setTab,
    activeZone,
    highlightedRec: highlight,
    onZone: (z: Zone) => selectZone(z),
    onRec,
    disabled: locked,
  };

  const map = (
    <Suspense fallback={null}>
      <MapView
        ref={mapRef}
        dataset={dataset}
        result={result}
        selection={sim.selection}
        culprits={culprits}
        padding={padding}
        homePadding={homePadding}
        mobile={mobile}
        reducedMotion={reducedMotion}
        showRecMarkers={recsVisible}
        activeZone={activeZone}
        interactive={!locked}
        onSelectEdge={selectEdge}
        onSelectZone={onZoneMarker}
        onReady={onMapReady}
        compactAttribution={mobile || rightOpen || narrowDesktop}
        onPickPoint={picking ? onPickPoint : null}
        photoPin={photoPin}
        // the jury story is told on its own: residents' marks would crowd it
        signals={jury.running ? undefined : liveMarks}
        areaTitle={titleOf}
        onOpenArea={onOpenArea}
      />
    </Suspense>
  );
  const loader = <MapLoader done={mapReady} text={announce ? t('map.loadingNamed', { title: titleOf(dataset.area) }) : undefined} />;

  const topBarPhoto = { expanded: photoVisible, controls: PHOTO_PANEL_ID, onClick: togglePhoto, buttonRef: photoButtonRef };
  const photoPanel = photoOpen ? (
    <div className={`photo-anchor ${mobile ? 'is-mobile' : ''}`} hidden={photoHidden}>
      <Suspense fallback={null}>
        <PhotoPanel
          id={PHOTO_PANEL_ID}
          dataset={dataset}
          clog={sim.clog}
          point={photoPoint}
          picking={picking}
          mobile={mobile}
          onPickStart={startPicking}
          onPickCancel={cancelPicking}
          onPoint={setPointFromUser}
          onPin={onPhotoPin}
          onApply={applyPhotoClog}
          onApplyElsewhere={applyPhotoElsewhere}
          areaTitle={titleOf}
          onUndo={undoPhotoClog}
          onShowOnMap={showPhotoOnMap}
          floodZones={pending ? null : result.zones.length}
          onClose={closePhoto}
          onShared={live.refresh}
        />
      </Suspense>
    </div>
  ) : null;
  const chatPanel = chatOpen ? (
    <div className={`chat-panel-anchor ${mobile ? 'is-mobile' : ''}`}>
      <Suspense fallback={null}>
        <ChatPanel key={dataset.area} id={CHAT_PANEL_ID} mobile={mobile} area={dataset.area} scenario={chatScenario} onScenario={applyChatScenario} onClose={closeChat} />
      </Suspense>
    </div>
  ) : null;
  const pickHint =
    picking && mobile ? (
      <div className="pick-hint" role="status" data-testid="photo-pick-hint">
        <MapPin size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{t('photo.place.pickingMobile')}</span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={cancelPicking}>
          {t('photo.place.cancel')}
        </button>
      </div>
    ) : null;

  const caption = jury.running ? (
    <JuryCaption step={jury.step} total={jury.total} text={jury.caption} paused={jury.paused} onPause={jury.togglePause} onNext={jury.next} onExit={jury.stop} />
  ) : null;

  if (mobile) {
    const mobileTabs: { id: MobileTab; label: string }[] = [
      { id: 'rain', label: t('sheet.tab.rain') },
      { id: 'totals', label: t('sheet.tab.totals') },
      { id: 'advice', label: t('sheet.tab.advice') },
      { id: 'segment', label: t('sheet.tab.segment') },
    ];
    return (
      <div className={`map-page is-mobile ${locked ? 'is-locked' : ''}`} style={sheetPeekStyle}>
        <TopBar mock={dataset.isMock} compact photo={topBarPhoto} area={dataset.area} onAreaMenu={openAreaMenu} />
        <main className="map-main">
        <div className="legend-popover-anchor" style={{ bottom: snapHeight(snap === 'full' ? 'half' : snap, viewportH) + GAP }}>
          <button type="button" className="btn btn-secondary btn-sm" aria-expanded={legendOpen} onClick={() => setLegendOpen((v) => !v)} data-testid="legend-button">
            <Layers size={16} strokeWidth={1.75} aria-hidden="true" />
            {t('legend.title')}
          </button>
          {legendOpen && (
            <div className="legend-popover" role="dialog" aria-label={t('legend.title')}>
              <button type="button" className="btn-icon btn-icon--sm legend-popover__close" aria-label={t('toast.close')} onClick={() => setLegendOpen(false)}>
                <X size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <Legend embedded drains={legendDrains} />
            </div>
          )}
        </div>
        {caption && (
          <div className="caption-anchor is-mobile" ref={setCaptionAnchor} style={{ bottom: captionBottom }}>
            {caption}
          </div>
        )}
        <BottomSheet
          snap={snap}
          onSnap={setSnap}
          peek={
            <div className="sheet-peek">
              {juryButton}
              <p className="sheet-peek__line num" data-testid="peek-summary">
                {t('totals.peek', { ponded: fmtNum(result.totals.ponded_m3), zones: result.zones.length })}
              </p>
            </div>
          }
        >
          <div className="sheet-tabs" role="tablist" aria-label={t('panel.aria')}>
            {mobileTabs.map((mt) => (
              <button
                key={mt.id}
                type="button"
                role="tab"
                aria-selected={mobileTab === mt.id}
                className={`sheet-tab ${mobileTab === mt.id ? 'is-active' : ''}`}
                onClick={() => setMobileTab(mt.id)}
                data-testid={`sheet-tab-${mt.id}`}
              >
                {mt.label}
              </button>
            ))}
          </div>
          <div className="sheet-content" role="tabpanel">
            {mobileTab === 'rain' && (
              <div className="stack-20">
                {switcher}
                {weatherBanner}
                {rainPanel}
                {scenarioChips}
              </div>
            )}
            {mobileTab === 'totals' && (
              <div className="stack-20">
                {totals}
                <ResultTabs {...tabsProps} only="zones" />
                <Disclaimer drains={legendDrains} />
              </div>
            )}
            {mobileTab === 'advice' && (
              <div className="stack-20">
                <ResultTabs {...tabsProps} only="recs" />
                <div className="stub-rows">
                  <PhotoButton variant="row" expanded={photoVisible} controls={PHOTO_PANEL_ID} onClick={togglePhoto} />
                  <ChatButton variant="row" expanded={chatOpen} controls={CHAT_PANEL_ID} onClick={toggleChat} />
                </div>
              </div>
            )}
            {mobileTab === 'segment' && (segmentCard ?? <p className="sheet-empty">{t('card.empty')}</p>)}
          </div>
        </BottomSheet>
        {pickHint}
        {photoPanel}
        {chatPanel}
        {loader}
        {map}
        {liveArea}
        </main>
      </div>
    );
  }

  return (
    <div
      className={`map-page ${tablet ? 'is-tablet' : ''} ${locked ? 'is-locked' : ''} ${rightOpen ? 'has-card' : ''}`}
      style={{ ['--caption-bottom' as string]: `${captionBottom}px` }}
    >
      <TopBar mock={dataset.isMock} compact={tablet} photo={topBarPhoto} area={dataset.area} />
      <main className="map-main">
      {/* an area with outlets adds the runoff split: the panel scrolls rather than squeezing the lists away */}
      {/* the weather banner adds height: the panel scrolls rather than pushing the totals out of view */}
      <aside className={`panel ${traits.drains || realWeather ? 'is-scrollable' : ''}`} aria-label={t('panel.aria')}>
        {switcher}
        {weatherBanner}
        {rainPanel}
        {scenarioChips}
        <div className="panel__jury">{juryButton}</div>
        {totals}
        <ResultTabs {...tabsProps} />
      </aside>
      {segmentCard && cardOpen && <div className="card-anchor">{segmentCard}</div>}
      {photoPanel}
      <div className="legend-anchor" ref={setLegendAnchor}>
        <Legend defaultOpen={false} drains={legendDrains} />
      </div>
      {chatPanel}
      <div className="chat-anchor">
        <ChatButton expanded={chatOpen} controls={CHAT_PANEL_ID} onClick={toggleChat} />
      </div>
      {caption && (
        <div className="caption-anchor" ref={setCaptionAnchor}>
          {caption}
        </div>
      )}
      {loader}
      {/* Last in the DOM: Tab reaches the panel before the map; stacking is set by z-index. */}
      {map}
      {liveArea}
      </main>
    </div>
  );
}
