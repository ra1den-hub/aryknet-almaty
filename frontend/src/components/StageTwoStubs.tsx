/** Stage 2 placeholders (DESIGN.md §5.8): look inactive, never touch the network, explain on click. */
import { Camera, MessageCircle } from 'lucide-react';
import { useI18n } from '../i18n/i18n';
import { useToast } from './Toasts';

export function SoonBadge() {
  const { t } = useI18n();
  return <span className="badge-soon">{t('stub.soon')}</span>;
}

export function PhotoStub({ compact }: { compact?: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  return (
    <button
      type="button"
      className="btn-stub"
      aria-disabled="true"
      aria-label={`${t('stub.photo')} — ${t('stub.soon')}`}
      onClick={() => toast(t('stub.photo.toast'))}
      data-testid="stub-photo"
    >
      <Camera size={16} strokeWidth={1.75} aria-hidden="true" />
      {!compact && <span>{t('stub.photo')}</span>}
      <SoonBadge />
    </button>
  );
}

export function ChatStub({ variant = 'fab' }: { variant?: 'fab' | 'row' }) {
  const { t } = useI18n();
  const toast = useToast();
  return (
    <button
      type="button"
      className={variant === 'fab' ? 'btn-stub btn-stub--fab' : 'btn-stub btn-stub--row'}
      aria-disabled="true"
      aria-label={`${t('stub.chat')} — ${t('stub.soon')}`}
      onClick={() => toast(t('stub.chat.toast'))}
      data-testid="stub-chat"
    >
      <MessageCircle size={20} strokeWidth={1.75} aria-hidden="true" />
      <span>{t('stub.chat')}</span>
      <SoonBadge />
    </button>
  );
}

export function PhotoStubRow() {
  const { t } = useI18n();
  const toast = useToast();
  return (
    <button
      type="button"
      className="btn-stub btn-stub--row"
      aria-disabled="true"
      aria-label={`${t('stub.photo')} — ${t('stub.soon')}`}
      onClick={() => toast(t('stub.photo.toast'))}
      data-testid="stub-photo-row"
    >
      <Camera size={20} strokeWidth={1.75} aria-hidden="true" />
      <span>{t('stub.photo')}</span>
      <SoonBadge />
    </button>
  );
}
