import { ArrowRight } from 'lucide-react';
import { useI18n } from '../i18n/i18n';
import { Link } from '../lib/router';
import { HeroCanvas } from '../components/HeroCanvas';
import { LangSwitch } from '../components/LangSwitch';
import { preloadMap } from '../map/preload';

/** Team «ЛарпГабен» (README): names stay as written, in every language. */
const TEAM = ['Серикулы Айсултан', 'Садвакасова Адина', 'Брянцев Леон'] as const;

export default function HeroPage() {
  const { t } = useI18n();
  return (
    <main className="hero-page">
      <section className="hero" aria-labelledby="hero-title">
        <HeroCanvas label={t('hero.canvas')} />
        <header className="hero__bar">
          <span className="hero__brand">
            <span className="brand-mark" aria-hidden="true" />
            <span className="hero__brand-name">{t('brand.name')}</span>
            <span className="hero__brand-sep" aria-hidden="true">
              ·
            </span>
            <span className="hero__kicker">{t('hero.kicker')}</span>
          </span>
          <LangSwitch />
        </header>
        <div className="hero__content">
          <h1 id="hero-title" className="hero__title">
            {t('hero.title')}
          </h1>
          <p className="hero__problem">{t('hero.problem')}</p>
          <div className="hero__actions">
            {/* hover, focus or touch = intent to open the map: start loading it before the click */}
            <Link
              to="/map"
              className="btn btn-primary btn-lg"
              data-testid="open-map"
              onPointerEnter={preloadMap}
              onFocus={preloadMap}
              onTouchStart={preloadMap}
            >
              {t('hero.cta')}
              <ArrowRight size={20} strokeWidth={1.75} aria-hidden="true" />
            </Link>
            <span className="hero__tagline">{t('hero.tagline')}</span>
          </div>
        </div>
      </section>
      <section className="strip" aria-label={t('hero.problem.title')}>
        <article className="strip__col">
          <h2 className="strip__head">
            <span className="strip__num num">{t('hero.problem.num')}</span>
            {t('hero.problem.title')}
          </h2>
          <p>{t('hero.problem.text')}</p>
        </article>
        <article className="strip__col">
          <h2 className="strip__head">
            <span className="strip__num num">{t('hero.how.num')}</span>
            {t('hero.how.title')}
          </h2>
          <ol className="strip__steps">
            <li>{t('hero.how.step1')}</li>
            <li>{t('hero.how.step2')}</li>
            <li>{t('hero.how.step3')}</li>
          </ol>
        </article>
        <article className="strip__col">
          <h2 className="strip__head">
            <span className="strip__num num">{t('hero.team.num')}</span>
            {t('hero.team.title')}
          </h2>
          <p className="strip__team">{t('hero.team.text')}</p>
          <ul className="strip__members" data-testid="hero-team">
            {TEAM.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
          <p className="strip__note">{t('hero.team.note')}</p>
        </article>
      </section>
    </main>
  );
}
