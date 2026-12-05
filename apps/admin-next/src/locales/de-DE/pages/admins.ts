import type { Catalog } from '../../catalog.ts';
import type { admins as adminsEn } from '../../en/pages/admins.ts';

/** Mirrors `en/pages/admins.ts` key for key. */
export const admins: Catalog<typeof adminsEn> = {
  adminAdded: 'Bot-Administrator hinzugefügt',
  adminRemoved: 'Bot-Administrator entfernt',
  colActions: 'Aktionen',
  hostSwitch: 'Plattform',
  telegram: {
    invalidUserId: 'Eine Telegram-Benutzer-ID mit 1–15 Ziffern eingeben.',
    addDescription: 'Die numerische Telegram-Benutzer-ID des Kontos eingeben, das den Bot steuern darf.',
    userIdPlaceholder: 'z. B. 123456789',
  },
  discord: {
    invalidUserId: 'Eine Discord-Benutzer-ID mit 17–19 Ziffern eingeben.',
    addDescription: 'Die Discord-Benutzer-ID des Kontos eingeben, das den Bot steuern darf.',
    userIdPlaceholder: 'z. B. 123456789012345678',
  },
  addAdmin: 'Bot-Administrator hinzufügen',
  loadingAdmins: 'Bot-Administratoren werden geladen…',
  emptyAdmins: 'Keine Bot-Administratoren konfiguriert.',
  addTitle: 'Bot-Administrator hinzufügen',
  adding: 'Wird hinzugefügt…',
  add: 'Hinzufügen',
  remove: 'Entfernen',
  removeTitle: 'Administrator {{id}} entfernen?',
  removeDescription: 'Diese Person kann keine Bot-Befehle mehr ausführen. Die Änderung wirkt sofort.',
  removeConfirm: 'Administrator entfernen',
};
