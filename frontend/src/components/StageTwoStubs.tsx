/** Stage 2 placeholder (DESIGN.md §5.8): looks inactive, never touches the network, explains on click. */
import { MessageCircle } from 'lucide-react';
import { useI18n } from '../i18n/i18n';
import { useToast } from './Toasts';

export function SoonBadge() {
  const { t } = useI18n();
  return <span className="badge-soon">{t('stub.soon')}</span>;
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
