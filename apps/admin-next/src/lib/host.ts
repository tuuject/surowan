/**
 * The hosts a chat can live on. The list mirrors the backend's `HOST_KINDS`; an
 * unknown value from a newer server is kept as the string it is and shown under
 * its own name instead of being taken for a Telegram chat.
 */
export const HOST_KINDS = ['telegram', 'discord', 'playground'] as const;

export type HostKind = (typeof HOST_KINDS)[number];

/** Hosts whose chats are listed in the config file and carry a platform chat id of their own. */
export const CHAT_HOSTS = ['telegram', 'discord'] as const;

export type ChatHost = (typeof CHAT_HOSTS)[number];

/** Product names, not translated: they are what the platform calls itself. */
const HOST_NAMES: Record<HostKind, string> = {
  telegram: 'Telegram',
  discord: 'Discord',
  playground: 'Playground',
};

export function isHostKind(value: string): value is HostKind {
  return (HOST_KINDS as readonly string[]).includes(value);
}

export function isChatHost(value: string): value is ChatHost {
  return (CHAT_HOSTS as readonly string[]).includes(value);
}

export function hostName(hostKind: string): string {
  return isHostKind(hostKind) ? HOST_NAMES[hostKind] : hostKind;
}

/** `[Telegram]`, `[Discord]`, `[Playground]`: the tag in front of every chat name. */
export function hostPrefix(hostKind: string): string {
  return `[${hostName(hostKind)}]`;
}

/** What every row that names a chat carries; each host fills the id column it owns. */
export interface HostChatRef {
  readonly host_kind: string;
  /** The Telegram chat id; `null` on every other host. */
  readonly telegram_chat_id?: string | null;
  /** The id the chat's own host knows it by, as a decimal string. */
  readonly host_chat_id?: string | null;
  /** The room id of a Playground room. */
  readonly room_id?: string | null;
}

/** The chat's id as its host spells it: a Snowflake stays a string, nothing is parsed as a number. */
export function hostChatId(chat: HostChatRef): string | null {
  return chat.host_chat_id ?? chat.telegram_chat_id ?? chat.room_id ?? null;
}

/** A chat and the host it is on make one key: a Telegram id and a Discord id may print the same digits. */
export function hostChatKey(chat: HostChatRef): string {
  return `${chat.host_kind}:${hostChatId(chat) ?? ''}`;
}

/** The plain-text label for places that cannot hold markup: `[Discord] title`, or the id when there is none. */
export function chatLabelText(chat: HostChatRef & { readonly title: string | null }): string {
  const name = chat.title ?? hostChatId(chat) ?? '';
  return name.length === 0 ? hostPrefix(chat.host_kind) : `${hostPrefix(chat.host_kind)} ${name}`;
}

/** Which label names a sender's id: Telegram tells a user from a chat sending as itself, Discord has users only. */
export function senderIdLabelKey(
  hostKind: string,
  senderType: string | null,
): 'common.telegramChatId' | 'common.telegramUserId' | 'common.discordUserId' {
  if (hostKind === 'discord') {
    return 'common.discordUserId';
  }
  return senderType === 'sender_chat' ? 'common.telegramChatId' : 'common.telegramUserId';
}

/** A sender's id on the host it spoke on: the frozen Telegram field, else the host-neutral one. */
export function senderHostId(sender: {
  readonly telegram_id: string | null;
  readonly host_sender_id?: string | null;
}): string | null {
  return sender.telegram_id ?? sender.host_sender_id ?? null;
}

/**
 * The ids a list filter accepts for one host, as an HTML `pattern` (implicitly
 * anchored) and as the check the URL gets before it reaches a request. Telegram
 * ids are signed integers (a supergroup is negative); a Discord Snowflake is 17
 * to 19 digits inside the signed 64-bit range and only ever a string.
 */
export const CHAT_ID_PATTERNS: Record<ChatHost, string> = {
  telegram: '\\s*-?\\d{1,19}\\s*',
  discord: '\\s*[1-9][0-9]{16,18}\\s*',
};

export function chatIdValid(host: ChatHost, value: string): boolean {
  return host === 'discord' ? snowflakeValid(value) : /^-?\d{1,19}$/.test(value);
}

/** A Discord id of any kind (channel, user): 17 to 19 digits inside the signed 64-bit range, kept as a string. */
export function snowflakeValid(value: string): boolean {
  return /^[1-9][0-9]{16,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

/**
 * The host a list reads its `?host=` under for chat ids: empty is Telegram (every
 * link made before a second host existed names none), `discord` is Discord, and
 * any other value (a Playground room has no chat id) has no chat ids at all.
 */
export function chatIdHostOf(host: string): ChatHost | null {
  if (host === '' || host === 'telegram') {
    return 'telegram';
  }
  return host === 'discord' ? 'discord' : null;
}

/** A chat named by its host and the id that host knows it by; the id is a string, never a number. */
export interface ChatRef {
  readonly host: ChatHost;
  readonly chat: string;
}

/**
 * A chat named by its host and that host's id: the same digits can be a Telegram
 * chat and a Discord channel, so a form that picks one carries both in one string
 * (a host's name cannot occur inside an id). `null` is no chat.
 */
export function chatRefValue(chat: ChatRef | null): string {
  return chat === null ? '' : `${chat.host}:${chat.chat}`;
}

export function parseChatRefValue(value: string): ChatRef | null {
  const separator = value.indexOf(':');
  if (separator < 0) {
    return null;
  }
  const host = value.slice(0, separator);
  const chat = value.slice(separator + 1);
  return isChatHost(host) && chat.length > 0 ? { host, chat } : null;
}
