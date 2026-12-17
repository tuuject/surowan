import type { Catalog } from '../../catalog.ts';
import type { telegram as telegramEn } from '../../en/pages/telegram.ts';

/** Mirrors `en/pages/telegram.ts` key for key. */
export const telegram: Catalog<typeof telegramEn> = {
  title: 'Telegram-Einstellungen',
  description: 'Surowan mit Telegram verbinden.',
  connectionTitle: 'Verbindung',
  fieldStatus: 'Status',
  fieldSince: 'Seit',
  fieldBot: 'Bot',
  noBot: 'Noch keine Identität',
  status: {
    disabled: 'Deaktiviert',
    connected: 'Verbunden',
    network_error: 'Netzwerkfehler',
    config_error: 'Konfigurationsfehler',
  },
  reason: {
    unauthorized: 'Das Token wurde abgelehnt.',
    conflict: 'Das Token wird von einem anderen Prozess verwendet.',
    token_unreadable: 'Die Token-Quelle konnte nicht gelesen werden.',
  },
  tokenTitle: 'Bot-Token',
  tokenConfigured: 'Ein Token ist konfiguriert.',
  tokenMissing: 'Es ist kein Token konfiguriert.',
  sectionMissing: 'Noch keine Telegram-Einstellungen. Beim Speichern eines Tokens werden sie angelegt.',
  tokenLabel: 'Neues Bot-Token',
  tokenPlaceholder: '123456:ABC-DEF…',
  tokenHint: 'Das Token von @BotFather einfügen. Nach dem Speichern wird es nie wieder angezeigt.',
  save: 'Token speichern',
  saving: 'Wird gespeichert…',
  saved: 'Telegram-Token gespeichert',
  clear: 'Token löschen',
  clearTitle: 'Das Telegram-Bot-Token löschen?',
  clearDescription:
    'Telegram stoppt und trennt die Verbindung. Die übrigen Telegram-Einstellungen bleiben erhalten. Das lässt sich nicht rückgängig machen.',
  clearConfirm: 'Token löschen',
  cleared: 'Telegram-Token gelöscht',
  readFailed: 'Telegram-Einstellungen konnten nicht gelesen werden',
  bucketTitle: 'Nachrichtenpakete',
  bucketDescription: 'Speichern gilt ab dem nächsten Paket. Ein bereits sammelndes Paket behält seinen Takt.',
  bucketFields: {
    window: {
      label: 'Mindestwartezeit (Sekunden)',
      help: 'Ein Paket sammelt mindestens so lange.',
    },
    max: {
      label: 'Maximale Wartezeit (Sekunden)',
      help: 'Gezählt ab der ersten Nachricht des Pakets. Verlängerungen überschreiten sie nie.',
    },
    bump: {
      label: 'Verlängerung pro Nachricht (Sekunden)',
      help: 'Jede neue Nachricht hält das Paket mindestens so lange nach ihrem Eintreffen weiter offen. 0 bedeutet keine Verlängerung.',
    },
  },
  bucketMaxFollowsWindow: 'Wie die Mindestwartezeit',
  bucketErrors: {
    integer: 'Eine ganze Zahl Sekunden eingeben',
    range: 'Darf höchstens {{max}} sein',
    belowWindow: 'Muss mindestens der Mindestwartezeit entsprechen',
  },
  bucketRunning: 'Läuft: {{value}}',
  bucketUnchanged: 'Keine ungespeicherten Änderungen',
  bucketPending_one: '{{count}} ungespeicherte Änderung',
  bucketPending_other: '{{count}} ungespeicherte Änderungen',
  bucketInvalid: 'Vor dem Speichern die markierten Felder korrigieren.',
  bucketSave: 'Speichern und anwenden',
  bucketDiscard: 'Änderungen verwerfen',
  triggerKeywordsTitle: 'Auslöse-Schlüsselwörter',
  triggerKeywordsDescription:
    'Speichern gilt sofort. Schlüsselwörter passen auf Nachrichtentext oder Bildunterschrift, unabhängig von Groß-/Kleinschreibung. Chats im Modus „Nur /ask“ verwenden keine Schlüsselwörter.',
  triggerKeywordsDescriptionDiscord:
    'Speichern gilt sofort. Schlüsselwörter passen auf Nachrichtentext, unabhängig von Groß-/Kleinschreibung. Kanäle im Modus „Nur @-Erwähnungen“ verwenden keine Schlüsselwörter.',
  triggerKeywordsConflict:
    'Die Konfiguration wurde vor dem Speichern anderswo geändert. Wählen Sie „Änderungen verwerfen“, um die neuesten Schlüsselwörter zu laden, und bearbeiten Sie dann erneut.',
  triggerKeywordsLabel: 'Globale Auslöse-Schlüsselwörter',
  triggerKeywordsHelp:
    'Enter oder „Hinzufügen“ drücken; leere Einträge und groß-/kleinschreibungsunabhängige Dubletten werden ignoriert.',
  triggerKeywordsPlaceholder: 'Schlüsselwort eingeben',
  triggerKeywordsAdd: 'Hinzufügen',
  triggerKeywordsEmpty: 'Keine globalen Schlüsselwörter konfiguriert.',
  triggerKeywordsNone: 'Keine',
  botMessagesTitle: 'Andere Bots',
  botMessagesDescription: 'Eine Änderung bricht laufende Durchläufe ab.',
  botMessagesLabel: {
    telegram: 'Nachrichten anderer Bots verarbeiten',
    discord: 'Nachrichten anderer Bots und Webhooks verarbeiten',
  },
  botMessagesOn: 'Diese Nachrichten werden gespeichert, lösen aber allein keine Antwort aus.',
  botMessagesOff: 'Diese Nachrichten werden ignoriert.',
};
