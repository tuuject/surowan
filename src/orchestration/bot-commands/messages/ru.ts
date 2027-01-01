import type { BotCommandMessages } from './index.ts';

export const ru: BotCommandMessages = {
  adminSuffix: ' (только админы)',
  adminByDefaultSuffix: ' (по умолчанию только админы)',
  hostTerms: {
    accountId: {
      'telegram-numeric-id': 'числовой ID Telegram',
      'discord-user-id': 'ID пользователя Discord',
    },
    cutPoint: {
      message: 'это сообщение',
      now: 'текущий момент',
    },
  },
  describe: {
    ask: 'Явно разбудить бота, чтобы он ответил на это сообщение',
    help: 'Показать доступные вам команды',
    pause: 'Приостановить взаимодействие в этом чате',
    resume: 'Возобновить взаимодействие в этом чате',
    status: 'Показать текущую модель, thinking effort и расход токенов за сегодня',
    model: 'Показать или сменить модель агента',
    effort: 'Показать или задать thinking effort модели этого чата',
    cutTopic: (cutPoint) => `Обрезать историю по ${cutPoint} включительно; только для новых сессий`,
    rebuildContext: 'Сбросить и пересобрать непрерывный Context этой темы, сохранив историю чата',
    whoami: (accountId) => `Показать ваш ${accountId}`,
    allowlist: 'Добавить этот чат в белый список с немедленным применением',
    ignoreme: 'Попросить бота игнорировать ваши сообщения в этом чате',
    unignoreme: 'Попросить бота снова читать ваши сообщения в этом чате',
    ignorethem: 'Заставить бота игнорировать сообщения участника в этом чате',
    unignorethem: 'Снова разрешить боту читать сообщения участника в этом чате',
  },
  helpAdminHeading: 'Команды администраторов:',
  ignoredHelpHint:
    'Бот игнорирует ваши сообщения в этом чате; отправьте /unignoreme, чтобы возобновить обычную обработку сообщений.',
  denied: 'Эту команду могут использовать только администраторы этого бота.',
  unavailable: 'Эта команда недоступна на данной платформе.',
  unknownSender: 'Не удалось определить отправителя.',
  configFailed: 'Не удалось применить конфигурацию; подробности записаны в журнал оператора.',
  alreadyAllowlisted: 'Этот чат уже есть в белом списке.',
  configApplyUnavailable: 'Применение конфигурации во время работы недоступно.',
  invalidChatId: (id) => `Некорректный ID чата: ${id}`,
  configWrittenApplyFailed: (message) => `config.jsonc записан, но применить его не удалось: ${message}`,
  allowlistFailed: (message) => `Не удалось добавить чат в белый список: ${message}`,
  allowlistAdded: 'Чат добавлен в белый список; конфигурация применена сразу.',
  restartRequired: (count) => `Другие изменения конфигурации требуют перезапуска: ${count}.`,
  ignoreUnknownSender: 'Не удалось определить отправителя; отправьте команду с личного аккаунта.',
  chatNotFound: 'Этот чат не найден в конфигурации.',
  updateIgnoredFailed: (message) => `Не удалось обновить список игнорируемых: ${message}`,
  ignoredDone:
    'Бот теперь игнорирует ваши сообщения в этом чате; конфигурация применена сразу. Отправьте /unignoreme, чтобы возобновить обычную обработку сообщений.',
  unignoredDone: 'Бот снова будет читать ваши сообщения в этом чате; конфигурация применена сразу.',
  memberTargetRequired: (command) =>
    `Укажите участника: напишите его числовой ID или @имя_пользователя после /${command} либо ответьте командой /${command} на сообщение, отправленное с личного аккаунта.`,
  memberTargetUnknown: (username, command) =>
    `Не удалось найти ${username}: бот знает только участников, чьи сообщения он сохранил. Укажите числовой ID или ответьте командой /${command} на сообщение участника.`,
  memberTargetIsBot: 'Это сам бот; его нельзя добавить в список игнорируемых или убрать из него.',
  memberIgnoredDone: (member) =>
    `Бот теперь игнорирует сообщения участника ${member} в этом чате; конфигурация применена сразу.`,
  memberUnignoredDone: (member) =>
    `Бот снова будет читать сообщения участника ${member} в этом чате; конфигурация применена сразу.`,
  selfIgnoreHint: 'Участники также могут сами отправить /ignoreme или /unignoreme, чтобы управлять своим статусом.',
  otherChangesDetailed: (paths) => `Также применены другие изменения из файла конфигурации: ${paths}`,
  otherChangesCounted: (count) => `Также применены другие изменения из файла конфигурации: ${count}.`,
  modelUnavailable: 'Смена модели во время работы недоступна.',
  invalidPage: 'Некорректный номер страницы.\n',
  invalidIndex: 'Некорректный индекс.\n',
  stoppedOldModelRuns: (count) =>
    `Остановлены сессии, ещё работавшие на старой модели: ${count}. Сообщения, которые они обрабатывали, не получат ответа.`,
  resetModelFailed: (message) => `Не удалось сбросить: ${message}`,
  switchModelFailed: (message) => `Не удалось переключить: ${message}`,
  notConfigured: 'не настроено',
  inheritedGlobalSuffix: ' (наследуется из глобальных)',
  modelResetDone: (target) =>
    `Переопределение модели для этого чата сброшено; теперь используется глобальная ${target}. Применено сразу.`,
  modelSwitched: (target) => `Модель этого чата изменена на: ${target}. Записано в config.jsonc и применено сразу.`,
  thinkingReset: (level) => `Thinking effort сброшен на самый слабый уровень этой модели: ${level}`,
  noModelConfigured: 'Для этого чата не настроена модель; thinking effort нельзя посмотреть или изменить.',
  modelNotRegistered: (label) => `Модель ${label} не зарегистрирована; thinking effort нельзя посмотреть или изменить.`,
  invalidEffort: (argument) => `Некорректный thinking effort: ${argument}.`,
  effortUnsupported: (label, level, supported) =>
    `${label} не поддерживает thinking effort ${level}. Доступно: ${supported}`,
  effortSetFailed: (message) => `Не удалось задать: ${message}`,
  effortSet: (level) =>
    `Thinking effort этого чата установлен: ${level}. Записано в config.jsonc; вступит в силу в следующей сессии агента.`,
  effortResetFailed: (message) => `Не удалось сбросить: ${message}`,
  effortResetDone: (level) =>
    `Переопределение thinking effort для этого чата сброшено; теперь используется глобальное ${level}. Вступит в силу в следующей сессии агента.`,
  menuModelLine: (label) => `Модель чата: ${label}`,
  menuEffortLine: (level, inherited) => `Thinking effort: ${level}${inherited ? ' (наследуется из глобальных)' : ''}`,
  menuAvailableLine: (supported, thinks) =>
    `Доступно: ${supported}${thinks ? '' : ' (эта модель не поддерживает размышления)'}`,
  effortMenuHowTo: (thinks) =>
    thinks
      ? 'Используйте /effort <уровень>, чтобы задать effort этого чата, или /effort default для наследования глобального'
      : 'Используйте /effort default для наследования глобального',
  modelListHeading: (page, pageCount, total) => `Доступные модели (страница ${page}/${pageCount}, всего: ${total}):`,
  modelListOption: (index, provider, model, name) => `${index}. ${provider} / ${model} (${name})`,
  modelListNickname: (index, nickname) => `${index}. ${nickname}`,
  modelMenuHowTo:
    'Используйте /model <номер> для переключения, /model page <стр> для листания, /model default для сброса переопределения чата',
  modelListOmitted: (count) => `… Не показано моделей: ${count}.`,
  statusChatTokens: (tokens) => `Расход токенов этого чата сегодня: ${tokens}`,
  statusGlobalTokens: (used, max, percentage) => `Общий расход токенов сегодня: ${used} / ${max} (${percentage})`,
  statusRead: (tokens) => `Чтение: ${tokens}`,
  statusWrite: (tokens) => `Запись: ${tokens}`,
  statusCacheRead: (tokens) => `Чтение кэша: ${tokens}`,
  statusCacheWrite: (tokens) => `Запись кэша: ${tokens}`,
  statusPaused: 'Взаимодействие: приостановлено',
  contextNotEstablished: 'Context: ещё не создан',
  contextLine: (topicId, messages, sends) =>
    `Context${topicId === null ? '' : ` #${topicId}`}: сохранено сообщений: ${messages} (ответов: ${sends})`,
  contextsOmitted: (count) => `… Не показано контекстов тем: ${count}.`,
  lastCleanupNotYet: 'Последняя очистка: ещё не выполнялась',
  lastCleanupAt: (time) => `Последняя очистка: ${time}`,
  participationActive: 'Взаимодействие: в активные часы',
  participationSilent: (askSupported) =>
    `Взаимодействие: тихо (срабатывают только @упоминания бота, ответы боту или настроенные ключевые слова${
      askSupported ? ', или /ask' : ''
    })`,
  participationAttentionUntil: (until) => `Взаимодействие: окно внимания до ${until}`,
  participationAskOnly: 'Режим участия: только /ask пробуждает бота',
  participationMentionOnly: 'Режим участия: только упоминания бота пробуждают его',
  paused: 'Взаимодействие в этом чате приостановлено. Отправьте /resume, чтобы продолжить.',
  pausedByMember:
    'Взаимодействие в этом чате приостановлено. Чтобы продолжить, администратор этого бота может отправить /resume.',
  resumed: 'Взаимодействие в этом чате возобновлено.',
  cutTopicDone: (cutPoint) => `История обрезана по ${cutPoint} включительно, непрерывный Context этой темы очищен.`,
  rebuildNotStored: 'Этот чат ещё не сохранён; непрерывного Context для пересборки нет.',
  rebuildNoContext: 'У этой темы ещё нет непрерывного Context; пересобирать нечего.',
  rebuildDone:
    'Текущая Invocation остановлена, непрерывный Context отброшен; при следующем вызове он будет пересобран из недавней истории чата.',
  unknownCommand: 'Неизвестная команда.',
  notInServer: 'Эту команду можно использовать только в канале сервера.',
  channelNotEnabled: 'Этот канал не включён.',
  threadNotSupported: 'Эта команда не поддерживается в ветках и темах форума.',
  commandFailed: 'Команда не выполнена; попробуйте позже.',
  commandNotRun: 'Команда не была выполнена.',
};
