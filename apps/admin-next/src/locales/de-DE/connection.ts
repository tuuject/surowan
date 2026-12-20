import type { Catalog } from '../catalog.ts';
import type { connection as connectionEn } from '../en/connection.ts';

/** Mirrors `en/connection.ts` key for key. */
export const connection: Catalog<typeof connectionEn> = {
  save: 'Speichern und anwenden',
  saving: 'Wird gespeichert…',
  discard: 'Änderungen verwerfen',
  unchanged: 'Keine ungespeicherten Änderungen',
  pending_one: '{{count}} ungespeicherte Änderung',
  pending_other: '{{count}} ungespeicherte Änderungen',
  invalid: 'Vor dem Speichern die markierten Felder korrigieren.',
  conflict:
    'Die Konfiguration wurde vor dem Speichern anderswo geändert. Wählen Sie „Änderungen verwerfen“, um die neuesten Einstellungen zu laden, und bearbeiten Sie dann erneut.',
  sections: {
    navigation: 'Formularabschnitte',
    jump: 'Zu Abschnitt springen',
    invalid: ', muss korrigiert werden',
    changed: ', ungespeicherte Änderungen',
  },
  token: {
    removePlanned: 'Das Token wird beim Speichern entfernt.',
    undoRemove: 'Entfernen rückgängig',
    clearWithChanges_one: 'Dadurch wird das Token entfernt und die übrige {{count}} ausstehende Änderung gespeichert.',
    clearWithChanges_other:
      'Dadurch wird das Token entfernt und die übrigen {{count}} ausstehenden Änderungen gespeichert.',
    invalid:
      'Das Token muss eine nicht leere Zeichenkette ohne Leerraum- oder Steuerzeichen sein (höchstens 4096 Zeichen).',
    nameReserved: 'Der Eintragsname __proto__, constructor oder prototype ist nicht zulässig.',
    entryMissing:
      'Der gewählte Keychain-Eintrag existiert nicht mehr. Wählen Sie einen anderen Eintrag oder geben Sie ein neues Token ein.',
  },
};
