import { useId, useMemo, useRef, type KeyboardEvent } from 'react';
import { ChevronRight, CircleCheck, Construction, BrushCleaning } from 'lucide-react';
import type { EngineGraph, Recommendation, RunResult, Zone } from '../engine/types';
import { useI18n, type Lang } from '../i18n/i18n';
import { fmtNum, fmtPct, withUnit } from '../lib/format';
import { arykStreet, nodeLabel } from '../lib/labels';

export type ResultTab = 'zones' | 'recs';

/** Below this a volume rounds to "0 м³" and is not worth promising. */
const MIN_SHOWN_M3 = 0.5;

interface ResultTabsProps {
  graph: EngineGraph;
  result: RunResult;
  tab: ResultTab;
  onTab: (tab: ResultTab) => void;
  activeZone: string | null;
  highlightedRec: string | null;
  onZone: (zone: Zone) => void;
  onRec: (rec: Recommendation) => void;
  /** Mobile: tabs replaced by separate sheet tabs, show one list only. */
  only?: ResultTab;
  disabled?: boolean;
  /** The area has rivers or assumed drains: overflow of a full aryk ends there, not at the area exit. */
  drains?: boolean;
}

/** The edge (or node) a recommendation is about, for labels and camera targets. */
export function recTarget(
  graph: EngineGraph,
  rec: Recommendation,
  lang: Lang = 'ru',
): { edgeId: string | null; street: string; nodeLabel: string } {
  const edgeId = rec.action === 'clean' ? (rec.clean_edges[0]?.edge_id ?? null) : (rec.overloaded_edges[0]?.edge_id ?? null);
  const aryk = edgeId ? graph.arykById.get(edgeId) : undefined;
  const gap = rec.gap_nodes[0];
  const street = aryk ? arykStreet(graph, aryk.id, lang) : nodeLabel(graph, gap ?? rec.node_id, lang);
  return { edgeId: aryk?.id ?? null, street, nodeLabel: nodeLabel(graph, rec.node_id, lang) };
}

export function ResultTabs({ graph, result, tab, onTab, activeZone, highlightedRec, onZone, onRec, only, disabled, drains = false }: ResultTabsProps) {
  const { t, lang } = useI18n();
  /** Some aryk runs at or over its capacity (red on the map) although nothing ponds. */
  const atLimit = useMemo(() => result.zones.length === 0 && Object.values(result.edges).some((e) => e.load >= 1), [result]);
  const baseId = useId();
  const tabRefs = useRef<Record<ResultTab, HTMLButtonElement | null>>({ zones: null, recs: null });
  const current = only ?? tab;
  const tabs: ResultTab[] = ['zones', 'recs'];

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next: ResultTab = current === 'zones' ? 'recs' : 'zones';
    onTab(next);
    tabRefs.current[next]?.focus();
  };

  const reason = (rec: Recommendation): string => {
    if (rec.action === 'clean') {
      const top = rec.clean_edges[0];
      const k = top ? (result.edges[top.edge_id]?.k_clog ?? 0) : 0;
      return t('recs.reason.clean', { pct: fmtPct(k), volume: fmtNum(rec.volume_m3) });
    }
    return `${rebuildReason(rec)} · ${cleaningEffect(rec)}`;
  };

  const rebuildReason = (rec: Recommendation): string => {
    const top = rec.overloaded_edges[0];
    if (top) return t('recs.reason.rebuild', { pct: fmtPct(top.load) });
    const gap = rec.gap_nodes[0] ? graph.nodeById.get(rec.gap_nodes[0]) : undefined;
    if (gap) return t('recs.reason.gap', { label: nodeLabel(graph, gap.id, lang) });
    // Nothing upstream to blame: the district outlet itself cannot take the water.
    const zone = result.zones.find((z) => z.node_id === rec.node_id);
    return t(zone?.kind === 'outlet' ? 'recs.reason.outlet' : 'recs.reason.rebuildGeneric');
  };

  /** clean_reduces_m3 can be 0 or negative: cleaning upstream brings more water to this zone. */
  const cleaningEffect = (rec: Recommendation): string =>
    rec.clean_reduces_m3 >= MIN_SHOWN_M3
      ? t('recs.clean.helps', { volume: fmtNum(rec.clean_reduces_m3) })
      : t('recs.clean.none');

  const zonesList = (
    <ul className="rows" data-testid="zones-list">
      {result.zones.length === 0 && (
        <li className="rows__empty" data-testid="zones-empty">
          <CircleCheck size={20} strokeWidth={1.75} aria-hidden="true" />
          {/* red aryks with no zone look like a contradiction: say where their overflow goes */}
          {atLimit ? t(drains ? 'zones.empty.atLimit.drains' : 'zones.empty.atLimit.exit') : t('zones.empty')}
        </li>
      )}
      {result.zones.map((z) => (
        <li key={z.node_id}>
          <button
            type="button"
            className={`row ${activeZone === z.node_id ? 'is-active is-flood' : ''}`}
            onClick={() => onZone(z)}
            disabled={disabled}
            data-testid="zone-row"
          >
            <span className="row__dot" aria-hidden="true" />
            <span className="row__main">
              <span className="row__title">{nodeLabel(graph, z.node_id, lang)}</span>
              <span className="row__sub">
                {t(z.kind === 'outlet' ? 'zones.kind.outlet' : 'zones.kind.sink', { inflow: fmtNum(z.inflow_lps) })}
              </span>
            </span>
            <span className="row__value num">{withUnit(fmtNum(z.volume_m3), t('unit.m3'))}</span>
            <ChevronRight size={16} strokeWidth={1.75} className="row__chevron" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );

  const recsList = (
    <ul className="rows" data-testid="recs-list">
      {result.recommendations.length === 0 && (
        <li className="rows__empty">
          <CircleCheck size={20} strokeWidth={1.75} aria-hidden="true" />
          {t('recs.empty')}
        </li>
      )}
      {result.recommendations.map((rec) => {
        const target = recTarget(graph, rec, lang);
        const effect = rec.action === 'clean' ? (rec.clean_edges[0]?.reduces_m3 ?? rec.clean_reduces_m3) : rec.volume_m3;
        return (
          <li key={`${rec.node_id}-${rec.action}`}>
            <button
              type="button"
              className={`row row--rec is-${rec.action} ${highlightedRec === rec.node_id ? 'is-active' : ''}`}
              onClick={() => onRec(rec)}
              disabled={disabled}
              data-testid={`rec-row-${rec.action}`}
            >
              <span className={`mini-marker is-${rec.action}`} aria-hidden="true">
                {rec.action === 'clean' ? <BrushCleaning size={12} strokeWidth={2} /> : <Construction size={12} strokeWidth={2} />}
              </span>
              <span className="row__main">
                <span className={`tag is-${rec.action}`}>{t(rec.action === 'clean' ? 'recs.clean' : 'recs.rebuild')}</span>
                <span className="row__title">{target.street}</span>
                <span className="row__sub">
                  {reason(rec)} · {t('recs.at', { label: target.nodeLabel })}
                </span>
              </span>
              <span className="row__value num">
                {rec.action === 'clean' ? t('recs.effect', { volume: fmtNum(effect) }) : withUnit(fmtNum(effect), t('unit.m3'))}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );

  if (only) return only === 'zones' ? zonesList : recsList;

  return (
    <section className="result-tabs" aria-label={t('tabs.aria')}>
      <div className="tabs" role="tablist" aria-label={t('tabs.aria')}>
        {tabs.map((id) => (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            type="button"
            role="tab"
            id={`${baseId}-tab-${id}`}
            aria-selected={current === id}
            aria-controls={`${baseId}-panel-${id}`}
            tabIndex={current === id ? 0 : -1}
            className={`tab ${current === id ? 'is-active' : ''}`}
            onClick={() => onTab(id)}
            onKeyDown={onTabKey}
            data-testid={`tab-${id}`}
          >
            {id === 'zones' ? t('tabs.zones', { n: result.zones.length }) : t('tabs.recs', { n: result.recommendations.length })}
          </button>
        ))}
      </div>
      <div className="tab-panel" role="tabpanel" id={`${baseId}-panel-${current}`} aria-labelledby={`${baseId}-tab-${current}`} tabIndex={0}>
        {current === 'zones' ? zonesList : recsList}
      </div>
    </section>
  );
}
