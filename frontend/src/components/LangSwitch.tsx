import { useI18n, type Lang } from '../i18n/i18n';

export function LangSwitch() {
  const { lang, setLang, t } = useI18n();
  const options: { value: Lang; label: string }[] = [
    { value: 'ru', label: t('lang.ru') },
    { value: 'kk', label: t('lang.kk') },
  ];
  return (
    <div className="lang-switch" role="group" aria-label={t('lang.switch')}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          lang={o.value}
          className={`lang-switch__btn ${lang === o.value ? 'is-active' : ''}`}
          aria-pressed={lang === o.value}
          onClick={() => setLang(o.value)}
          data-testid={`lang-${o.value}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
