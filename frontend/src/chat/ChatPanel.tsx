/**
 * «Спросить ArykNet»: a dialogue with Claude about the map. Claude changes the scenario only through
 * tools that run the same model; an answer that changed it comes with the new scenario, which the
 * map applies, and a "put it back" button. Loaded lazily on the first open (own chunk).
 */
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { LoaderCircle, MessageCircle, RotateCcw, Send, TriangleAlert, X } from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n/i18n';
import { PHOTO_API_URL } from '../photo/api';
import { askArykNet, CHAT_MAX_CHARS, type ChatErrorKind, type ChatMessage, type ChatScenario } from './api';
import './chat.css';

export interface ChatPanelProps {
  id: string;
  mobile: boolean;
  area: string;
  /** The scenario on the map now (what the question is about). */
  scenario: ChatScenario;
  /** Show this scenario on the map (an answer changed it, or "put it back"). */
  onScenario: (scenario: ChatScenario) => void;
  onClose: () => void;
  /** Override for tests; defaults to `VITE_API_URL`. */
  apiUrl?: string | null;
}

interface Entry extends ChatMessage {
  /** Assistant answers that changed the map keep the scenario from before, for "put it back". */
  before?: ChatScenario;
  undone?: boolean;
}

const ERROR_KEY: Record<ChatErrorKind, MessageKey> = {
  unavailable: 'chat.error.unavailable',
  offline: 'chat.error.offline',
  timeout: 'chat.error.timeout',
  rate_limited: 'chat.error.rate_limited',
  busy: 'chat.error.busy',
  daily_limit: 'chat.error.daily_limit',
  ai_failed: 'chat.error.ai_failed',
  ai_refused: 'chat.error.ai_refused',
  origin: 'chat.error.server',
  bad_request: 'chat.error.server',
  bad_response: 'chat.error.server',
  server: 'chat.error.server',
};

const SUGGESTIONS: MessageKey[] = ['chat.suggest.clog', 'chat.suggest.rain', 'chat.suggest.first'];

export default function ChatPanel({ id, mobile, area, scenario, onScenario, onClose, apiUrl = PHOTO_API_URL }: ChatPanelProps) {
  const { t, lang } = useI18n();
  const titleId = useId();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ kind: ChatErrorKind; question: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scenarioRef = useRef(scenario);
  scenarioRef.current = scenario;

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [entries, loading, error]);
  useEffect(() => {
    if (!mobile) inputRef.current?.focus();
  }, [mobile]);

  const send = async (text: string, history: Entry[]) => {
    const question = text.trim().slice(0, CHAT_MAX_CHARS);
    if (!question || loading || !apiUrl) return;
    const next: Entry[] = [...history, { role: 'user', content: question }];
    setEntries(next);
    setDraft('');
    setError(null);
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    const before = scenarioRef.current;
    const outcome = await askArykNet({
      apiUrl,
      messages: next.map(({ role, content }) => ({ role, content })),
      scenario: before,
      area,
      lang,
      signal: controller.signal,
    });
    if (controller.signal.aborted && !outcome.ok && outcome.error === 'aborted') return;
    setLoading(false);
    if (!outcome.ok) {
      if (outcome.error === 'aborted') return;
      setEntries(history);
      setDraft(question);
      setError({ kind: outcome.error, question });
      return;
    }
    const { answer } = outcome;
    const changed = answer.scenario_changed && answer.area === area;
    setEntries([...next, { role: 'assistant', content: answer.reply, ...(changed ? { before } : {}) }]);
    if (changed) onScenario(answer.scenario);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send(draft, entries);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(draft, entries);
    }
  };
  const undo = (index: number) => {
    const entry = entries[index];
    if (!entry?.before) return;
    onScenario(entry.before);
    setEntries(entries.map((e, i) => (i === index ? { ...e, undone: true } : e)));
  };
  const restart = () => {
    abortRef.current?.abort();
    setLoading(false);
    setEntries([]);
    setError(null);
    setDraft('');
    inputRef.current?.focus();
  };

  return (
    <section id={id} className={`chat-panel ${mobile ? 'is-mobile' : ''}`} aria-labelledby={titleId} data-testid="chat-panel">
      <header className="chat-panel__head">
        <h2 id={titleId} className="chat-panel__title">
          <MessageCircle size={18} strokeWidth={1.75} aria-hidden="true" />
          {t('chat.title')}
        </h2>
        <div className="chat-panel__actions">
          {entries.length > 0 && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={restart} data-testid="chat-restart">
              <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
              {t('chat.restart')}
            </button>
          )}
          <button type="button" className="btn-icon chat-panel__close" aria-label={t('chat.close')} onClick={onClose}>
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="chat-panel__list" ref={listRef} aria-live="polite" aria-busy={loading}>
        {entries.length === 0 && (
          <div className="chat-intro">
            <p>{t('chat.intro')}</p>
            {apiUrl && (
              <div className="chat-suggest">
                {SUGGESTIONS.map((key) => (
                  <button key={key} type="button" className="chat-suggest__item" onClick={() => void send(t(key), [])} data-testid="chat-suggestion">
                    {t(key)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {entries.map((entry, index) => (
          <div key={index} className={`chat-msg chat-msg--${entry.role}`} data-testid={`chat-msg-${entry.role}`}>
            <p className="chat-msg__text">{entry.content}</p>
            {entry.before && (
              <p className="chat-msg__note">
                {entry.undone ? t('chat.map.undone') : t('chat.map.changed')}
                {!entry.undone && (
                  <button type="button" className="chat-msg__undo" onClick={() => undo(index)} data-testid="chat-undo">
                    {t('chat.map.undo')}
                  </button>
                )}
              </p>
            )}
          </div>
        ))}
        {loading && (
          <p className="chat-msg chat-msg--assistant chat-msg--loading" role="status" data-testid="chat-loading">
            <LoaderCircle size={16} strokeWidth={1.75} className="spin" aria-hidden="true" />
            {t('chat.loading')}
          </p>
        )}
        {error && (
          <p className="chat-error" role="alert" data-testid="chat-error">
            <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>{t(ERROR_KEY[error.kind])}</span>
          </p>
        )}
      </div>

      {apiUrl ? (
        <form className="chat-form" onSubmit={onSubmit}>
          <label className="visually-hidden" htmlFor={`${id}-input`}>
            {t('chat.input.label')}
          </label>
          <textarea
            id={`${id}-input`}
            ref={inputRef}
            className="chat-form__input"
            rows={2}
            maxLength={CHAT_MAX_CHARS}
            placeholder={t('chat.input.placeholder')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={loading}
            data-testid="chat-input"
          />
          <button type="submit" className="btn btn-primary chat-form__send" disabled={loading || !draft.trim()} aria-label={t('chat.send')} data-testid="chat-send">
            <Send size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <p className="chat-form__note">{t('chat.note')}</p>
        </form>
      ) : (
        <p className="chat-offline" data-testid="chat-offline">
          {t('chat.error.unavailable')}
        </p>
      )}
    </section>
  );
}
