import type { ComponentType } from 'react';
import {
  ActivityIcon,
  DatabaseIcon,
  DiscordIcon,
  MediaIcon,
  MonitorIcon,
  SettingsIcon,
  SlidersIcon,
  TelegramIcon,
} from '@/components/icons';
import type { layout as layoutEn } from '@/locales/en/layout.ts';

/** Every destination in the panel navigation. Kept literal so TanStack Router's typed navigation stays checked. */
export type NavTo =
  | '/'
  | '/warnings'
  | '/costs'
  | '/invocations'
  | '/reviews'
  | '/contexts'
  | '/messages'
  | '/playground'
  | '/mouthpiece'
  | '/memories'
  | '/group-memories'
  | '/dictionary'
  | '/alarms'
  | '/recurring-alarms'
  | '/stickers'
  | '/image-generate'
  | '/image-generations'
  | '/image-assets'
  | '/image-settings'
  | '/models'
  | '/providers'
  | '/prompts'
  | '/harness'
  | '/decision-gate'
  | '/mcp-servers'
  | '/search-settings'
  | '/telegram'
  | '/discord'
  | '/chats'
  | '/admins'
  | '/api-keys'
  | '/keychain'
  | '/developer'
  | '/settings'
  | '/preferences';

export type NavGroupKey = keyof typeof layoutEn.navGroups;
export type NavItemKey = keyof typeof layoutEn.nav;

/** A page. Children drop the icon and indent under their group instead (Koi NavMenu spec). */
export interface NavItemDefinition {
  readonly titleKey: NavItemKey;
  readonly to: NavTo;
  /**
   * A page that serves more than one navigation row tells them apart by search: the Chats page shows
   * one platform at a time, and each platform's row is the one marked while its tab is open.
   */
  readonly search?: Readonly<Record<string, string>>;
}

export interface NavGroupDefinition {
  readonly labelKey: NavGroupKey;
  /** A 16px Font Awesome Solid icon in `currentColor`. */
  readonly icon: ComponentType<{ size?: number }>;
  readonly items: readonly NavItemDefinition[];
}

/**
 * The single navigation source, in the same groups, order and routes as the
 * pre-Koi sidebar. It drives the desktop sidebar, the horizontal bar and the
 * mobile drawer; each root route's page title still comes from the i18n
 * catalog, so switching language re-labels every surface.
 */
export const NAV_GROUPS: readonly NavGroupDefinition[] = [
  {
    labelKey: 'monitor',
    icon: MonitorIcon,
    items: [
      { titleKey: 'overview', to: '/' },
      { titleKey: 'warnings', to: '/warnings' },
      { titleKey: 'costs', to: '/costs' },
    ],
  },
  {
    labelKey: 'activity',
    icon: ActivityIcon,
    items: [
      { titleKey: 'toolSessions', to: '/invocations' },
      { titleKey: 'reviews', to: '/reviews' },
      { titleKey: 'contexts', to: '/contexts' },
      { titleKey: 'messages', to: '/messages' },
      { titleKey: 'playground', to: '/playground' },
      { titleKey: 'mouthpiece', to: '/mouthpiece' },
    ],
  },
  {
    labelKey: 'agentData',
    icon: DatabaseIcon,
    items: [
      { titleKey: 'memories', to: '/memories' },
      { titleKey: 'groupMemories', to: '/group-memories' },
      { titleKey: 'dictionary', to: '/dictionary' },
      { titleKey: 'alarms', to: '/alarms' },
      { titleKey: 'recurringAlarms', to: '/recurring-alarms' },
    ],
  },
  {
    labelKey: 'media',
    icon: MediaIcon,
    items: [
      { titleKey: 'imageGenerate', to: '/image-generate' },
      { titleKey: 'imageGenerations', to: '/image-generations' },
      { titleKey: 'imageAssets', to: '/image-assets' },
      { titleKey: 'imageSettings', to: '/image-settings' },
    ],
  },
  {
    labelKey: 'agentSetup',
    icon: SlidersIcon,
    items: [
      { titleKey: 'models', to: '/models' },
      { titleKey: 'providers', to: '/providers' },
      { titleKey: 'prompts', to: '/prompts' },
      { titleKey: 'harness', to: '/harness' },
      { titleKey: 'decisionGate', to: '/decision-gate' },
      { titleKey: 'mcpServers', to: '/mcp-servers' },
      { titleKey: 'searchSettings', to: '/search-settings' },
    ],
  },
  {
    labelKey: 'telegram',
    icon: TelegramIcon,
    items: [
      { titleKey: 'telegram', to: '/telegram' },
      { titleKey: 'chats', to: '/chats' },
      { titleKey: 'botAdmins', to: '/admins' },
      { titleKey: 'botStickerSets', to: '/stickers' },
    ],
  },
  {
    labelKey: 'discord',
    icon: DiscordIcon,
    items: [
      { titleKey: 'discord', to: '/discord' },
      { titleKey: 'discordChannels', to: '/chats', search: { host: 'discord' } },
      { titleKey: 'botAdmins', to: '/admins', search: { host: 'discord' } },
    ],
  },
  {
    labelKey: 'system',
    icon: SettingsIcon,
    items: [
      { titleKey: 'apiKeys', to: '/api-keys' },
      { titleKey: 'keychain', to: '/keychain' },
      { titleKey: 'developer', to: '/developer' },
      { titleKey: 'settings', to: '/settings' },
      { titleKey: 'preferences', to: '/preferences' },
    ],
  },
];

/** The value a nav row has in the menu: its path, and its search when the row is told apart by one. */
export function navValueOf(item: NavItemDefinition): string {
  return item.search === undefined ? item.to : `${item.to}?${new URLSearchParams(item.search).toString()}`;
}

/**
 * The nav row to mark for a location, including entity detail pages under a list route. A row told
 * apart by search wins over the plain row of the same page while its search is in the location.
 */
export function activeNavValue(pathname: string, search: Readonly<Record<string, unknown>> = {}): string {
  if (pathname === '/') {
    return '/';
  }
  let active = pathname;
  let length = 0;
  let specific = false;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.to === '/') {
        continue;
      }
      if (!(pathname === item.to || pathname.startsWith(`${item.to}/`))) {
        continue;
      }
      if (item.search !== undefined && !Object.entries(item.search).every(([key, value]) => search[key] === value)) {
        continue;
      }
      const searched = item.search !== undefined;
      if (item.to.length > length || (item.to.length === length && searched && !specific)) {
        active = navValueOf(item);
        length = item.to.length;
        specific = searched;
      }
    }
  }
  return active;
}
