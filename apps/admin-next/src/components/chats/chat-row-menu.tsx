import { useNavigate } from '@tanstack/react-router';
import { IconButton } from '@tuuject/koi-react/button';
import { TrashIcon } from '@tuuject/koi-react/icons';
import { Menu } from '@tuuject/koi-react/menu';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlarmIcon,
  BookOpenIcon,
  BrainIcon,
  ChatTextIcon,
  ClockIcon,
  GateIcon,
  LibraryIcon,
  MoreIcon,
  PulseIcon,
  PuzzleIcon,
  ScrollIcon,
  SparklesIcon,
} from '@/components/icons';
import { isGroupChat } from '@/components/chats/facts';
import type { ChatEntry } from '@/lib/api/chats.ts';

export interface ChatRowMenuProps {
  readonly row: ChatEntry;
  readonly onSchedule: (chat: ChatEntry) => void;
  readonly onProactive: (chat: ChatEntry) => void;
  readonly onDecisionGate: (chat: ChatEntry) => void;
  readonly onGroupMemory: (chat: ChatEntry) => void;
  readonly onMcp: (chat: ChatEntry) => void;
  readonly onRemove: (chat: ChatEntry) => void;
  readonly removeDisabled: boolean;
}

/**
 * The row's "More actions" menu: per-Chat settings (the group-only editors,
 * then the MCP binding every Chat has), dated quick links into the audit pages,
 * and removal last, apart from everything else and in the error color.
 */
export function ChatRowMenu({
  row,
  onSchedule,
  onProactive,
  onDecisionGate,
  onGroupMemory,
  onMcp,
  onRemove,
  removeDisabled,
}: ChatRowMenuProps): ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // A chat id means nothing without its host: Telegram is the default the audit pages read, so only
  // another host names itself, and Telegram's links stay exactly as they were.
  const hostSearch = row.host_kind === 'telegram' ? {} : { host: row.host_kind };
  const hostParam = row.host_kind === 'telegram' ? '' : `&host=${row.host_kind}`;
  const quickLink = (
    value: string,
    label: string,
    icon: React.ReactNode,
    to: string,
    chatId: string,
    activate: () => void,
  ) => ({
    value,
    label,
    icon,
    href: `${to}?chat=${encodeURIComponent(chatId)}${hostParam}`,
    onSelect: (_itemValue: string, _item: unknown, details: { readonly event: Event }) => {
      const event = details.event as MouseEvent;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      activate();
    },
  });
  return (
    <Menu
      placement="bottom-end"
      // Koi's separator bleeds past the scrollable body with negative inline margins, which turns
      // `overflow-y: auto` into `overflow-x: auto` and shows a horizontal scrollbar. Inset it instead.
      classNames={{ separator: css({ marginInline: '0' }) }}
      trigger={
        <IconButton variant="ghost" color="secondary" label={t('pages.chats.moreActions')} icon={<MoreIcon />} />
      }
      items={[
        {
          label: t('pages.chats.settingsGroup'),
          items: [
            ...(isGroupChat(row)
              ? [
                  {
                    value: 'active-hours',
                    label: t('pages.chats.editActiveHours'),
                    icon: <ClockIcon />,
                    onSelect: () => onSchedule(row),
                  },
                  // Proactive replies and the entry gate are Telegram's: the server answers `invalid_host` for a
                  // Discord channel, so the panel does not offer them.
                  ...(row.host_kind === 'telegram'
                    ? [
                        {
                          value: 'proactive',
                          label: t('pages.chats.editProactiveReply'),
                          icon: <SparklesIcon />,
                          onSelect: () => onProactive(row),
                        },
                        {
                          value: 'decision-gate',
                          label: t('pages.chats.editDecisionGate'),
                          icon: <GateIcon />,
                          onSelect: () => onDecisionGate(row),
                        },
                      ]
                    : []),
                  {
                    value: 'group-memory',
                    label: t('pages.chats.editGroupMemory'),
                    icon: <LibraryIcon />,
                    onSelect: () => onGroupMemory(row),
                  },
                ]
              : []),
            {
              value: 'mcp',
              label: t('pages.chats.editMcp'),
              icon: <PuzzleIcon />,
              onSelect: () => onMcp(row),
            },
          ],
        },
        {
          label: t('pages.chats.quickLinks'),
          items: [
            // A group prompt is kept per Telegram chat id; there is no per-chat prompt page for another host.
            ...(row.host_kind === 'telegram'
              ? [
                  quickLink(
                    'prompts',
                    t('layout.nav.prompts'),
                    <ScrollIcon />,
                    '/prompts',
                    row.id,
                    () => void navigate({ to: '/prompts', search: { chat: row.id } }),
                  ),
                ]
              : []),
            quickLink(
              'dictionary',
              t('layout.nav.dictionary'),
              <BookOpenIcon />,
              '/dictionary',
              row.runtime_chat_id,
              () => void navigate({ to: '/dictionary', search: { chat: row.runtime_chat_id, ...hostSearch } }),
            ),
            quickLink(
              'memories',
              t('layout.nav.memories'),
              <BrainIcon />,
              '/memories',
              row.runtime_chat_id,
              () => void navigate({ to: '/memories', search: { chat: row.runtime_chat_id, ...hostSearch } }),
            ),
            quickLink(
              'group-memories',
              t('layout.nav.groupMemories'),
              <LibraryIcon />,
              '/group-memories',
              row.runtime_chat_id,
              () => void navigate({ to: '/group-memories', search: { chat: row.runtime_chat_id, ...hostSearch } }),
            ),
            quickLink(
              'messages',
              t('layout.nav.messages'),
              <ChatTextIcon />,
              '/messages',
              row.runtime_chat_id,
              () => void navigate({ to: '/messages', search: { chat: row.runtime_chat_id, ...hostSearch } }),
            ),
            quickLink(
              'invocations',
              t('layout.nav.toolSessions'),
              <PulseIcon />,
              '/invocations',
              row.runtime_chat_id,
              () => void navigate({ to: '/invocations', search: { chat: row.runtime_chat_id, ...hostSearch } }),
            ),
            quickLink(
              'alarms',
              t('layout.nav.alarms'),
              <AlarmIcon />,
              '/alarms',
              row.runtime_chat_id,
              () => void navigate({ to: '/alarms', search: { chat: row.runtime_chat_id, ...hostSearch } }),
            ),
          ],
        },
        'separator' as const,
        {
          value: 'remove',
          label: <span className={css({ color: 'error-text' })}>{t('pages.chats.remove')}</span>,
          textValue: t('pages.chats.remove'),
          icon: <TrashIcon className={css({ color: 'error-text' })} />,
          disabled: removeDisabled,
          onSelect: () => onRemove(row),
        },
      ]}
    />
  );
}
