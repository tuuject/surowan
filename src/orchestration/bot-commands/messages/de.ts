import type { BotCommandMessages } from './index.ts';

export const de: BotCommandMessages = {
  adminSuffix: ' (nur Admins)',
  adminByDefaultSuffix: ' (standardmäßig nur Admins)',
  hostTerms: {
    accountId: {
      'telegram-numeric-id': 'numerische Telegram-Benutzer-ID',
      'discord-user-id': 'Discord-Benutzer-ID',
    },
    cutPoint: {
      message: 'diese Nachricht',
      now: 'jetzt',
    },
  },
  describe: {
    ask: 'Den Bot ausdrücklich bitten, diese Nachricht zu beantworten',
    help: 'Verfügbare Befehle anzeigen',
    pause: 'Interaktion in diesem Chat pausieren',
    resume: 'Interaktion in diesem Chat fortsetzen',
    status: 'Aktuelles Modell, Thinking-Effort und heutige Token-Nutzung anzeigen',
    model: 'Agent-Modell anzeigen oder wechseln',
    effort: 'Thinking-Effort für das Modell dieses Chats anzeigen oder setzen',
    cutTopic: (cutPoint) => `Verlauf bis einschließlich ${cutPoint} abschneiden; gilt nur für neue Sitzungen`,
    rebuildContext: 'Fortlaufenden Context dieses Themas verwerfen und neu aufbauen; Chatverlauf bleibt',
    whoami: (accountId) => `Deine ${accountId} anzeigen`,
    allowlist: 'Diesen Chat zur Allowlist hinzufügen; sofort wirksam',
    ignoreme: 'Den Bot deine Nachrichten in diesem Chat ignorieren lassen',
    unignoreme: 'Den Bot deine Nachrichten in diesem Chat wieder lesen lassen',
    ignorethem: 'Den Bot Nachrichten eines Mitglieds in diesem Chat ignorieren lassen',
    unignorethem: 'Den Bot Nachrichten eines Mitglieds in diesem Chat wieder lesen lassen',
  },
  helpAdminHeading: 'Admin-Befehle:',
  ignoredHelpHint:
    'Der Bot ignoriert deine Nachrichten in diesem Chat; sende /unignoreme, um die normale Nachrichtenverarbeitung wieder aufzunehmen.',
  denied: 'Nur Administratoren dieses Bots können diesen Befehl verwenden.',
  unavailable: 'Dieser Befehl ist auf dieser Plattform nicht verfügbar.',
  unknownSender: 'Der Absender konnte nicht identifiziert werden.',
  configFailed: 'Die Konfiguration konnte nicht angewendet werden; Details stehen im Betriebslog.',
  alreadyAllowlisted: 'Dieser Chat steht bereits auf der Allowlist.',
  configApplyUnavailable: 'Das Anwenden der Laufzeitkonfiguration ist nicht verfügbar.',
  invalidChatId: (id) => `Ungültige Chat-ID: ${id}`,
  configWrittenApplyFailed: (message) =>
    `config.jsonc wurde geschrieben, aber das Anwenden ist fehlgeschlagen: ${message}`,
  allowlistFailed: (message) => `Aufnahme in die Allowlist fehlgeschlagen: ${message}`,
  allowlistAdded: 'Dieser Chat wurde zur Allowlist hinzugefügt; die Konfiguration gilt sofort.',
  restartRequired: (count) => `Weitere Konfigurationsänderungen werden erst nach einem Neustart wirksam: ${count}.`,
  ignoreUnknownSender: 'Der Absender konnte nicht identifiziert werden; sende den Befehl von einem persönlichen Konto.',
  chatNotFound: 'Dieser Chat wurde in der Konfiguration nicht gefunden.',
  updateIgnoredFailed: (message) => `Aktualisieren der Ignorierliste fehlgeschlagen: ${message}`,
  ignoredDone:
    'Der Bot ignoriert deine Nachrichten in diesem Chat jetzt; die Konfiguration gilt sofort. Sende /unignoreme, um die normale Nachrichtenverarbeitung wieder aufzunehmen.',
  unignoredDone: 'Der Bot liest deine Nachrichten in diesem Chat wieder; die Konfiguration gilt sofort.',
  memberTargetRequired: (command) =>
    `Gib das Mitglied an: Schreibe die numerische ID oder den @Benutzernamen hinter /${command} oder antworte mit /${command} auf eine Nachricht, die von einem persönlichen Konto gesendet wurde.`,
  memberTargetUnknown: (username, command) =>
    `${username} wurde nicht gefunden: Der Bot kennt nur Mitglieder, deren Nachrichten er gespeichert hat. Verwende die numerische ID oder antworte mit /${command} auf eine Nachricht des Mitglieds.`,
  memberTargetIsBot:
    'Das ist der Bot selbst; er kann nicht auf die Ignorierliste gesetzt oder von ihr entfernt werden.',
  memberIgnoredDone: (member) =>
    `Der Bot ignoriert Nachrichten von ${member} in diesem Chat jetzt; die Konfiguration gilt sofort.`,
  memberUnignoredDone: (member) =>
    `Der Bot liest Nachrichten von ${member} in diesem Chat wieder; die Konfiguration gilt sofort.`,
  selfIgnoreHint: 'Mitglieder können ihren Ignorierstatus mit /ignoreme und /unignoreme auch selbst verwalten.',
  otherChangesDetailed: (paths) =>
    `Weitere Änderungen aus der Konfigurationsdatei wurden ebenfalls angewendet: ${paths}`,
  otherChangesCounted: (count) =>
    `Weitere Änderungen aus der Konfigurationsdatei wurden ebenfalls angewendet: ${count}.`,
  modelUnavailable: 'Das Wechseln des Laufzeitmodells ist nicht verfügbar.',
  invalidPage: 'Ungültige Seitennummer.\n',
  invalidIndex: 'Ungültiger Index.\n',
  stoppedOldModelRuns: (count) =>
    `Beendete Sitzungen, die noch das alte Modell nutzten: ${count}. Nachrichten, die sie bearbeitet haben, erhalten keine Antwort.`,
  resetModelFailed: (message) => `Zurücksetzen fehlgeschlagen: ${message}`,
  switchModelFailed: (message) => `Wechsel fehlgeschlagen: ${message}`,
  notConfigured: 'nicht konfiguriert',
  inheritedGlobalSuffix: ' (von global geerbt)',
  modelResetDone: (target) =>
    `Die Modellüberschreibung dieses Chats wurde entfernt. Dieser Chat folgt jetzt der globalen Modelleinstellung: ${target}. Sofort wirksam.`,
  modelSwitched: (target) =>
    `Dieser Chat wurde umgestellt auf: ${target}. In config.jsonc geschrieben und sofort angewendet.`,
  thinkingReset: (level) => `Thinking-Effort wurde auf die schwächste Stufe dieses Modells zurückgesetzt: ${level}`,
  noModelConfigured:
    'Für diesen Chat ist kein Modell konfiguriert; Thinking-Effort kann nicht angezeigt oder geändert werden.',
  modelNotRegistered: (label) =>
    `Modell ${label} ist nicht registriert; Thinking-Effort kann nicht angezeigt oder geändert werden.`,
  invalidEffort: (argument) => `Ungültiger Thinking-Effort: ${argument}.`,
  effortUnsupported: (label, level, supported) =>
    `${label} unterstützt Thinking-Effort ${level} nicht. Verfügbar: ${supported}`,
  effortSetFailed: (message) => `Setzen fehlgeschlagen: ${message}`,
  effortSet: (level) =>
    `Thinking-Effort dieses Chats gesetzt auf: ${level}. In config.jsonc geschrieben; wirkt ab der nächsten Agent-Sitzung.`,
  effortResetFailed: (message) => `Zurücksetzen fehlgeschlagen: ${message}`,
  effortResetDone: (level) =>
    `Thinking-Effort-Überschreibung dieses Chats entfernt; folgt jetzt global ${level}. Wirkt ab der nächsten Agent-Sitzung.`,
  menuModelLine: (label) => `Chat-Modell: ${label}`,
  menuEffortLine: (level, inherited) => `Thinking-Effort: ${level}${inherited ? ' (von global geerbt)' : ''}`,
  menuAvailableLine: (supported, thinks) =>
    `Verfügbar: ${supported}${thinks ? '' : ' (dieses Modell unterstützt kein Denken)'}`,
  effortMenuHowTo: (thinks) =>
    thinks
      ? 'Mit /effort <Stufe> den Effort dieses Chats setzen oder mit /effort default den globalen Wert erben'
      : 'Mit /effort default den globalen Wert erben',
  modelListHeading: (page, pageCount, total) => `Verfügbare Modelle (Seite ${page}/${pageCount}, gesamt: ${total}):`,
  modelListOption: (index, provider, model, name) => `${index}. ${provider} / ${model} (${name})`,
  modelListNickname: (index, nickname) => `${index}. ${nickname}`,
  modelMenuHowTo:
    'Mit /model <Nummer> wechseln, mit /model page <Seite> blättern, mit /model default die Chat-Überschreibung entfernen',
  modelListOmitted: (count) => `… Nicht angezeigte Modelle: ${count}.`,
  statusChatTokens: (tokens) => `Token-Nutzung dieses Chats heute: ${tokens}`,
  statusGlobalTokens: (used, max, percentage) => `Globale Token-Nutzung heute: ${used} / ${max} (${percentage})`,
  statusRead: (tokens) => `Lesen: ${tokens}`,
  statusWrite: (tokens) => `Schreiben: ${tokens}`,
  statusCacheRead: (tokens) => `Cache lesen: ${tokens}`,
  statusCacheWrite: (tokens) => `Cache schreiben: ${tokens}`,
  statusPaused: 'Interaktion: pausiert',
  contextNotEstablished: 'Context: noch nicht angelegt',
  contextLine: (topicId, messages, sends) =>
    `Context${topicId === null ? '' : ` #${topicId}`}: gespeicherte Nachrichten: ${messages} (Antworten: ${sends})`,
  contextsOmitted: (count) => `… Nicht angezeigte Themen-Kontexte: ${count}.`,
  lastCleanupNotYet: 'Letzte Bereinigung: noch nicht gelaufen',
  lastCleanupAt: (time) => `Letzte Bereinigung: ${time}`,
  participationActive: 'Interaktion: innerhalb der aktiven Zeiten',
  participationSilent: (askSupported) =>
    `Interaktion: ruhig (nur @Erwähnungen des Bots, Antworten auf den Bot oder konfigurierte Schlüsselwörter${
      askSupported ? ' oder /ask' : ''
    } lösen aus)`,
  participationAttentionUntil: (until) => `Interaktion: Aufmerksamkeitsfenster bis ${until}`,
  participationAskOnly: 'Teilnahmemodus: nur /ask weckt den Bot',
  participationMentionOnly: 'Teilnahmemodus: nur Erwähnungen des Bots wecken ihn',
  paused: 'Interaktion in diesem Chat pausiert. Sende /resume, um sie fortzusetzen.',
  pausedByMember: 'Interaktion in diesem Chat pausiert. Ein Administrator dieses Bots kann sie mit /resume fortsetzen.',
  resumed: 'Interaktion in diesem Chat fortgesetzt.',
  cutTopicDone: (cutPoint) =>
    `Verlauf bis einschließlich ${cutPoint} abgeschnitten und den fortlaufenden Context dieses Themas geleert.`,
  rebuildNotStored: 'Dieser Chat ist noch nicht gespeichert; es gibt keinen fortlaufenden Context zum Neuaufbau.',
  rebuildNoContext: 'Dieses Thema hat noch keinen fortlaufenden Context; nichts neu aufzubauen.',
  rebuildDone:
    'Die aktuelle Invocation wurde beendet und der fortlaufende Context verworfen; beim nächsten Aufruf wird er aus dem aktuellen Chatverlauf neu aufgebaut.',
  unknownCommand: 'Unbekannter Befehl.',
  notInServer: 'Dieser Befehl kann nur in einem Serverkanal verwendet werden.',
  channelNotEnabled: 'Dieser Kanal ist nicht aktiviert.',
  threadNotSupported: 'Dieser Befehl wird in Threads oder Forenbeiträgen nicht unterstützt.',
  commandFailed: 'Der Befehl ist fehlgeschlagen; bitte versuche es später erneut.',
  commandNotRun: 'Der Befehl wurde nicht ausgeführt.',
};
