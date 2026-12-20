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
    invalid:
      'Das Token muss eine nicht leere Zeichenkette ohne Leerzeichen oder Zeilenumbrüche sein (höchstens 4096 Zeichen).',
  },
};
