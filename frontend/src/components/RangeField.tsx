/** Native range input styled per DESIGN.md §5.3; PageUp/PageDown move ×5 steps. */
import { useId, type CSSProperties, type KeyboardEvent } from 'react';

interface RangeFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  valueText: string;
  minText: string;
  maxText: string;
  onChange: (value: number) => void;
  /** CSS colour for the filled part (k_clog changes it by value). */
  fill?: string;
  disabled?: boolean;
  testId?: string;
  describedBy?: string;
}

export function RangeField({ label, value, min, max, step, valueText, minText, maxText, onChange, fill, disabled, testId, describedBy }: RangeFieldProps) {
  const id = useId();
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const style = { '--fill': `${pct}%`, ...(fill ? { '--fill-color': fill } : {}) } as CSSProperties;

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'PageUp' && e.key !== 'PageDown') return;
    e.preventDefault();
    const next = value + (e.key === 'PageUp' ? 5 : -5) * step;
    onChange(Math.min(max, Math.max(min, next)));
  };

  return (
    <div className="range">
      <div className="range__head">
        <label className="label" htmlFor={id}>
          {label}
        </label>
        <output className="range__value num" htmlFor={id}>
          {valueText}
        </output>
      </div>
      <input
        id={id}
        type="range"
        className="range__input"
        min={min}
        max={max}
        step={step}
        value={value}
        style={style}
        aria-valuetext={valueText}
        aria-describedby={describedBy}
        disabled={disabled}
        data-testid={testId}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
        onKeyDown={onKeyDown}
      />
      <div className="range__limits num" aria-hidden="true">
        <span>{minText}</span>
        <span>{maxText}</span>
      </div>
    </div>
  );
}
