import { admins } from './pages/admins.ts';
import { alarms } from './pages/alarms.ts';
import { apiKeys, oauthConsent } from './pages/api-keys.ts';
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

/**
 * Audit and configuration pages: overview, auth, chats, stickers, memories,
 * admins, alarms. English is the source catalog; `zh-CN/pages.ts` mirrors it
 * key for key.
 */
export const pages = {
  overview,
  auth,
  keychain,
  chats,
  stickers,
  memories,
  mouthpiece,
  groupMemories,
  apiKeys,
  oauthConsent,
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
