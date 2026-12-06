import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import ru from './ru.json';
import kk from './kk.json';

export type Lang = 'ru' | 'kk';
export type MessageKey = keyof typeof ru;
type Vars = Record<string, string | number>;

const packs: Record<Lang, Partial<Record<MessageKey, string>>> = { ru, kk };
const STORAGE_KEY = 'aryknet.lang';

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

/** Translate outside React (tests, non-component code). Missing kk keys fall back to ru. */
export function translate(lang: Lang, key: MessageKey, vars?: Vars): string {
  return interpolate(packs[lang][key] ?? ru[key] ?? key, vars);
}

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: MessageKey, vars?: Vars) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

function initialLang(): Lang {
  if (typeof window === 'undefined') return 'ru';
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'kk' ? 'kk' : 'ru';
  } catch {
    return 'ru';
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = translate(lang, 'meta.title');
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // storage can be unavailable (private mode) — the choice just won't persist
    }
  }, []);

  const value = useMemo<I18nValue>(
    () => ({ lang, setLang, t: (key, vars) => translate(lang, key, vars) }),
    [lang, setLang],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
