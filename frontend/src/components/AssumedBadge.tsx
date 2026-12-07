import { useI18n } from '../i18n/i18n';

/**
 * The word of "assumption" (DESIGN.md §10): dashed --warn frame, --warn text. The same badge marks
 * assumed street drains in the legend, the outlet tooltip and the runoff breakdown.
 */
export function AssumedBadge({ describedBy }: { describedBy?: string }) {
  const { t } = useI18n();
  return (
    <span className="badge badge--assumed" title={t('assumed.title')} aria-describedby={describedBy}>
      {t('assumed.badge')}
    </span>
  );
}
