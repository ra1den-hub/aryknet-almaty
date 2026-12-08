/** «Спросить ArykNet» entry: the floating button (desktop) or a row in the advice tab (phones). */
import { MessageCircle } from 'lucide-react';
import { useI18n } from '../i18n/i18n';

export interface ChatButtonProps {
  variant?: 'fab' | 'row';
  expanded: boolean;
  controls: string;
  onClick: () => void;
}

export function ChatButton({ variant = 'fab', expanded, controls, onClick }: ChatButtonProps) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={variant === 'fab' ? 'btn-chat btn-chat--fab' : 'btn-chat btn-chat--row'}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onClick}
      data-testid="chat-button"
    >
      <MessageCircle size={20} strokeWidth={1.75} aria-hidden="true" />
      <span>{t('chat.title')}</span>
      <span className="badge-ai">{t('chat.badge')}</span>
    </button>
  );
}
