/** Radio group of equal cells (DESIGN.md §5.2) with roving tabindex and arrow keys. */
import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface SegmentedOption<T> {
  value: T;
  label: ReactNode;
  ariaLabel?: string;
  testId?: string;
}

interface SegmentedProps<T> {
  label: string;
  labelledBy?: string;
  options: readonly SegmentedOption<T>[];
  /** null — none selected (e.g. a slider moved away from every preset). */
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}

export function Segmented<T extends string | number>({ label, labelledBy, options, value, onChange, disabled, className }: SegmentedProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = options.findIndex((o) => o.value === value);
  const focusIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = (index + delta + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onChange(option.value);
    refs.current[next]?.focus();
  };

  return (
    <div
      className={['segmented', className].filter(Boolean).join(' ')}
      role="radiogroup"
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
    >
      {options.map((o, i) => {
        const checked = o.value === value;
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={o.ariaLabel}
            tabIndex={i === focusIndex ? 0 : -1}
            className={`segmented__cell ${checked ? 'is-selected' : ''}`}
            disabled={disabled}
            data-testid={o.testId}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
