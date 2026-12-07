import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Info, TriangleAlert, X } from 'lucide-react';
import { useI18n } from '../i18n/i18n';

type ToastKind = 'info' | 'error';
/** One button in an info toast, e.g. "undo" right after a change made while the panel folded away. */
export interface ToastAction {
  label: string;
  onClick: () => void;
}
interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
  action?: ToastAction;
}

const AUTO_CLOSE_MS = 4000;
/** A toast with a button stays longer: time to read it and reach the button. */
const AUTO_CLOSE_ACTION_MS = 8000;
const MAX_TOASTS = 2;

type ShowToast = (text: string, kind?: ToastKind, action?: ToastAction) => void;

const ToastContext = createContext<ShowToast | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());
  const { t } = useI18n();

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((x) => x.id !== id));
    const timer = timers.current.get(id);
    if (timer) window.clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const show = useCallback(
    (text: string, kind: ToastKind = 'info', action?: ToastAction) => {
      const id = nextId.current++;
      setToasts((list) => [...list.filter((x) => x.text !== text), { id, kind, text, action }].slice(-MAX_TOASTS));
      // errors stay until closed by hand (DESIGN.md §5.9)
      if (kind === 'info') {
        timers.current.set(id, window.setTimeout(() => dismiss(id), action ? AUTO_CLOSE_ACTION_MS : AUTO_CLOSE_MS));
      }
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((timer) => window.clearTimeout(timer));
  }, []);

  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast is-${toast.kind}`} data-testid="toast">
            {toast.kind === 'error' ? (
              <TriangleAlert size={20} strokeWidth={1.75} className="toast__icon is-error" aria-hidden="true" />
            ) : (
              <Info size={20} strokeWidth={1.75} className="toast__icon" aria-hidden="true" />
            )}
            <span className="toast__text">{toast.text}</span>
            {toast.action && (
              <button
                type="button"
                className="btn btn-secondary btn-sm toast__action"
                onClick={() => {
                  toast.action?.onClick();
                  dismiss(toast.id);
                }}
                data-testid="toast-action"
              >
                {toast.action.label}
              </button>
            )}
            <button type="button" className="btn-icon btn-icon--sm" aria-label={t('toast.close')} onClick={() => dismiss(toast.id)}>
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
