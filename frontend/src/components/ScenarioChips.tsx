import { RotateCcw } from 'lucide-react';
import type { Scenario } from '../data/types';
import { useI18n, type MessageKey } from '../i18n/i18n';

interface ScenarioChipsProps {
  scenarios: readonly Scenario[];
  activeId: string | null;
  hasClogs: boolean;
  onApply: (scenario: Scenario) => void;
  onReset: () => void;
  disabled?: boolean;
}

/** Scenario buttons (architecture §8): only the ones with clogs — rain presets already cover the rest. */
export function ScenarioChips({ scenarios, activeId, hasClogs, onApply, onReset, disabled }: ScenarioChipsProps) {
  const { t } = useI18n();
  const withClogs = scenarios.filter((s) => Object.keys(s.clog).length > 0);
  if (withClogs.length === 0 && !hasClogs) return null;
  return (
    <div className="chips" role="group" aria-label={t('scenario.title')}>
      {withClogs.map((s) => (
        <button
          key={s.id}
          type="button"
          className={`chip ${activeId === s.id ? 'is-active' : ''}`}
          aria-pressed={activeId === s.id}
          onClick={() => onApply(s)}
          disabled={disabled}
          data-testid={`scenario-${s.id}`}
        >
          {t(s.title_key as MessageKey) || s.id}
        </button>
      ))}
      {hasClogs && (
        <button type="button" className="chip" onClick={onReset} disabled={disabled} data-testid="scenario-reset">
          <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
          {t('scenario.reset')}
        </button>
      )}
    </div>
  );
}
