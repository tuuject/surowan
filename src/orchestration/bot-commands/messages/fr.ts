import type { BotCommandMessages } from './index.ts';

export const fr: BotCommandMessages = {
  adminSuffix: ' (admin uniquement)',
  adminByDefaultSuffix: ' (admin uniquement par défaut)',
  hostTerms: {
    accountId: {
      'telegram-numeric-id': 'ID numérique Telegram',
      'discord-user-id': 'ID utilisateur Discord',
    },
    cutPoint: {
      message: 'ce message',
      now: 'maintenant',
    },
  },
  describe: {
    ask: 'Demander explicitement au bot de répondre à ce message',
    help: 'Afficher les commandes que vous pouvez utiliser',
    pause: "Mettre en pause l'interaction dans ce chat",
    resume: "Reprendre l'interaction dans ce chat",
    status: "Afficher le modèle actuel, l'effort de réflexion et l'usage de tokens du jour",
    model: "Afficher ou changer le modèle de l'agent",
    effort: "Afficher ou définir l'effort de réflexion du modèle de ce chat",
    cutTopic: (cutPoint) => `Couper l’historique jusqu’à ${cutPoint} inclus ; nouvelles sessions uniquement`,
    rebuildContext: 'Reconstruire le Context continu de ce sujet sans perdre l’historique',
    whoami: (accountId) => `Afficher votre ${accountId}`,
    allowlist: "Ajouter ce chat à la liste blanche ; prise d'effet immédiate",
    ignoreme: 'Demander au bot d’ignorer vos messages dans ce Chat',
    unignoreme: 'Demander au bot de relire vos messages dans ce Chat',
    ignorethem: 'Faire ignorer par le bot les messages d’un membre dans ce Chat',
    unignorethem: 'Faire relire par le bot les messages d’un membre dans ce Chat',
  },
  helpAdminHeading: 'Commandes d’administration :',
  ignoredHelpHint:
    'Le bot ignore vos messages dans ce Chat ; envoyez /unignoreme pour reprendre le traitement normal des messages.',
  denied: 'Seuls les administrateurs de ce bot peuvent utiliser cette commande.',
  unavailable: "Cette commande n'est pas disponible sur cette plateforme.",
  unknownSender: "Impossible d'identifier l'expéditeur.",
  configFailed: 'La configuration n’a pas pu être appliquée ; les détails sont dans le journal opérateur.',
  alreadyAllowlisted: 'Ce chat est déjà dans la liste blanche.',
  configApplyUnavailable: "L'application de la configuration en cours d'exécution est indisponible.",
  invalidChatId: (id) => `ID de chat invalide : ${id}`,
  configWrittenApplyFailed: (message) => `config.jsonc a été écrit, mais son application a échoué : ${message}`,
  allowlistFailed: (message) => `Échec de l'ajout à la liste blanche : ${message}`,
  allowlistAdded: 'Ce chat a été ajouté à la liste blanche ; la configuration a été appliquée immédiatement.',
  restartRequired: (count) => `D'autres modifications de configuration nécessitent un redémarrage : ${count}.`,
  ignoreUnknownSender: 'Impossible d’identifier l’expéditeur ; envoyez la commande depuis un compte personnel.',
  chatNotFound: 'Ce Chat est introuvable dans la configuration.',
  updateIgnoredFailed: (message) => `Échec de la mise à jour de la liste d’ignorés : ${message}`,
  ignoredDone:
    'Le bot ignorera désormais vos messages dans ce Chat ; la configuration a été appliquée immédiatement. Envoyez /unignoreme pour reprendre le traitement normal des messages.',
  unignoredDone: 'Le bot relira vos messages dans ce Chat ; la configuration a été appliquée immédiatement.',
  memberTargetRequired: (command) =>
    `Indiquez le membre : ajoutez son ID numérique ou son @nom d’utilisateur après /${command}, ou répondez avec /${command} à un message envoyé depuis son compte personnel.`,
  memberTargetUnknown: (username, command) =>
    `${username} est introuvable : le bot ne connaît que les membres dont il a enregistré des messages. Utilisez son ID numérique ou répondez avec /${command} à l’un de ses messages.`,
  memberTargetIsBot: 'Il s’agit du bot lui-même ; il ne peut être ni ajouté à la liste d’ignorés ni en être retiré.',
  memberIgnoredDone: (member) =>
    `Le bot ignorera désormais les messages de ${member} dans ce Chat ; la configuration a été appliquée immédiatement.`,
  memberUnignoredDone: (member) =>
    `Le bot relira les messages de ${member} dans ce Chat ; la configuration a été appliquée immédiatement.`,
  selfIgnoreHint: 'Chaque membre peut aussi envoyer /ignoreme ou /unignoreme pour gérer lui-même ce réglage.',
  otherChangesDetailed: (paths) =>
    `D’autres modifications du fichier de configuration ont aussi été appliquées : ${paths}`,
  otherChangesCounted: (count) =>
    `D’autres modifications du fichier de configuration ont aussi été appliquées : ${count}.`,
  modelUnavailable: 'Le changement de modèle à chaud est indisponible.',
  invalidPage: 'Numéro de page invalide.\n',
  invalidIndex: 'Index invalide.\n',
  stoppedOldModelRuns: (count) =>
    `Sessions encore sur l’ancien modèle arrêtées : ${count}. Les messages qu’elles traitaient ne recevront pas de réponse.`,
  resetModelFailed: (message) => `Échec de la réinitialisation : ${message}`,
  switchModelFailed: (message) => `Échec du changement : ${message}`,
  notConfigured: 'non configuré',
  inheritedGlobalSuffix: ' (hérité du global)',
  modelResetDone: (target) =>
    `Surcharge de modèle de ce chat effacée ; suit maintenant le global ${target}. Appliqué immédiatement.`,
  modelSwitched: (target) =>
    `Modèle de ce chat changé pour : ${target}. Écrit dans config.jsonc et appliqué immédiatement.`,
  thinkingReset: (level) => `L’effort de réflexion a été remis au niveau le plus faible de ce modèle : ${level}`,
  noModelConfigured:
    'Aucun modèle n’est configuré pour ce chat ; l’effort de réflexion ne peut être affiché ni modifié.',
  modelNotRegistered: (label) =>
    `Le modèle ${label} n’est pas enregistré ; l’effort de réflexion ne peut être affiché ni modifié.`,
  invalidEffort: (argument) => `Effort de réflexion invalide : ${argument}.`,
  effortUnsupported: (label, level, supported) =>
    `${label} ne prend pas en charge l’effort de réflexion ${level}. Disponibles : ${supported}`,
  effortSetFailed: (message) => `Échec de la définition : ${message}`,
  effortSet: (level) =>
    `Effort de réflexion de ce chat défini sur : ${level}. Écrit dans config.jsonc ; effet à la prochaine session agent.`,
  effortResetFailed: (message) => `Échec de la réinitialisation : ${message}`,
  effortResetDone: (level) =>
    `Surcharge d’effort de réflexion de ce chat effacée ; suit maintenant le global ${level}. Effet à la prochaine session agent.`,
  menuModelLine: (label) => `Modèle du chat : ${label}`,
  menuEffortLine: (level, inherited) => `Effort de réflexion : ${level}${inherited ? ' (hérité du global)' : ''}`,
  menuAvailableLine: (supported, thinks) =>
    `Disponibles : ${supported}${thinks ? '' : ' (ce modèle ne prend pas en charge la réflexion)'}`,
  effortMenuHowTo: (thinks) =>
    thinks
      ? 'Utilisez /effort <niveau> pour définir l’effort de ce chat, ou /effort default pour hériter du global'
      : 'Utilisez /effort default pour hériter du global',
  modelListHeading: (page, pageCount, total) => `Modèles disponibles (page ${page}/${pageCount}, total : ${total}) :`,
  modelListOption: (index, provider, model, name) => `${index}. ${provider} / ${model} (${name})`,
  modelListNickname: (index, nickname) => `${index}. ${nickname}`,
  modelMenuHowTo:
    'Utilisez /model <numéro> pour changer, /model page <n> pour tourner les pages, /model default pour effacer la surcharge de ce chat',
  modelListOmitted: (count) => `… Nombre de modèles non affichés : ${count}.`,
  statusChatTokens: (tokens) => `Tokens utilisés par ce chat aujourd’hui : ${tokens}`,
  statusGlobalTokens: (used, max, percentage) =>
    `Tokens utilisés globalement aujourd’hui : ${used} / ${max} (${percentage})`,
  statusRead: (tokens) => `Lecture : ${tokens}`,
  statusWrite: (tokens) => `Écriture : ${tokens}`,
  statusCacheRead: (tokens) => `Lecture cache : ${tokens}`,
  statusCacheWrite: (tokens) => `Écriture cache : ${tokens}`,
  statusPaused: 'Interaction : en pause',
  contextNotEstablished: 'Context : pas encore établi',
  contextLine: (topicId, messages, sends) =>
    `Context${topicId === null ? '' : ` #${topicId}`} : messages conservés : ${messages} (réponses : ${sends})`,
  contextsOmitted: (count) => `… Nombre de contextes de sujet non affichés : ${count}.`,
  lastCleanupNotYet: 'Dernier nettoyage : pas encore exécuté',
  lastCleanupAt: (time) => `Dernier nettoyage : ${time}`,
  participationActive: 'Interaction : dans les heures actives',
  participationSilent: (askSupported) =>
    `Interaction : silencieuse (déclenchement uniquement par une mention du bot, une réponse au bot, un mot-clé configuré${
      askSupported ? ' ou /ask' : ''
    })`,
  participationAttentionUntil: (until) => `Interaction : fenêtre d’attention jusqu’à ${until}`,
  participationAskOnly: 'Mode de participation : seul /ask réveille le bot',
  participationMentionOnly: 'Mode de participation : seules les mentions du bot le réveillent',
  paused: 'Interaction mise en pause dans ce chat. Envoyez /resume pour reprendre.',
  pausedByMember:
    'Interaction mise en pause dans ce chat. Un administrateur de ce bot peut envoyer /resume pour reprendre.',
  resumed: 'Interaction reprise dans ce chat.',
  cutTopicDone: (cutPoint) => `Historique coupé jusqu’à ${cutPoint} inclus, et Context continu de ce sujet effacé.`,
  rebuildNotStored: 'Ce Chat n’est pas encore enregistré ; aucun Context continu à reconstruire.',
  rebuildNoContext: 'Ce sujet n’a pas encore de Context continu ; rien à reconstruire.',
  rebuildDone:
    'L’Invocation en cours a été arrêtée et le Context continu abandonné ; il sera reconstruit lors de la prochaine invocation depuis l’historique récent.',
  unknownCommand: 'Commande inconnue.',
  notInServer: 'Cette commande ne peut être utilisée que dans un salon de serveur.',
  channelNotEnabled: 'Ce salon n’est pas activé.',
  threadNotSupported: 'Cette commande n’est pas prise en charge dans les fils ou les posts de forum.',
  commandFailed: 'La commande a échoué ; veuillez réessayer plus tard.',
  commandNotRun: 'La commande n’a pas été exécutée.',
};
