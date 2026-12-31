import type { TFunction } from 'i18next';
import type { ChatSettingsView } from '../../lib/api/chats.ts';
import { CHAT_LANGUAGE_LABELS } from '../../lib/chat-language.ts';
import type { ChatFact } from './facts.ts';

/** The language the bot answers commands in. */
export function languageFact(settings: ChatSettingsView, t: TFunction): ChatFact {
  return {
    key: 'language',
    label: t('pages.chats.chatLanguageLabel'),
    lines: [
      settings.language === null ? t('pages.chats.chatLanguageDefault') : CHAT_LANGUAGE_LABELS[settings.language],
    ],
    source: settings.language === null ? 'default' : 'chat',
    compact: null,
  };
}

/** Who may run `/pause`; only a group has members to open it to. */
export function pauseAccessFact(settings: ChatSettingsView, t: TFunction): ChatFact {
  return {
    key: 'pauseAccess',
    label: t('pages.chats.pauseAccessLabel'),
    lines: [t(settings.pause_by_members ? 'pages.chats.pauseAccessMembers' : 'pages.chats.pauseAccessAdmins')],
    source: settings.pause_by_members ? 'chat' : 'default',
    compact: null,
  };
}
