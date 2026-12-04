/**
 * The Discord host's adapter boundary.
 *
 * Everything that names Discord on the wire side lives under this directory:
 * the gateway and REST transport, the connection lifecycle and the `ImHost`
 * built on them. Core code reaches Discord only through the host profile and
 * the `ImHost` contract, and the two boundary tests
 * (`test/im/host-literals.test.ts`, `test/config/host-projection-boundary.test.ts`)
 * list this directory as one of the few places a `'discord'` literal or a read
 * of the `discord` config section is allowed.
 */

import type { HostKind } from '../../../platform/im-host/identity.ts';

/** The host kind every conversation, send and connection state of this adapter is stored under. */
export const DISCORD_HOST_KIND = 'discord' satisfies HostKind;
