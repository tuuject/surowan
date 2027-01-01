import type { BotCommandMessages } from './index.ts';

export const ja: BotCommandMessages = {
  adminSuffix: '（管理者のみ）',
  adminByDefaultSuffix: '（既定では管理者のみ）',
  hostTerms: {
    accountId: {
      'telegram-numeric-id': 'Telegram の数字 ID',
      'discord-user-id': 'Discord ユーザー ID',
    },
    cutPoint: {
      message: 'このメッセージ',
      now: '現在',
    },
  },
  describe: {
    ask: 'このメッセージへの回答を Bot に明示的に呼びかける',
    help: '使用できるコマンドを表示',
    pause: 'このチャットでの Bot の参加を一時停止',
    resume: 'このチャットでの Bot の参加を再開',
    status: '現在のモデル、thinking effort、本日の token 使用量を表示',
    model: 'Agent モデルを表示または切り替え',
    effort: 'このチャットのモデルの思考強度を表示または設定',
    cutTopic: (cutPoint) => `${cutPoint}以前の履歴を切り、新しいセッションにのみ適用`,
    rebuildContext: 'このトピックの連続 Context を破棄して再構築、チャット履歴は保持',
    whoami: (accountId) => `あなたの ${accountId} を表示`,
    allowlist: 'このチャットをホワイトリストに追加し即時反映',
    ignoreme: 'この Chat であなたのメッセージを Bot に無視させる',
    unignoreme: 'この Chat であなたのメッセージを Bot に再び読ませる',
    ignorethem: 'この Chat で指定メンバーのメッセージを Bot に無視させる',
    unignorethem: 'この Chat で指定メンバーのメッセージを Bot に再び読ませる',
  },
  helpAdminHeading: '管理者コマンド：',
  ignoredHelpHint: 'この Chat で Bot はあなたのメッセージを無視しています。戻すには /unignoreme を送信してください。',
  denied: 'このコマンドはこの Bot の管理者のみ利用できます。',
  unavailable: 'このコマンドは現在のプラットフォームでは利用できません。',
  unknownSender: '送信者を識別できません。',
  configFailed: '設定を適用できませんでした。詳細は運用ログに記録されました。',
  alreadyAllowlisted: 'このチャットはすでにホワイトリストにあります。',
  configApplyUnavailable: '実行中の設定適用は利用できません。',
  invalidChatId: (id) => `無効な Chat ID: ${id}`,
  configWrittenApplyFailed: (message) => `config.jsonc に書き込みましたが、適用に失敗しました: ${message}`,
  allowlistFailed: (message) => `ホワイトリストへの追加に失敗しました: ${message}`,
  allowlistAdded: 'このチャットをホワイトリストに追加しました。設定は即時反映されました。',
  restartRequired: (count) => `再起動後に有効になる他の設定変更: ${count} 件。`,
  ignoreUnknownSender: '送信者を識別できません。個人アカウントからコマンドを送信してください。',
  chatNotFound: 'この Chat は設定に見つかりません。',
  updateIgnoredFailed: (message) => `無視リストの更新に失敗しました: ${message}`,
  ignoredDone:
    'この Chat であなたのメッセージを無視するようになりました。設定は即時反映されました。戻すには /unignoreme を送信してください。',
  unignoredDone: 'この Chat であなたのメッセージを再び読むようになりました。設定は即時反映されました。',
  memberTargetRequired: (command) =>
    `対象のメンバーを指定してください。/${command} の後に数字 ID または @ユーザー名を書くか、相手が個人アカウントから送信したメッセージに /${command} で返信してください。`,
  memberTargetUnknown: (username, command) =>
    `${username} が見つかりません。Bot が把握しているのは、メッセージを保存したことのあるメンバーだけです。数字 ID を使うか、相手のメッセージに /${command} で返信してください。`,
  memberTargetIsBot: 'これは Bot 自身です。無視リストへの追加や削除はできません。',
  memberIgnoredDone: (member) =>
    `この Chat で ${member} のメッセージを無視するようになりました。設定は即時反映されました。`,
  memberUnignoredDone: (member) =>
    `この Chat で ${member} のメッセージを再び読むようになりました。設定は即時反映されました。`,
  selfIgnoreHint: 'メンバー自身も /ignoreme または /unignoreme を送信して、自分の無視状態を管理できます。',
  otherChangesDetailed: (paths) => `設定ファイルの他の変更も同時に適用しました: ${paths}`,
  otherChangesCounted: (count) => `設定ファイルの他の変更も同時に適用しました: ${count} 件。`,
  modelUnavailable: '実行中のモデル切り替えは利用できません。',
  invalidPage: '無効なページ番号です。\n',
  invalidIndex: '無効な番号です。\n',
  stoppedOldModelRuns: (count) =>
    `旧モデルを使い続けていたセッションを終了しました: ${count} 件。処理中のメッセージには返信されません。`,
  resetModelFailed: (message) => `復元に失敗しました: ${message}`,
  switchModelFailed: (message) => `切り替えに失敗しました: ${message}`,
  notConfigured: '未設定',
  inheritedGlobalSuffix: '（グローバル継承）',
  modelResetDone: (target) =>
    `このチャットのモデル上書きを解除しました。グローバル ${target} に従います。即時反映済み。`,
  modelSwitched: (target) => `このチャットのモデルを切り替えました: ${target}。config.jsonc に書き込み即時反映済み。`,
  thinkingReset: (level) => `思考強度をこのモデルの最も弱い段階にリセットしました: ${level}`,
  noModelConfigured: 'このチャットにはモデルが設定されていないため、思考強度を表示・設定できません。',
  modelNotRegistered: (label) => `モデル ${label} は登録されていないため、思考強度を表示・設定できません。`,
  invalidEffort: (argument) => `無効な思考強度: ${argument}。`,
  effortUnsupported: (label, level, supported) =>
    `${label} は思考強度 ${level} に対応していません。選択可能: ${supported}`,
  effortSetFailed: (message) => `設定に失敗しました: ${message}`,
  effortSet: (level) =>
    `このチャットの思考強度を設定しました: ${level}。config.jsonc に書き込み、次の agent session から有効です。`,
  effortResetFailed: (message) => `復元に失敗しました: ${message}`,
  effortResetDone: (level) =>
    `このチャットの思考強度上書きを解除しました。グローバル ${level} に従い、次の agent session から有効です。`,
  menuModelLine: (label) => `このチャットのモデル: ${label}`,
  menuEffortLine: (level, inherited) => `思考強度: ${level}${inherited ? '（グローバル継承）' : ''}`,
  menuAvailableLine: (supported, thinks) => `選択可能: ${supported}${thinks ? '' : '（このモデルは思考非対応）'}`,
  effortMenuHowTo: (thinks) =>
    thinks
      ? '/effort レベル でこのチャットの強度を設定、/effort default でグローバル継承に戻す'
      : '/effort default でグローバル継承に戻す',
  modelListHeading: (page, pageCount, total) => `利用可能なモデル（${page}/${pageCount} ページ、全 ${total} 件）:`,
  modelListOption: (index, provider, model, name) => `${index}. ${provider} / ${model}（${name}）`,
  modelListNickname: (index, nickname) => `${index}. ${nickname}`,
  modelMenuHowTo:
    '/model 番号 で切り替え、/model page ページ でページ送り、/model default でこのチャットの上書きを解除',
  modelListOmitted: (count) => `… 他 ${count} 件のモデルを省略しました。`,
  statusChatTokens: (tokens) => `このチャットの本日 token 使用量: ${tokens}`,
  statusGlobalTokens: (used, max, percentage) => `グローバル本日 token 使用量: ${used} / ${max} (${percentage})`,
  statusRead: (tokens) => `読み取り: ${tokens}`,
  statusWrite: (tokens) => `書き込み: ${tokens}`,
  statusCacheRead: (tokens) => `キャッシュ読み取り: ${tokens}`,
  statusCacheWrite: (tokens) => `キャッシュ書き込み: ${tokens}`,
  statusPaused: '参加: 一時停止中',
  contextNotEstablished: 'Context：未確立',
  contextLine: (topicId, messages, sends) =>
    `Context${topicId === null ? '' : ` #${topicId}`}：保持メッセージ ${messages} 件（うち返信 ${sends} 件）`,
  contextsOmitted: (count) => `… 他 ${count} 件のトピック Context を省略しました。`,
  lastCleanupNotYet: '前回の整理：未実行',
  lastCleanupAt: (time) => `前回の整理：${time}`,
  participationActive: '参加: アクティブ時間内',
  participationSilent: (askSupported) =>
    `参加: 静か（Bot への @メンション、Bot への返信、設定済みキーワード${
      askSupported ? '、または /ask' : ''
    }のみ反応）`,
  participationAttentionUntil: (until) => `参加: 注意ウィンドウは ${until} まで`,
  participationAskOnly: '参加モード：/ask のみで呼び出し',
  participationMentionOnly: '参加モード：Bot への @メンションのみで呼び出し',
  paused: 'このチャットでの Bot の参加を一時停止しました。再開するには /resume を送信してください。',
  pausedByMember:
    'このチャットでの Bot の参加を一時停止しました。再開するには、この Bot の管理者が /resume を送信してください。',
  resumed: 'このチャットでの Bot の参加を再開しました。',
  cutTopicDone: (cutPoint) => `${cutPoint}以前の履歴を切り、このトピックの連続 Context を空にしました。`,
  rebuildNotStored: 'この Chat はまだ保存されていません。再構築する連続 Context はありません。',
  rebuildNoContext: 'このトピックにはまだ連続 Context がありません。再構築は不要です。',
  rebuildDone:
    '現在の Invocation を停止し、連続 Context を破棄しました。次回の呼び出し時に最近の履歴から再構築します。',
  unknownCommand: '不明なコマンドです。',
  notInServer: 'このコマンドはサーバーチャネルでのみ使用できます。',
  channelNotEnabled: 'このチャネルは有効ではありません。',
  threadNotSupported: 'このコマンドはスレッドやフォーラム投稿ではサポートされていません。',
  commandFailed: 'コマンドの実行に失敗しました。後でもう一度お試しください。',
  commandNotRun: 'コマンドは実行されませんでした。',
};
