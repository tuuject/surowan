import { useNavigate } from '@tanstack/react-router';
import type { ChangeDetails } from '@tuuject/koi-react';
import type { NavItem, NavSection } from '@tuuject/koi-react/nav-menu';
import { sizes } from '@tuuject/koi-tokens/dimensions';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { NAV_GROUPS, type NavItemDefinition, navValueOf } from '@/nav';

const ROUTES = new Map<string, NavItemDefinition>(
  NAV_GROUPS.flatMap((group) => group.items.map((item): [string, NavItemDefinition] => [navValueOf(item), item])),
);

/**
 * Koi's parent/children tree: each former section heading is now a real
 * top-level parent with an icon and expandable pages. Values are stable across
 * languages, while labels rebuild with i18n. NavMenu automatically expands the
 * active page's ancestors and marks that parent as being on the current path.
 */
export function useNavMenu(onNavigate?: () => void) {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const sections = useMemo<NavSection[]>(
    () => [
      {
        items: NAV_GROUPS.map<NavItem>((group) => ({
          value: `group:${group.labelKey}`,
          label: t(`layout.navGroups.${group.labelKey}`),
          icon: <group.icon size={sizes.icon} />,
          children: group.items.map((item) => ({
            value: navValueOf(item),
            label: t(`layout.nav.${item.titleKey}`),
            href: navValueOf(item),
          })),
        })),
      },
    ],
    // react-i18next gives `t` a new identity on a language change.
    [t],
  );

  const onSelect = (_value: string, item: NavItem, details: ChangeDetails) => {
    const event = details.event as MouseEvent;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      // A new tab or a download is not a navigation in this app; keep the current row.
      details.cancel();
      return;
    }
    event.preventDefault();
    const target = ROUTES.get(item.value);
    if (target === undefined) {
      return;
    }
    navigate({ to: target.to, ...(target.search === undefined ? {} : { search: target.search as never }) });
    onNavigate?.();
  };

  return { sections, onSelect };
}
