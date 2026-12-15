import type { Catalog } from '../catalog.ts';
import type { pages as pagesEn } from '../en/pages.ts';
import { admins } from './pages/admins.ts';
import { alarms } from './pages/alarms.ts';
import { apiKeys } from './pages/api-keys.ts';
import { auth } from './pages/auth.ts';
import { chats } from './pages/chats.ts';
import { costs } from './pages/costs.ts';
import { discord } from './pages/discord.ts';
import { groupMemories } from './pages/group-memories.ts';
import { keychain } from './pages/keychain.ts';
import { memories } from './pages/memories.ts';
import { mouthpiece } from './pages/mouthpiece.ts';
import { overview } from './pages/overview.ts';
import { passkeys } from './pages/passkeys.ts';
import { preferences } from './pages/preferences.ts';
import { prompts } from './pages/prompts.ts';
import { recurringAlarms } from './pages/recurring-alarms.ts';
import { stickers } from './pages/stickers.ts';
import { telegram } from './pages/telegram.ts';
import { warnings } from './pages/warnings.ts';

/** Mirrors `en/pages.ts` key for key; the annotation fails the build on drift. */
export const pages: Catalog<typeof pagesEn> = {
  overview,
  auth,
  keychain,
  chats,
  stickers,
  memories,
  mouthpiece,
  groupMemories,
  apiKeys,
  admins,
  alarms,
  recurringAlarms,
  prompts,
  passkeys,
  preferences,
  discord,
  telegram,
  warnings,
  costs,
};
