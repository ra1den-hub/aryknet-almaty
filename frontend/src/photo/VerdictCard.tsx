/** The AI verdict (DESIGN.md colours and marker shapes): main verdict large, details, AI note. */
import type { ReactNode } from 'react';
import { BrushCleaning, CircleCheck, Construction, Droplets, ImageOff } from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n/i18n';
import { fmtNum, withUnit } from '../lib/format';
import type { PhotoAnalysis, Verdict } from './contract';

/** Shape and icon follow the map markers: circle "clean", square "rebuild", zone circle "flooded". */
const VERDICT_ICON: Record<Verdict, typeof BrushCleaning> = {
  clean: BrushCleaning,
  flooded: Droplets,
  repair: Construction,
  ok: CircleCheck,
  not_aryk: ImageOff,
};

export const verdictKey = (v: Verdict): MessageKey => `photo.verdict.${v}` as MessageKey;

interface VerdictCardProps {
  analysis: PhotoAnalysis;
  /** Place-dependent part: apply to the model, signal outside the pilot, or a hint. */
  children: ReactNode;
}

export function VerdictCard({ analysis, children }: VerdictCardProps) {
  const { t } = useI18n();
  const { verdict } = analysis;
  const Icon = VERDICT_ICON[verdict];
  const notAryk = verdict === 'not_aryk';
  return (
    <article className={`verdict is-${verdict}`} data-testid="photo-result" data-verdict={verdict}>
      <header className="verdict__head">
        <span className="verdict__shape" aria-hidden="true">
          <Icon size={20} strokeWidth={2} />
        </span>
        <div>
          <p className="label">{t('photo.verdict.label')}</p>
          <h3 className="verdict__title" tabIndex={-1} data-focus-target data-testid="photo-verdict">
            {t(verdictKey(verdict))}
          </h3>
        </div>
      </header>

      {notAryk ? (
        <p className="verdict__soft">{t('photo.notAryk')}</p>
      ) : (
        <>
          {analysis.verdicts.length > 0 && (
            <p className="verdict__also">
              <span className="verdict__term">{t('photo.verdict.also')}:</span>
              {analysis.verdicts.map((v) => (
                <span key={v} className={`tag is-${v}`}>
                  {t(verdictKey(v))}
                </span>
              ))}
            </p>
          )}
          <dl className="verdict__facts">
            <div>
              <dt>{t('photo.kclog')}</dt>
              <dd className="num" data-testid="photo-kclog">
                {analysis.k_clog === null ? t('photo.kclog.none') : withUnit(fmtNum(analysis.k_clog * 100), t('unit.pct'))}
              </dd>
            </div>
            <div>
              <dt>{t('photo.confidence')}</dt>
              <dd>{t(`photo.confidence.${analysis.confidence}` as MessageKey)}</dd>
            </div>
            {analysis.culvert_narrowed && (
              <div className="verdict__wide">
                <dt>{t('photo.culvert.label')}</dt>
                <dd data-testid="photo-culvert">{t('photo.culvert')}</dd>
              </div>
            )}
            {analysis.classes.length > 0 && (
              <div className="verdict__wide">
                <dt>{t('photo.classes')}</dt>
                <dd data-testid="photo-classes">{analysis.classes.map((c) => t(`photo.class.${c}` as MessageKey)).join(', ')}</dd>
              </div>
            )}
          </dl>
        </>
      )}

      {analysis.explanation && (
        <blockquote className="verdict__explanation" aria-label={t('photo.explanation')}>
          {analysis.explanation}
        </blockquote>
      )}
      <p className="verdict__ai" data-testid="photo-ai-note">
        {t('photo.aiNote')}
      </p>
      {analysis.privacy && analysis.privacy.faces + analysis.privacy.plates > 0 && (
        <p className="verdict__privacy" data-testid="photo-blurred">
          {t('photo.blurred', { faces: analysis.privacy.faces, plates: analysis.privacy.plates })}
        </p>
      )}
      {analysis.model && <p className="verdict__model">{t('photo.model', { model: analysis.model })}</p>}
      {children}
    </article>
  );
}
