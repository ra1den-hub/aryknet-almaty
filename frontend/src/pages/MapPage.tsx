import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Layers, MapPin, TriangleAlert, X } from 'lucide-react';
import type { PaddingOptions } from 'maplibre-gl';
import { loadDataset } from '../data/dataset';
import type { Dataset } from '../data/types';
import { run } from '../engine/graphEngine';
import type { LonLat, Recommendation, Zone } from '../engine/types';
import { useI18n } from '../i18n/i18n';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useElementHeight } from '../hooks/useElementHeight';
import { useIsMobile, useIsTablet, useMediaQuery, useReducedMotion } from '../hooks/useMediaQuery';
import { fmtNum } from '../lib/format';
import type { MapHandle, PhotoPin } from '../map/MapView';
import { initialSimState, simReducer, toSimInput } from '../state/simState';
import { allStoryPoints, clogStory } from '../state/clogStory';
import { useJuryScenario } from '../state/useJuryScenario';
import { BottomSheet, snapHeight, type SheetSnap } from '../components/BottomSheet';
import { JuryButton } from '../components/JuryButton';
import { JuryCaption } from '../components/JuryCaption';
import { MapLoader } from '../components/MapLoader';
import { MapShell, sheetPeekStyle } from '../components/MapShell';
import { Disclaimer, Legend } from '../components/Legend';
import { RainPanel } from '../components/RainPanel';
import { ScenarioChips } from '../components/ScenarioChips';
import { ResultTabs, recTarget, type ResultTab } from '../components/ResultTabs';
import { SegmentCard } from '../components/SegmentCard';
import { ChatStub } from '../components/StageTwoStubs';
import { PhotoButton } from '../components/PhotoButton';
import { TopBar } from '../components/TopBar';
import { TotalsPanel } from '../components/TotalsPanel';
import { useToast } from '../components/Toasts';
import { arykStreet } from '../lib/labels';
import type { PhotoPinState } from '../photo/PhotoPanel';
import { photoFrame } from '../photo/place';

// MapLibre (1.1 MB) is its own chunk: the panels work while it is still on the way (see map/preload.ts).
const MapView = lazy(() => import('../map/MapView').then((m) => ({ default: m.MapView })));
// The photo check is its own chunk, loaded on the first open (or on hover of its button).
const PhotoPanel = lazy(() => import('../photo/PhotoPanel'));

type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; dataset: Dataset };

export default function MapPage() {
  const { t } = useI18n();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    loadDataset()
      .then((dataset) => !cancelled && setState({ status: 'ready', dataset }))
      .catch((error: unknown) => !cancelled && setState({ status: 'error', message: error instanceof Error ? error.message : String(error) }));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (state.status === 'ready') return <MapScreen dataset={state.dataset} />;
  if (state.status === 'loading') return <MapShell />;
  return (
    <div className="map-page">
      <TopBar mock={false} compact={false} />
      <div className="map-status" role="alert">
        <p className="map-status__error">
          <TriangleAlert size={20} strokeWidth={1.75} aria-hidden="true" />
          {t('map.error')}
        </p>
        <p className="map-status__detail">{state.message}</p>
        <button type="button" className="btn btn-secondary" onClick={() => setAttempt((n) => n + 1)}>
          {t('map.retry')}
        </button>
      </div>
    </div>
  );
}

type MobileTab = 'rain' | 'totals' | 'advice' | 'segment';

const PANEL = { desktop: 380, tablet: 320 } as const;
const CARD = { desktop: 340, tablet: 300 } as const;
const GAP = 12;
const TOPBAR_OFFSET = 68;
/** The caption clears the chat FAB (48 px + gaps) on the right. */
const CAPTION_BOTTOM_MIN = 84;
/** Caption height before it is measured (two lines). */
const CAPTION_RESERVE = 88;
/** Largest zone circle radius (64 px) plus the volume chip above it, minus the top bar gap. */
const ZONE_MARKER_ROOM = 64;
const DEBOUNCE_MS = 120;
const PHOTO_PANEL_ID = 'photo-panel';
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

function MapScreen({ dataset }: { dataset: Dataset }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const { graph, params } = dataset;
  const mobile = useIsMobile();
  const tablet = useIsTablet();
  const shortScreen = useMediaQuery('(max-height: 719.98px)');
  /** Below this the full attribution line runs into the rain panel: fold it to the (i) button. */
  const narrowDesktop = useMediaQuery('(max-width: 1279.98px)');
  const reducedMotion = useReducedMotion();
  const mapRef = useRef<MapHandle>(null);

  const [sim, dispatch] = useReducer(simReducer, params, initialSimState);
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
  /** Start frame: panels and the (collapsed or open) legend, no card, no caption. */
  const homePadding = useMemo<PaddingOptions>(() => {
    if (mobile) return { top: 64, left: GAP, right: GAP, bottom: snapHeight('peek', viewportH) + GAP };
    const panel = tablet ? PANEL.tablet : PANEL.desktop;
    // The floating legend sits over the map's bottom edge: keep the network above it.
    const bottom = legendHeight > 0 ? legendHeight + 2 * GAP : GAP;
    return { top: TOPBAR_OFFSET, bottom, left: panel + 2 * GAP, right: GAP };
  }, [mobile, tablet, legendHeight, viewportH]);
  const padding = useMemo<PaddingOptions>(() => {
    if (mobile) return { ...homePadding, bottom: snapHeight(snap === 'full' ? 'half' : snap, viewportH) + GAP };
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
  const togglePhoto = useCallback(() => {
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
        toast(t('photo.applied.toast', { pct: fmtNum(k * 100), street: arykStreet(graph, edgeId, lang) }));
      }
      // the "clog → zone" frame of the scenario chips (clogStory), plus the photo point
      const points = photoFrame(dataset, simRef.current, edgeId, k, at);
      mapRef.current?.fitPoints(points, fold ? { padding: homePadding } : {});
    },
    [mobile, tablet, toast, t, graph, lang, dataset, homePadding],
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

  const undoPhotoClog = useCallback((edgeId: string) => dispatch({ type: 'resetClog', edgeId }), []);

  // a photo outside the pilot area: show it on the city map
  useEffect(() => {
    if (photoPin?.kind === 'city') mapRef.current?.flyTo(photoPin.at, { zoom: PHOTO_CITY_ZOOM });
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

  const startJury = useCallback(() => {
    if (!jury.available) {
      toast(t('jury.unavailable'), 'error');
      return;
    }
    // The scenario drives the camera: started before the first frame, it would play without it.
    if (mapReady) jury.start();
    else setJuryQueued(true);
  }, [jury, toast, t, mapReady]);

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
  const clogOf = (id: string) => sim.clog[id] ?? graph.arykById.get(id)?.k_clog ?? 0;

  const rainPanel = (
    <RainPanel
      rain={sim.rain}
      duration={sim.duration}
      presets={params.rain_presets_mm_h}
      onRain={(value) => dispatch({ type: 'setRain', value })}
      onDuration={(value) => dispatch({ type: 'setDuration', value })}
      collapsible={!mobile && shortScreen}
      disabled={locked}
      hideTitle={mobile}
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
  const juryButton = <JuryButton running={jury.running} waiting={juryQueued} progress={jury.progress} onStart={startJury} onStop={jury.stop} />;
  const totals = <TotalsPanel totals={result.totals} zones={result.zones.length} pending={pending} hideTitle={mobile} />;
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
      />
    </Suspense>
  );
  const loader = <MapLoader done={mapReady} />;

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
          onUndo={undoPhotoClog}
          onShowOnMap={showPhotoOnMap}
          floodZones={pending ? null : result.zones.length}
          onClose={closePhoto}
        />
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
        <TopBar mock={dataset.isMock} compact photo={topBarPhoto} />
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
              <Legend embedded />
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
                {rainPanel}
                {scenarioChips}
              </div>
            )}
            {mobileTab === 'totals' && (
              <div className="stack-20">
                {totals}
                <ResultTabs {...tabsProps} only="zones" />
                <Disclaimer />
              </div>
            )}
            {mobileTab === 'advice' && (
              <div className="stack-20">
                <ResultTabs {...tabsProps} only="recs" />
                <div className="stub-rows">
                  <PhotoButton variant="row" expanded={photoVisible} controls={PHOTO_PANEL_ID} onClick={togglePhoto} />
                  <ChatStub variant="row" />
                </div>
              </div>
            )}
            {mobileTab === 'segment' && (segmentCard ?? <p className="sheet-empty">{t('card.empty')}</p>)}
          </div>
        </BottomSheet>
        {pickHint}
        {photoPanel}
        {loader}
        {map}
        </main>
      </div>
    );
  }

  return (
    <div
      className={`map-page ${tablet ? 'is-tablet' : ''} ${locked ? 'is-locked' : ''} ${rightOpen ? 'has-card' : ''}`}
      style={{ ['--caption-bottom' as string]: `${captionBottom}px` }}
    >
      <TopBar mock={dataset.isMock} compact={tablet} photo={topBarPhoto} />
      <main className="map-main">
      <aside className="panel" aria-label={t('panel.aria')}>
        {rainPanel}
        {scenarioChips}
        <div className="panel__jury">{juryButton}</div>
        {totals}
        <ResultTabs {...tabsProps} />
      </aside>
      {segmentCard && cardOpen && <div className="card-anchor">{segmentCard}</div>}
      {photoPanel}
      <div className="legend-anchor" ref={setLegendAnchor}>
        <Legend defaultOpen={false} />
      </div>
      <div className="chat-anchor">
        <ChatStub />
      </div>
      {caption && (
        <div className="caption-anchor" ref={setCaptionAnchor}>
          {caption}
        </div>
      )}
      {loader}
      {/* Last in the DOM: Tab reaches the panel before the map; stacking is set by z-index. */}
      {map}
      </main>
    </div>
  );
}
