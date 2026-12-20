import type { Catalog } from '../../catalog.ts';
import type { warnings as warningsEn } from '../../en/pages/warnings.ts';

/** Mirrors `en/pages/warnings.ts` key for key. */
export const warnings: Catalog<typeof warningsEn> = {
  pageDescription: 'Systemzustandswarnungen, die Aufmerksamkeit brauchen, und der Verlauf der Ereigniswarnungen.',
  standingTitle: 'Dauerhafte Warnungen',
  eventsTitle: 'Ereigniswarnungen',
  unreadCount: '{{count, number}} ungelesen',
  unread: 'Ungelesen',
  standing: 'Dauerhaft',
  markRead: 'Als gelesen markieren',
  markedRead: 'Warnung als gelesen markiert',
  clearHistory: 'Warnungsverlauf leeren',
  clearTitle: 'Alle Ereigniswarnungen leeren?',
  clearDescription:
    'Jede Ereigniswarnung wird gelöscht, gelesen oder ungelesen. Dauerhafte Warnungen bleiben, solange ihre Bedingungen zutreffen. Das lässt sich nicht rückgängig machen.',
  clearConfirm: 'Warnungen leeren',
  cleared: '{{count, number}} Warnungen geleert',
  loadFailed: 'Warnungen konnten nicht geladen werden',
  noStanding: 'Keine dauerhaften Warnungen.',
  noEvents: 'Noch keine Ereigniswarnungen.',
  missingFields: 'Fehlt: {{fields}}',
  invalidApiKeys: 'Ungültige Schlüssel: {{keys}}',
  mcpDeprecatedAliases: 'Noch gesetzt bei: {{aliases}}',
  mcpUndescribedAliases: 'Server: <aliases>{{aliases}}</aliases>',
  deprecatedConfigFields: 'Noch gesetzt: {{fields}}',
  unknownTemplateVariables: 'Unbekannt: {{names}}',
  templateVariablesGlobal: 'Globaler Prompt',
  templateVariablesChat: 'Chat <chat>{{chat}}</chat>',
  templateVariableDiscordHint:
    'Die Markdown-Datei bearbeiten, auf die instructions_file für diesen Discord-Kanal zeigt; die Prompts-Seite bearbeitet nur den globalen Prompt und Telegram-Chats.',
  mcpNextReconnect: 'nächster Versuch <time>{{time}}</time>',
  lastFailedAt: 'Letzter Fehlschlag: <time>{{time}}</time>',
  createdAt: 'Erstellt <time>{{time}}</time>',
  updatedAt: 'Aktualisiert <time>{{time}}</time>',
  readAt: 'Gelesen <time>{{time}}</time>',
  severity: {
    warning: 'Warnung',
    critical: 'Kritisch',
  },
  actions: {
    openDeveloper: 'Entwickler öffnen',
    openModels: 'Modelle öffnen',
    openInvocations: 'Aufrufe öffnen',
    openSettings: 'Einstellungen öffnen',
    openMcpServers: 'MCP-Server öffnen',
    openTelegram: 'Telegram-Einstellungen öffnen',
    openDiscord: 'Discord-Einstellungen öffnen',
    openHarness: 'Laufparameter öffnen',
    openApiKeys: 'API-Schlüssel öffnen',
    openPrompts: 'Prompts öffnen',
  },
  codes: {
    developer_payload_recording: {
      title: 'Rohdaten der Anfragen werden aufgezeichnet',
      body: 'Die Aufzeichnung für die Entwicklung ist aktiv, daher werden Momentaufnahmen der Anfragen und Antworten von Modellaufrufen und Bildgenerierungen in der Datenbank gespeichert. Auf der Seite „Entwickler“ abschalten, sobald sie nicht mehr benötigt werden.',
    },
    agent_model_missing: {
      title: 'Kein Agent-Modell konfiguriert',
      body: 'Der Bot nimmt Nachrichten auf, kann aber keinen Aufruf starten, bis globaler Anbieter, Modell und Denkstufe gesetzt sind.',
    },
    vision_model_missing: {
      title: 'Kein Vision-Modell konfiguriert',
      body: 'Bildverständnis und Hintergrund-Indexierung der Sticker sind nicht verfügbar, bis Vision-Anbieter und -Modell gesetzt sind.',
    },
    invocation_failure_rate: {
      title: 'Fehlerquote der Aufrufe liegt über dem Schwellenwert',
      body: '{{failed}} der letzten {{total}} abgeschlossenen Aufrufe sind fehlgeschlagen ({{rate}} %), über dem Schwellenwert von {{threshold}} %.',
    },
    admin_login_failures: {
      title: 'Aufeinanderfolgende fehlgeschlagene Anmeldungen von Administratoren',
      body: 'Das Panel hat {{count}} aufeinanderfolgende Fehlschläge bei Benutzername/Passwort verzeichnet.',
    },
    telegram_network_error: {
      title: 'Verbindung zum Telegram-Server nicht möglich',
      body: 'Der Bot versucht es weiter. Sobald Telegram erreichbar ist, verbindet er sich automatisch wieder.',
    },
    telegram_config_error: {
      title: 'Fehler in der Telegram-Konfiguration',
      unauthorized: 'Das Telegram-Token wurde widerrufen oder ist ungültig',
      conflict: 'Dieses Telegram-Token wird bereits von einem anderen Programm verwendet',
      token_unreadable: 'Das Telegram-Token konnte nicht gelesen werden',
      body: {
        unknown: 'Telegram kann mit der aktuellen Token-Konfiguration nicht starten.',
        unauthorized: 'Das Bot-Token auf der Telegram-Seite durch ein gültiges Token von @BotFather ersetzen.',
        conflict: 'Ein anderer Prozess fragt mit diesem Token ab. Diesen stoppen oder ein anderes Token konfigurieren.',
        token_unreadable:
          'Die konfigurierte Token-Quelle konnte nicht gelesen werden. Das gespeicherte Token, die Umgebungsvariable oder den Befehl prüfen, auf den sie zeigt.',
      },
    },
    discord_network_error: {
      title: 'Verbindung zu Discord nicht möglich',
      body: 'Der Bot versucht es weiter. Er verbindet sich automatisch neu, sobald Discord erreichbar ist.',
    },
    discord_config_error: {
      title: 'Discord-Konfigurationsfehler',
      unauthorized: 'Das Discord-Token wurde widerrufen oder ist ungültig',
      token_unreadable: 'Das Discord-Token konnte nicht gelesen werden',
      intent_missing: 'Message Content Intent ist für die Discord-Anwendung ausgeschaltet',
      gateway_refused: 'Discord hat die Sitzung des Bots abgelehnt',
      body: {
        unknown: 'Discord kann mit der aktuellen Token-Konfiguration nicht starten.',
        unauthorized:
          'Das Token im Discord Developer Portal auf der Bot-Seite der Anwendung zurücksetzen und das neue auf der Discord-Seite speichern.',
        token_unreadable:
          'Die konfigurierte Token-Quelle konnte nicht gelesen werden. Das gespeicherte Token, die Umgebungsvariable oder den Befehl prüfen, auf die es verweist.',
        intent_missing:
          'Im Discord Developer Portal auf der Bot-Seite der Anwendung unter Privileged Gateway Intents „Message Content Intent“ einschalten und das Token danach auf der Discord-Seite erneut speichern.',
        gateway_refused:
          'Discord hat die Sitzung wegen Sharding, API-Version oder Intent-Einstellungen beendet (Close-Code 4010 bis 4013). Die Anwendung im Discord Developer Portal prüfen und das Token danach auf der Discord-Seite erneut speichern.',
      },
    },
    discord_send_max_text_length: {
      title: 'Die Sendelängen-Grenze liegt über dem, was Discord akzeptiert',
      body: 'Die Grenze für die Nachrichtenlänge ist {{configured}}, Discord akzeptiert aber höchstens {{limit}} Zeichen, längere Nachrichten werden auf Discord daher abgelehnt. Telegram nutzt weiterhin den konfigurierten Wert.',
    },
    api_key_invalid_permissions: {
      title: 'API-Schlüssel mit ungültigen Berechtigungen',
      body: 'Ein oder mehrere API-Schlüssel haben ungültige Berechtigungen und können sich nicht anmelden. Auf der Seite API-Schlüssel für jeden einen Modus speichern.',
    },
    prompt_template_unknown_variable: {
      title: 'Prompt-Vorlagen verwenden unbekannte Variablen',
      body: 'Unbekannte Variablennamen in Vorlagen werden als leerer Text gerendert. Steht ein unbekannter Name in einem {{#…}}-Abschnitt, wird dessen Inhalt übersprungen; in einem {{^…}}-Abschnitt wird er immer eingeschlossen. Diese Prompts korrigieren oder im Editor-Menü eine gültige Variable einfügen.',
    },
    config_fields_deprecated: {
      title: 'Veraltete Konfigurationsfelder noch gesetzt',
      body: 'Diese Felder werden weiterhin akzeptiert, haben aber keine Wirkung mehr. Sie aus der Konfigurationsdatei entfernen.',
      hint: 'Für das alte Fallback-Verhalten bei leeren Sends stattdessen agent.send_empty_text_strategy auf "random_text" setzen.',
    },
    mcp_required_deprecated: {
      title: 'Veraltete MCP-Option noch in der Konfiguration',
      body: 'Das Flag required hat keine Wirkung mehr: Der Start wartet nie auf einen MCP-Server und jeder Server versucht es im Hintergrund erneut. Es bei diesen Aliasen entfernen.',
    },
    mcp_server_unavailable: {
      title: 'MCP-Server sind nicht erreichbar',
      body: 'Diese konfigurierten Server konnten nicht erreicht werden und versuchen es im Hintergrund erneut. Ihre Werkzeuge bleiben verborgen, bis sie sich erholt haben.',
    },
    mcp_description_missing: {
      title: 'Schrittweise MCP-Server ohne Beschreibung',
      body: 'Diese Server sind nur über das mcp-Werkzeug erreichbar, wo das Modell anhand ihrer Beschreibung entscheidet, ob sie helfen können. Ohne Beschreibung sieht es nur einige Werkzeugnamen. Schreibe auf der Seite „MCP-Server“ eine Beschreibung oder lass das Werkzeugmodell einen Entwurf erstellen.',
    },
    unknown: {
      title: 'Unbekannte Warnung: {{code}}',
      body: 'Diese Panel-Version hat keine Vorlage für den Warnungscode; die Rohdaten folgen.',
    },
  },
};
