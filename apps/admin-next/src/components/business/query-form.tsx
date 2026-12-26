import { useQuery } from '@tanstack/react-query';
import { Button, IconButton } from '@tuuject/koi-react/button';
import { Card } from '@tuuject/koi-react/card';
import { Field } from '@tuuject/koi-react/field';
import { SearchIcon } from '@tuuject/koi-react/icons';
import { Input } from '@tuuject/koi-react/input';
import { Select } from '@tuuject/koi-react/select';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Tooltip } from '@tuuject/koi-react/tooltip';
import type { ReactElement, ReactNode } from 'react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListFilterCard } from '@/components/business/list-page';
import { ResetIcon } from '@/components/icons';
import { useMediaQuery } from '@/hooks/use-media-query';
import type { MemoryChatOption } from '@/lib/api/memories';
import {
  CHAT_HOSTS,
  CHAT_ID_PATTERNS,
  chatIdHostOf,
  chatLabelText,
  chatRefValue,
  hostName,
  parseChatRefValue,
} from '@/lib/host';
import { memoryChatsQuery } from '@/lib/queries';
import { useDiscordInUse } from '@/lib/use-hosts';

export type QueryFormValues = Record<string, string>;

export interface QueryFormRender<T extends QueryFormValues> {
  readonly draft: T;
  readonly change: (patch: Partial<T>) => void;
}

interface ListSearchFormProps<T extends QueryFormValues> {
  /** Normalized conditions currently applied by the URL and the list query. */
  readonly value: T;
  readonly emptyValue: T;
  readonly onSearch: (value: T) => void;
  readonly activeCount?: number;
  readonly children: (state: QueryFormRender<T>) => ReactNode;
  readonly renderSubmitAndResetButton?: ({ onReset }: { onReset: () => void }) => ReactNode;
  /** Settles what only the loaded data can decide (which platform a typed chat id is on) when the draft is submitted. */
  readonly resolve?: (draft: T) => T;
  /**
   * For a dialog, where height is short: no title, never collapsed, and from `md` up the buttons are
   * icons beside the first row of fields.
   */
  readonly compact?: boolean;
}

function normalizeValues<T extends QueryFormValues>(value: T): T {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, item.trim()])) as T;
}

function valueKey(value: QueryFormValues): string {
  return JSON.stringify(normalizeValues(value));
}

/**
 * Order-management query form: edits stay in a draft until Search or Enter.
 * URL changes made by this form do not overwrite a newer draft; Back/Forward,
 * deep links and sidebar navigation do replace the draft with the applied URL.
 */
export function ListSearchForm<T extends QueryFormValues>({
  value,
  emptyValue,
  onSearch,
  activeCount,
  children,
  renderSubmitAndResetButton,
  resolve,
  compact = false,
}: ListSearchFormProps<T>): ReactElement {
  const { t } = useTranslation();
  const iconButtons = useMediaQuery('(min-width: 768px)') && compact;
  const normalizedValue = normalizeValues(value);
  const [draft, setDraft] = useState<T>(normalizedValue);
  const pushedKey = useRef(valueKey(normalizedValue));
  const [seenKey, setSeenKey] = useState(valueKey(normalizedValue));
  const appliedKey = valueKey(normalizedValue);

  if (appliedKey !== seenKey) {
    setSeenKey(appliedKey);
    if (appliedKey !== pushedKey.current) {
      // Acknowledge an external location too: revisiting an older own push via
      // Forward is still an external change and must restore that URL's draft.
      pushedKey.current = appliedKey;
      setDraft(normalizedValue);
    }
  }

  const apply = (next: T): void => {
    const normalized = normalizeValues(next);
    setDraft(normalized);
    pushedKey.current = valueKey(normalized);
    onSearch(normalized);
  };

  const count = activeCount ?? Object.values(normalizedValue).filter((item) => item.length > 0).length;

  const onReset = () => apply(emptyValue);

  const form = (
    <form
      className={css(
        {
          display: 'flex',
          flexWrap: 'wrap',
          // No row gap: when the buttons wrap under the fields, their label offset is the space between.
          columnGap: '6',
        },
        compact
          ? { md: { flexWrap: 'nowrap', columnGap: '4' } }
          : {
              paddingBlockStart: { base: '3', md: '0' },
              paddingInline: { base: '5', md: '0' },
              paddingBlockEnd: { base: '5', md: '0' },
            },
      )}
      onSubmit={(event) => {
        event.preventDefault();
        apply(resolve === undefined ? draft : resolve(draft));
      }}
    >
      <div
        className={css({
          containerType: 'inline-size',
          flex: '1 1 480px',
          minWidth: '0',
        })}
      >
        <div
          className={css({
            display: 'grid',
            gap: '4',
            gridTemplateColumns: '1fr',
            '@container (min-width: 480px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
            '@container (min-width: 720px)': { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
            '@container (min-width: 1200px)': { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' },
          })}
        >
          {children({
            draft,
            change: (patch) => setDraft((previous) => ({ ...previous, ...patch })),
          })}
        </div>
      </div>
      <div
        className={css({
          display: 'flex',
          flex: 'none',
          gap: '2',
          marginInlineStart: 'auto',
          paddingTop: '26px',
        })}
      >
        {renderSubmitAndResetButton ? (
          renderSubmitAndResetButton({ onReset })
        ) : iconButtons ? (
          <>
            <Tooltip content={t('layout.koi.search')}>
              <IconButton
                type="submit"
                variant="solid"
                color="primary"
                label={t('layout.koi.search')}
                icon={<SearchIcon />}
              />
            </Tooltip>
            <Tooltip content={t('layout.business.reset')}>
              <IconButton
                variant="outline"
                color="secondary"
                label={t('layout.business.reset')}
                icon={<ResetIcon />}
                onClick={onReset}
              />
            </Tooltip>
          </>
        ) : (
          <>
            <Button type="submit" iconStart={<SearchIcon />}>
              {t('layout.koi.search')}
            </Button>
            <Button type="button" variant="ghost" color="secondary" iconStart={<ResetIcon />} onClick={onReset}>
              {t('layout.business.reset')}
            </Button>
          </>
        )}
      </div>
    </form>
  );

  return compact ? (
    <Card data-list-filter="true">{form}</Card>
  ) : (
    <ListFilterCard activeCount={count}>{form}</ListFilterCard>
  );
}

interface QueryTextFieldProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly type?: 'text' | 'date' | 'number';
  readonly inputMode?: 'numeric' | 'text';
}

export function QueryTextField({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
  inputMode,
}: QueryTextFieldProps): ReactElement {
  return (
    <Field label={label} className={css({ minWidth: '0' })}>
      <Input
        type={type}
        aria-label={label}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(inputMode === undefined ? {} : { inputMode })}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        dir="auto"
      />
    </Field>
  );
}

export interface QuerySelectOption {
  readonly value: string;
  readonly label: string;
}

export function QuerySelectField({
  label,
  value,
  onChange,
  options,
  children,
  showAll = true,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options?: readonly QuerySelectOption[];
  readonly children?: ReactNode;
  readonly showAll?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Field label={label} className={css({ minWidth: '0' })}>
      <Select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        {showAll ? <option value="">{t('layout.business.all')}</option> : null}
        {options?.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        {children}
      </Select>
    </Field>
  );
}

/**
 * The platform choice. It appears once the deployment has a Discord section,
 * and whenever the list is already filtered by a platform (a link can name one
 * the section no longer has), so a filter never narrows rows from a control the
 * reader cannot see. `showAll` is for a list that spans platforms, where an
 * empty value means every one of them; otherwise Telegram is the empty value.
 * `hosts` widens the choice to platforms without chat ids (Playground) for the
 * lists that cover them.
 */
export function HostSelectField({
  value,
  onChange,
  showAll = false,
  hosts = CHAT_HOSTS,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly showAll?: boolean;
  readonly hosts?: readonly string[];
}): ReactElement | null {
  const { t } = useTranslation();
  const discordInUse = useDiscordInUse();
  if (!discordInUse && value === '') {
    return null;
  }
  const options = hosts.map((host) => ({
    value: host === 'telegram' && !showAll ? '' : host,
    label: hostName(host),
  }));
  // A value the list does not offer (a stale link) is shown as itself, never as "All".
  const known = options.some((option) => option.value === value);
  return (
    <QuerySelectField
      label={t('layout.business.host')}
      value={value}
      showAll={showAll}
      onChange={onChange}
      options={known || value === '' ? options : [...options, { value, label: hostName(value) }]}
    />
  );
}

/** The chats of both platforms the cross-platform filters know, for the checks below. */
function useKnownChats(enabled: { readonly telegram: boolean; readonly discord: boolean }) {
  const telegram = useQuery({ ...memoryChatsQuery('telegram'), enabled: enabled.telegram });
  const discord = useQuery({ ...memoryChatsQuery('discord'), enabled: enabled.discord });
  return { telegram: telegram.data?.items ?? [], discord: discord.data?.items ?? [] };
}

const hasChatId = (chats: readonly MemoryChatOption[], id: string): boolean =>
  chats.some((chat) => chat.host_chat_id === id);

/**
 * Decides, when a form is submitted, which platform an id typed under "All
 * platforms" is on: an id that only a Discord channel has is read as Discord,
 * anything else keeps the default (Telegram), and an id both platforms have is
 * stopped earlier by the field itself. Nothing is decided while typing, so a
 * half-typed id never changes the platform.
 */
export function useResolveChatHost(): <T extends { host: string; chat: string }>(draft: T) => T {
  const discordInUse = useDiscordInUse();
  const known = useKnownChats({ telegram: discordInUse, discord: discordInUse });
  return (draft) => {
    const id = draft.chat.trim();
    if (!discordInUse || draft.host !== '' || id === '') {
      return draft;
    }
    return hasChatId(known.discord, id) && !hasChatId(known.telegram, id) ? { ...draft, host: 'discord' } : draft;
  };
}

/**
 * A draft-only native combobox; selecting a suggestion never applies the query.
 * It lists the chats of `host` (Telegram when empty): a chat id belongs to one
 * platform, and the lists read `chat` under the `host` they are given.
 *
 * A list that spans platforms passes `onHostChange`. With no platform chosen it
 * offers every platform's chats, each suggestion carrying its platform
 * (`discord:123`), and choosing one sets both the chat and the platform. An id
 * typed by hand is checked, not guessed: one that both platforms have needs the
 * platform chosen first. A platform without chat ids (Playground) has nothing
 * to filter by, so the field is off for it.
 */
export function ChatFilter({
  value,
  onChange,
  host = '',
  onHostChange,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly host?: string;
  readonly onHostChange?: (host: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const listId = useId();
  const discordInUse = useDiscordInUse();
  const scope = chatIdHostOf(host);
  const crossHost = onHostChange !== undefined && host === '' && discordInUse;
  const known = useKnownChats({
    telegram: scope === 'telegram' || crossHost,
    discord: scope === 'discord' || crossHost,
  });
  const chats = [
    ...(scope === 'telegram' || crossHost ? known.telegram : []),
    ...(scope === 'discord' || crossHost ? known.discord : []),
  ];
  const label = t('layout.business.chat');
  const change = (next: string): void => {
    const ref = crossHost ? parseChatRefValue(next.trim()) : null;
    if (ref !== null && /^-?\d+$/.test(ref.chat)) {
      onChange(ref.chat);
      onHostChange?.(ref.host);
      return;
    }
    onChange(next);
  };
  const typed = value.trim();
  // Both platforms have a chat with this id, and the list would read it as Telegram's.
  const ambiguous = crossHost && typed !== '' && hasChatId(known.telegram, typed) && hasChatId(known.discord, typed);
  const noIds = scope === null;

  return (
    <Field label={label} className={css({ minWidth: '0' })}>
      <Input
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-controls={listId}
        list={listId}
        placeholder={t('layout.business.chatNameOrId')}
        // The lists filter by chat id only, and an id has the shape of its own
        // platform. Anything else would stay in the URL and the form as a
        // condition the request silently drops, so the browser refuses to
        // submit it instead.
        pattern={
          crossHost ? `${CHAT_ID_PATTERNS.telegram}|${CHAT_ID_PATTERNS.discord}` : CHAT_ID_PATTERNS[scope ?? 'telegram']
        }
        title={
          noIds
            ? t('layout.business.chatNoPlatformIds')
            : ambiguous
              ? t('layout.business.chatChoosePlatform')
              : t(scope === 'discord' ? 'layout.business.chatIdDiscord' : 'layout.business.chatIdRequired')
        }
        ref={(input) => input?.setCustomValidity(ambiguous ? t('layout.business.chatChoosePlatform') : '')}
        disabled={noIds}
        value={noIds ? '' : value}
        onChange={(event) => change(event.target.value)}
        dir="auto"
      />
      <datalist id={listId}>
        {chats.flatMap((chat) =>
          chat.host_chat_id === null
            ? []
            : [
                <option
                  key={`${chat.host_kind}:${chat.host_chat_id}`}
                  value={
                    crossHost ? chatRefValue({ host: chat.host_kind, chat: chat.host_chat_id }) : chat.host_chat_id
                  }
                  label={[chatLabelText(chat), chat.type, chat.username === null ? null : `@${chat.username}`]
                    .filter((part) => part !== null)
                    .join(t('common.separator'))}
                />,
              ],
        )}
      </datalist>
    </Field>
  );
}
