import type { BotCommandMessages } from './index.ts';

export const es: BotCommandMessages = {
  adminSuffix: ' (solo administradores)',
  adminByDefaultSuffix: ' (por defecto, solo administradores)',
  hostTerms: {
    accountId: {
      'telegram-numeric-id': 'ID numérico de Telegram',
      'discord-user-id': 'ID de usuario de Discord',
    },
    cutPoint: {
      message: 'este mensaje',
      now: 'el momento actual',
    },
  },
  describe: {
    ask: 'Pedir explícitamente al bot que responda a este mensaje',
    help: 'Ver los comandos que puedes usar',
    pause: 'Pausar la interacción en este chat',
    resume: 'Reanudar la interacción en este chat',
    status: 'Ver el modelo actual, el esfuerzo de razonamiento y el uso de tokens de hoy',
    model: 'Ver o cambiar el modelo del agente',
    effort: 'Ver o definir el esfuerzo de razonamiento del modelo de este chat',
    cutTopic: (cutPoint) => `Cortar historial hasta ${cutPoint}; solo nuevas sesiones`,
    rebuildContext: 'Reconstruir el Context continuo del tema conservando el historial',
    whoami: (accountId) => `Ver tu ${accountId}`,
    allowlist: 'Añadir este chat a la lista blanca y aplicarlo de inmediato',
    ignoreme: 'Pedir al bot que ignore tus mensajes en este Chat',
    unignoreme: 'Pedir al bot que vuelva a leer tus mensajes en este Chat',
    ignorethem: 'Hacer que el bot ignore los mensajes de un miembro en este Chat',
    unignorethem: 'Hacer que el bot vuelva a leer a un miembro en este Chat',
  },
  helpAdminHeading: 'Comandos de administración:',
  ignoredHelpHint:
    'El bot está ignorando tus mensajes en este Chat; envía /unignoreme para reanudar el procesamiento normal de mensajes.',
  denied: 'Solo los administradores de este bot pueden usar este comando.',
  unavailable: 'Este comando no está disponible en esta plataforma.',
  unknownSender: 'No se ha podido identificar al remitente.',
  configFailed: 'No se pudo aplicar la configuración; los detalles se escribieron en el registro de operador.',
  alreadyAllowlisted: 'Este chat ya está en la lista blanca.',
  configApplyUnavailable: 'La aplicación de la configuración en tiempo de ejecución no está disponible.',
  invalidChatId: (id) => `ID de chat no válido: ${id}`,
  configWrittenApplyFailed: (message) => `Se escribió config.jsonc, pero falló su aplicación: ${message}`,
  allowlistFailed: (message) => `No se pudo añadir el chat a la lista blanca: ${message}`,
  allowlistAdded: 'Se añadió este chat a la lista blanca; la configuración se aplicó de inmediato.',
  restartRequired: (count) => `Otros cambios de configuración requieren reiniciar para aplicarse: ${count}.`,
  ignoreUnknownSender: 'No se ha podido identificar al remitente; envía el comando desde una cuenta personal.',
  chatNotFound: 'No se encontró este Chat en la configuración.',
  updateIgnoredFailed: (message) => `No se pudo actualizar la lista de ignorados: ${message}`,
  ignoredDone:
    'El bot ignorará tus mensajes en este Chat; la configuración se aplicó de inmediato. Envía /unignoreme para reanudar el procesamiento normal de mensajes.',
  unignoredDone: 'El bot volverá a leer tus mensajes en este Chat; la configuración se aplicó de inmediato.',
  memberTargetRequired: (command) =>
    `Indica el miembro: escribe su ID numérico o su @usuario después de /${command}, o responde con /${command} a un mensaje enviado desde su cuenta personal.`,
  memberTargetUnknown: (username, command) =>
    `No se encontró ${username}: el bot solo conoce a los miembros cuyos mensajes ha guardado. Usa su ID numérico o responde con /${command} a uno de sus mensajes.`,
  memberTargetIsBot: 'Ese es el propio bot; no se puede añadir a la lista de ignorados ni quitar de ella.',
  memberIgnoredDone: (member) =>
    `El bot ignorará los mensajes de ${member} en este Chat; la configuración se aplicó de inmediato.`,
  memberUnignoredDone: (member) =>
    `El bot volverá a leer los mensajes de ${member} en este Chat; la configuración se aplicó de inmediato.`,
  selfIgnoreHint: 'Cada miembro también puede enviar /ignoreme o /unignoreme para gestionar si el bot lo ignora.',
  otherChangesDetailed: (paths) => `También se aplicaron otros cambios del archivo de configuración: ${paths}`,
  otherChangesCounted: (count) => `También se aplicaron otros cambios del archivo de configuración: ${count}.`,
  modelUnavailable: 'El cambio de modelo en tiempo de ejecución no está disponible.',
  invalidPage: 'Número de página no válido.\n',
  invalidIndex: 'Índice no válido.\n',
  stoppedOldModelRuns: (count) =>
    `Sesiones detenidas que seguían usando el modelo anterior: ${count}. Los mensajes que estaban tratando no recibirán respuesta.`,
  resetModelFailed: (message) => `Error al restablecer: ${message}`,
  switchModelFailed: (message) => `Error al cambiar: ${message}`,
  notConfigured: 'sin configurar',
  inheritedGlobalSuffix: ' (heredado del global)',
  modelResetDone: (target) =>
    `Se borró la anulación de modelo de este chat; ahora sigue el global ${target}. Aplicado de inmediato.`,
  modelSwitched: (target) =>
    `Modelo de este chat cambiado a: ${target}. Escrito en config.jsonc y aplicado de inmediato.`,
  thinkingReset: (level) => `El esfuerzo de razonamiento se restableció al nivel más bajo de este modelo: ${level}`,
  noModelConfigured:
    'Este chat no tiene un modelo configurado; no se puede ver ni cambiar el esfuerzo de razonamiento.',
  modelNotRegistered: (label) =>
    `El modelo ${label} no está registrado; no se puede ver ni cambiar el esfuerzo de razonamiento.`,
  invalidEffort: (argument) => `Esfuerzo de razonamiento no válido: ${argument}.`,
  effortUnsupported: (label, level, supported) =>
    `${label} no admite el esfuerzo de razonamiento ${level}. Disponibles: ${supported}`,
  effortSetFailed: (message) => `Error al definir: ${message}`,
  effortSet: (level) =>
    `Esfuerzo de razonamiento de este chat definido en: ${level}. Escrito en config.jsonc; se aplicará en la próxima sesión del agente.`,
  effortResetFailed: (message) => `Error al restablecer: ${message}`,
  effortResetDone: (level) =>
    `Se borró la anulación de esfuerzo de razonamiento de este chat; ahora sigue el global ${level}. Se aplicará en la próxima sesión del agente.`,
  menuModelLine: (label) => `Modelo del chat: ${label}`,
  menuEffortLine: (level, inherited) =>
    `Esfuerzo de razonamiento: ${level}${inherited ? ' (heredado del global)' : ''}`,
  menuAvailableLine: (supported, thinks) =>
    `Disponibles: ${supported}${thinks ? '' : ' (este modelo no admite razonamiento)'}`,
  effortMenuHowTo: (thinks) =>
    thinks
      ? 'Usa /effort <nivel> para definir el esfuerzo de este chat, o /effort default para heredar el global'
      : 'Usa /effort default para heredar el global',
  modelListHeading: (page, pageCount, total) => `Modelos disponibles (página ${page}/${pageCount}, total: ${total}):`,
  modelListOption: (index, provider, model, name) => `${index}. ${provider} / ${model} (${name})`,
  modelListNickname: (index, nickname) => `${index}. ${nickname}`,
  modelMenuHowTo:
    'Usa /model <número> para cambiar, /model page <n> para pasar de página, /model default para borrar la anulación de este chat',
  modelListOmitted: (count) => `… Modelos no mostrados: ${count}.`,
  statusChatTokens: (tokens) => `Uso de tokens de este chat hoy: ${tokens}`,
  statusGlobalTokens: (used, max, percentage) => `Uso global de tokens hoy: ${used} / ${max} (${percentage})`,
  statusRead: (tokens) => `Lectura: ${tokens}`,
  statusWrite: (tokens) => `Escritura: ${tokens}`,
  statusCacheRead: (tokens) => `Lectura de caché: ${tokens}`,
  statusCacheWrite: (tokens) => `Escritura de caché: ${tokens}`,
  statusPaused: 'Interacción: pausada',
  contextNotEstablished: 'Context: aún no establecido',
  contextLine: (topicId, messages, sends) =>
    `Context${topicId === null ? '' : ` #${topicId}`}: mensajes conservados: ${messages} (respuestas: ${sends})`,
  contextsOmitted: (count) => `… Contextos de tema no mostrados: ${count}.`,
  lastCleanupNotYet: 'Última limpieza: aún no ejecutada',
  lastCleanupAt: (time) => `Última limpieza: ${time}`,
  participationActive: 'Interacción: dentro del horario activo',
  participationSilent: (askSupported) =>
    `Interacción: silenciosa (el bot solo se activa con menciones o respuestas dirigidas a él${
      askSupported ? ', palabras clave configuradas o /ask' : ' o palabras clave configuradas'
    })`,
  participationAttentionUntil: (until) => `Interacción: ventana de atención hasta ${until}`,
  participationAskOnly: 'Modo de participación: solo /ask activa al bot',
  participationMentionOnly: 'Modo de participación: solo las menciones al bot lo activan',
  paused: 'Interacción pausada en este chat. Envía /resume para reanudarla.',
  pausedByMember:
    'Interacción pausada en este chat. Un administrador de este bot puede enviar /resume para reanudarla.',
  resumed: 'Interacción reanudada en este chat.',
  cutTopicDone: (cutPoint) => `Historial cortado hasta ${cutPoint} inclusive, y Context continuo de este tema borrado.`,
  rebuildNotStored: 'Este Chat aún no está guardado; no hay Context continuo que reconstruir.',
  rebuildNoContext: 'Este tema aún no tiene Context continuo; no hay nada que reconstruir.',
  rebuildDone:
    'Se detuvo la Invocation actual y se descartó el Context continuo; se reconstruirá en la próxima invocación a partir del historial reciente.',
  unknownCommand: 'Comando desconocido.',
  notInServer: 'Este comando solo puede usarse en un canal de servidor.',
  channelNotEnabled: 'Este canal no está habilitado.',
  threadNotSupported: 'Este comando no es compatible con hilos ni publicaciones de foro.',
  commandFailed: 'El comando falló; inténtalo de nuevo más tarde.',
  commandNotRun: 'El comando no se ejecutó.',
};
