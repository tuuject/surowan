/**
 * Discord's own ingestion edge.
 *
 * Gateway events become host-neutral `InboundMessage`s here (channel allowlist,
 * message numbering, cue extraction) and then enter `src/ingress/intake/`, the
 * same path Telegram's edge feeds. Like `telegram-ingestion/`, this directory is
 * an allowlisted boundary for the `'discord'` literal and for reads of the
 * `discord` config section.
 */

import type { HostKind } from '../../platform/im-host/identity.ts';

/** The host kind every message this edge stores is written under. */
export const DISCORD_INGESTION_HOST_KIND = 'discord' satisfies HostKind;
