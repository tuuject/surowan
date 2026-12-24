/**
 * What the command edge reads of an `INTERACTION_CREATE`, checked before use.
 *
 * An interaction is data from outside the process, like a message: its ids are
 * decimal strings that must fit the store, and a field that is `null` or the
 * wrong type is a stranger's malformed payload, not something to throw about.
 * Reading happens in layers so a bad inner field costs only what depends on it:
 * the envelope (id, application, token) decides whether the interaction can be
 * answered at all; the command, the channel, the member and each option are then
 * checked on their own and a bad one becomes the specific private reply it
 * deserves instead of a generic failure.
 */

import { InteractionType } from 'discord-api-types/v10';
import Type from 'typebox';
import Compile from 'typebox/compile';
import { MAX_SQLITE_ROW_ID } from '../../platform/host-profile.ts';

const Snowflake = Type.String({ pattern: '^[1-9][0-9]{0,19}$' });
/** An interaction token is URL material: only the characters Discord issues are let through. */
const TOKEN_PATTERN = '^[A-Za-z0-9._-]{1,500}$';

const envelopeValidator = Compile(
  Type.Object({ id: Snowflake, application_id: Snowflake, token: Type.String({ pattern: TOKEN_PATTERN }) }),
);
const commandValidator = Compile(Type.Object({ type: Type.Integer(), name: Type.String() }));
const channelValidator = Compile(Type.Object({ id: Snowflake, type: Type.Optional(Type.Integer()) }));
const userValidator = Compile(
  Type.Object({
    id: Snowflake,
    username: Type.String(),
    global_name: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  }),
);
const optionValidator = Compile(Type.Object({ name: Type.String(), type: Type.Integer(), value: Type.Unknown() }));

/** The interaction can be answered: these three fields are what every answer needs. */
export interface InteractionEnvelope {
  readonly id: string;
  readonly applicationId: string;
  readonly token: string;
}

/** A string option the member filled in, by the name the command registered. */
export interface StringOption {
  readonly name: string;
  readonly value: string;
}

/** A member picked for a user option, by the name the command registered. */
export interface UserOption {
  readonly name: string;
  readonly userId: string;
}

/** The channel an interaction came from and what Discord says it is. */
export interface InteractionChannel {
  readonly id: string;
  /** Discord's channel type; undefined when the payload did not say. */
  readonly type: number | undefined;
}

export interface InteractionMember {
  readonly id: string;
  readonly username: string;
  readonly globalName: string | null;
  readonly nick: string | null;
}

/** A slash command, read: every field either validated or absent. */
export interface ParsedCommandInteraction {
  readonly envelope: InteractionEnvelope;
  readonly name: string;
  readonly guildId: string | undefined;
  /** `channel.id` when Discord sent it, else the deprecated top-level `channel_id`. */
  readonly channel: InteractionChannel | undefined;
  /** `null` when the payload names no readable member (a direct message, a malformed user). */
  readonly member: InteractionMember | null;
  /** Every string option that is shaped like one. */
  readonly stringOptions: readonly StringOption[];
  /** Every user option that names an id the store can hold. */
  readonly userOptions: readonly UserOption[];
}

export type ParsedInteraction =
  /** Not something to answer: another interaction type, a command that is not a slash command, or no way to answer it. */
  { readonly kind: 'ignore' } | { readonly kind: 'command'; readonly interaction: ParsedCommandInteraction };

const CHAT_INPUT_COMMAND = 1;
const STRING_OPTION = 3;
const USER_OPTION = 6;

function fitsStore(id: string): boolean {
  return BigInt(id) <= MAX_SQLITE_ROW_ID;
}

/** An id the store can hold, or undefined. */
function storeId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) && fitsStore(value) ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The envelope alone: all the private "this command could not be read" reply needs. */
export function parseEnvelope(raw: unknown): InteractionEnvelope | undefined {
  if (!envelopeValidator.Check(raw) || !fitsStore(raw.id) || !fitsStore(raw.application_id)) {
    return undefined;
  }
  return { id: raw.id, applicationId: raw.application_id, token: raw.token };
}

export function parseInteraction(raw: unknown): ParsedInteraction {
  const envelope = parseEnvelope(raw);
  const body = record(raw);
  if (envelope === undefined || body === undefined || body.type !== InteractionType.ApplicationCommand) {
    return { kind: 'ignore' };
  }
  const data = record(body.data);
  const rawOptions = data?.options;
  if (!commandValidator.Check(data) || data.type !== CHAT_INPUT_COMMAND) {
    return { kind: 'ignore' };
  }
  const nested = record(body.channel);
  const channel: InteractionChannel | undefined = channelValidator.Check(nested)
    ? fitsStore(nested.id)
      ? { id: nested.id, type: nested.type }
      : undefined
    : storeId(body.channel_id) === undefined
      ? undefined
      : { id: body.channel_id as string, type: undefined };
  const memberRecord = record(body.member);
  const user = memberRecord === undefined ? undefined : record(memberRecord.user);
  const member: InteractionMember | null =
    userValidator.Check(user) && fitsStore(user.id)
      ? {
          id: user.id,
          username: user.username,
          globalName: user.global_name ?? null,
          nick: typeof memberRecord?.nick === 'string' ? memberRecord.nick : null,
        }
      : null;
  const stringOptions: StringOption[] = [];
  const userOptions: UserOption[] = [];
  const options = Array.isArray(rawOptions) ? (rawOptions as unknown[]) : [];
  for (const option of options) {
    if (!optionValidator.Check(option)) {
      continue;
    }
    if (option.type === STRING_OPTION && typeof option.value === 'string') {
      stringOptions.push({ name: option.name, value: option.value });
    }
    const userId = option.type === USER_OPTION ? storeId(option.value) : undefined;
    if (userId !== undefined) {
      userOptions.push({ name: option.name, userId });
    }
  }
  return {
    kind: 'command',
    interaction: {
      envelope,
      name: data.name,
      guildId: storeId(body.guild_id),
      channel,
      member,
      stringOptions,
      userOptions,
    },
  };
}
