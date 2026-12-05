import type { Catalog } from '../../catalog.ts';
import type { discord as discordEn } from '../../en/pages/discord.ts';

/** Mirrors `en/pages/discord.ts` key for key. */
export const discord: Catalog<typeof discordEn> = {
  title: 'Discord-Einstellungen',
  description: 'Surowan mit Discord verbinden.',
  connectionTitle: 'Verbindung',
  fieldStatus: 'Status',
  fieldSince: 'Seit',
  fieldBot: 'Bot',
  reason: {
    unauthorized: 'Discord hat das Token abgelehnt.',
    token_unreadable: 'Die Token-Quelle konnte nicht gelesen werden.',
    intent_missing: 'Message Content Intent ist ausgeschaltet.',
    gateway_refused: 'Discord hat die Verbindung abgelehnt.',
  },
  guide: {
    disabled: 'Es ist kein Token gesetzt, daher ist Discord aus. Zum Verbinden ein Bot-Token speichern.',
    networkErrorTitle: 'Discord ist nicht erreichbar',
    networkError: 'Der Bot versucht es weiter und verbindet sich von selbst, sobald Discord wieder erreichbar ist.',
    unauthorizedTitle: 'Discord hat das Token abgelehnt',
    unauthorized:
      'Das Token wurde widerrufen oder ist falsch. Im Discord Developer Portal auf der Bot-Seite der Anwendung zurücksetzen und das neue Token unten speichern.',
    token_unreadableTitle: 'Das Token konnte nicht gelesen werden',
    token_unreadable:
      'Das gespeicherte Token, die Umgebungsvariable oder der Befehl, auf den es verweist, ließ sich nicht lesen. Das Token unten erneut speichern.',
    intent_missingTitle: 'Message Content Intent ist ausgeschaltet',
    intent_missing:
      'Ohne ihn schickt Discord den Nachrichtentext nicht an den Bot. Im Discord Developer Portal die Anwendung öffnen, auf der Bot-Seite unter Privileged Gateway Intents „Message Content Intent“ einschalten und speichern. Danach das Token unten erneut speichern (der bereits verwendete Eintrag genügt), um neu zu verbinden.',
    gateway_refusedTitle: 'Discord hat die Verbindung abgelehnt',
    gateway_refused:
      'Discord hat die Sitzung wegen Sharding, API-Version oder Intent-Einstellungen beendet; ein neuer Versuch ändert daran nichts. Die Anwendung im Discord Developer Portal prüfen und das Token unten erneut speichern (der bereits verwendete Eintrag genügt), um neu zu verbinden.',
  },
  tokenTitle: 'Bot-Token',
  tokenConfigured: 'Ein Token ist konfiguriert.',
  tokenMissing: 'Es ist kein Token konfiguriert.',
  sectionMissing: 'Noch keine Discord-Einstellungen. Beim Speichern eines Tokens werden sie angelegt.',
  tokenLabel: 'Neues Bot-Token',
  save: 'Token speichern',
  saving: 'Wird gespeichert…',
  saved: 'Discord-Token gespeichert',
  clear: 'Token löschen',
  clearTitle: 'Das Discord-Bot-Token löschen?',
  clearDescription:
    'Discord stoppt und trennt die Verbindung. Die übrigen Discord-Einstellungen bleiben erhalten. Das lässt sich nicht rückgängig machen.',
  clearConfirm: 'Token löschen',
  cleared: 'Discord-Token gelöscht',
  readFailed: 'Discord-Einstellungen konnten nicht gelesen werden',
  manageChats: 'Discord-Kanäle verwalten',
};
