import { useId, useState } from 'react';
import { ArrowUp, BrushCleaning, ChevronDown, Construction, Info, Leaf } from 'lucide-react';
import { useI18n } from '../i18n/i18n';
import type { AreaTraits } from '../data/types';
import { AssumedBadge } from './AssumedBadge';

/** Area with outlets (DESIGN.md §10.2): extra legend rows and the second disclaimer sentence. */
export type LegendDrains = Pick<AreaTraits, 'assumedStreets'> | null;

interface LegendProps {
  defaultOpen?: boolean;
  /** Inside the mobile popover the panel is always expanded and has no toggle. */
  embedded?: boolean;
  drains?: LegendDrains;
}

/** "Толе би, Гоголя и Мукагали Макатаева": names from the data, never from the code. */
function listNames(names: readonly string[], and: string): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1] ?? ''}`;
}

export function Disclaimer({ drains = null }: { drains?: LegendDrains }) {
  const { t, lang } = useI18n();
  const streets = drains ? listNames(drains.assumedStreets.map((s) => (lang === 'kk' ? s.kk : s.ru)), t('list.and')) : '';
  return (
    <p className="disclaimer" data-testid="disclaimer">
      <Info size={14} strokeWidth={1.75} aria-hidden="true" />
      <span>
        {t('disclaimer')}
        {drains && ` ${streets ? t('disclaimer.drains', { streets }) : ''} ${t('disclaimer.areas')}`}
      </span>
    </p>
  );
}

export function LegendBody({ drains = null }: { drains?: LegendDrains }) {
  const { t } = useI18n();
  return (
    <div className="legend__body">
      <div className="legend__scale">
        <span className="legend__caption">{t('legend.load')}</span>
        <span className="legend__gradient" aria-hidden="true" />
        <span className="legend__ticks num" aria-hidden="true">
          <span style={{ left: '0%' }}>0</span>
          <span style={{ left: '60%' }}>60</span>
          <span style={{ left: '85%' }}>85</span>
          <span style={{ left: '100%' }}>100&nbsp;%+</span>
        </span>
        <span className="legend__limit">{t('legend.limit')}</span>
      </div>
      <ul className="legend__items">
        <li>
          <span className="swatch swatch--osm" aria-hidden="true" />
          {t('legend.osm')}
        </li>
        <li>
          <span className="swatch swatch--generated" aria-hidden="true" />
          {t('legend.generated')}
        </li>
        <li>
          <span className="swatch swatch--road" aria-hidden="true" />
          {t('legend.road')}
        </li>
        <li>
          <span className="swatch swatch--zone" aria-hidden="true" />
          {t('legend.zone')}
        </li>
        <li className="legend__markers">
          <span className="legend__marker">
            <span className="mini-marker is-clog" aria-hidden="true">
              <Leaf size={10} strokeWidth={2} />
            </span>
            {t('legend.clog')}
          </span>
          <span className="legend__marker">
            <span className="mini-marker is-clean" aria-hidden="true">
              <BrushCleaning size={10} strokeWidth={2} />
            </span>
            {t('legend.clean')}
          </span>
          <span className="legend__marker">
            <span className="mini-marker is-rebuild" aria-hidden="true">
              <Construction size={10} strokeWidth={2} />
            </span>
            {t('legend.rebuild')}
          </span>
        </li>
        <li>
          <ArrowUp size={14} strokeWidth={1.75} className="legend__arrow" aria-hidden="true" />
          {t('legend.slope')}
        </li>
        {drains && (
          <>
            <li className="legend__outlets" data-testid="legend-outlets">
              <span className="legend__caption">{t('legend.outlets')}</span>
              <span className="legend__outlet">
                <span className="drain-swatch is-river" aria-hidden="true" />
                {t('legend.outlet.river')}
              </span>
              <span className="legend__outlet">
                <span className="drain-swatch is-collector" aria-hidden="true" />
                <span>
                  {t('legend.outlet.collector')} <AssumedBadge />
                </span>
              </span>
              <span className="legend__outlet">
                <span className="drain-swatch is-boundary" aria-hidden="true" />
                {t('legend.outlet.boundary')}
              </span>
            </li>
            <li>
              <span className="swatch swatch--river" aria-hidden="true" />
              {t('legend.river')}
            </li>
          </>
        )}
      </ul>
    </div>
  );
}

export function Legend({ defaultOpen = true, embedded, drains = null }: LegendProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  if (embedded) {
    return (
      <div className="legend legend--embedded">
        <LegendBody drains={drains} />
        <Disclaimer drains={drains} />
      </div>
    );
  }
  return (
    <section className={`legend ${open ? 'is-open' : ''}`} aria-label={t('legend.title')} data-testid="legend">
      <button type="button" className="legend__toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}>
        <span className="label">{open ? t('legend.title') : t('legend.collapsed')}</span>
        <ChevronDown size={16} strokeWidth={1.75} className={open ? 'is-flipped' : ''} aria-hidden="true" />
      </button>
      <div id={bodyId} hidden={!open}>
        <LegendBody drains={drains} />
        <Disclaimer drains={drains} />
      </div>
    </section>
  );
}
