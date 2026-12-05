import { useNavigate, useRouterState } from '@tanstack/react-router';
import type { ChangeDetails } from '@tuuject/koi-react';
import { Breadcrumb, type BreadcrumbItem } from '@tuuject/koi-react/breadcrumb';
import { useTranslation } from 'react-i18next';
import type { layout as layoutEn } from '@/locales/en/layout.ts';
import { NAV_GROUPS } from '@/nav';

type NavKey = keyof typeof layoutEn.nav;

/**
 * First-level path segments share their label with the sidebar entry for the
 * same destination (one name per place, per language). Deeper segments fall
 * back to slug title-casing unless the route has an explicit label. A row told
 * apart by its search (Discord's channel list on `/chats`) does not name the
 * plain path, or the Telegram page would take the Discord row's name.
 */
const SEGMENT_TO_NAV: Partial<Record<string, NavKey>> = Object.fromEntries(
  NAV_GROUPS.flatMap((group) =>
    group.items.flatMap((item) =>
      item.to === '/' || item.search !== undefined ? [] : [[item.to.slice(1), item.titleKey]],
    ),
  ),
) as Partial<Record<string, NavKey>>;

const DETAIL_CRUMB_KEYS: Partial<Record<string, keyof typeof layoutEn.breadcrumbs>> = {
  '/image-generations_/$generationId': 'imageGenerationDetails',
};

function useCrumbs(): Array<{ title: string; href?: string }> {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const detailKey = useRouterState({ select: (state) => DETAIL_CRUMB_KEYS[state.matches.at(-1)?.routeId ?? ''] });
  const host = useRouterState({
    select: (state) => String((state.location.search as Record<string, unknown>).host ?? ''),
  });
  const { t } = useTranslation();
  const segments = pathname.split('/').filter(Boolean);
  const home = { title: t('layout.nav.overview'), href: '/' };
  if (segments.length === 0) {
    return [home];
  }
  const crumbs = segments.map((segment, index) => {
    const href = `/${segments.slice(0, index + 1).join('/')}`;
    if (index === segments.length - 1 && detailKey !== undefined) {
      return { title: t(`layout.breadcrumbs.${detailKey}`), href };
    }
    // The Chats page is Discord's channel list on its Discord tab, and the sidebar names it that way.
    const navKey =
      index === 0
        ? segment === 'chats' && host === 'discord'
          ? 'discordChannels'
          : SEGMENT_TO_NAV[segment]
        : undefined;
    const title =
      navKey === undefined
        ? segment.replace(/-/g, ' ').replace(/\b\w/g, (character: string) => character.toUpperCase())
        : t(`layout.nav.${navKey}`);
    return { title, href };
  });
  return [home, ...crumbs];
}

/** The trail from the router location, rendered by Koi's Breadcrumb; a modified click keeps native anchor behavior. */
export function Breadcrumbs() {
  const navigate = useNavigate();
  const crumbs = useCrumbs();
  const items: BreadcrumbItem<Event>[] = crumbs.map((crumb, index) => {
    const current = index === crumbs.length - 1;
    if (current) {
      return { label: crumb.title, current: true };
    }
    return {
      label: crumb.title,
      ...(crumb.href === undefined ? {} : { href: crumb.href }),
      onSelect: (details: ChangeDetails) => {
        const event = details.event as MouseEvent;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
          return;
        }
        event.preventDefault();
        if (crumb.href !== undefined) {
          void navigate({ to: crumb.href as never });
        }
      },
    };
  });
  return <Breadcrumb items={items} />;
}
