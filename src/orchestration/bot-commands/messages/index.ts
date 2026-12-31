import type { ChatLanguage } from '../../../platform/chat-language.ts';
import type { HostCommandAccountId, HostCommandCutPoint } from '../../../platform/host-profile.ts';
import { ar } from './ar.ts';
import { de } from './de.ts';
import { enUS } from './en-US.ts';
import { es } from './es.ts';
import { fr } from './fr.ts';
import { ja } from './ja.ts';
import { ko } from './ko.ts';
import { ru } from './ru.ts';
import { zhCN } from './zhCN.ts';
import { zhHK } from './zhHK.ts';
import { zhTW } from './zhTW.ts';

/**
 * The complete text of every bot command reply. Each locale exports a value of
 * this shape, so a missing key or a changed parameter list fails `tsc`; the
 * command code never branches on the language, it reads the message object for
 * the Chat's language.
 */
export interface BotCommandMessages {
  /** Appended to an administrator-only command description. */
  readonly adminSuffix: string;
  /** The same marker where one list serves every Chat and some of them may open the command to members. */
  readonly adminByDefaultSuffix: string;
  /** Host-specific nouns the command descriptions and replies embed. */
  readonly hostTerms: {
    readonly accountId: Readonly<Record<HostCommandAccountId, string>>;
    readonly cutPoint: Readonly<Record<HostCommandCutPoint, string>>;
  };
  readonly describe: {
    readonly ask: string;
    readonly help: string;
    readonly pause: string;
    readonly resume: string;
    readonly status: string;
    readonly model: string;
    readonly effort: string;
    readonly cutTopic: (cutPoint: string) => string;
    readonly rebuildContext: string;
    readonly whoami: (accountId: string) => string;
    readonly allowlist: string;
    readonly ignoreme: string;
    readonly unignoreme: string;
    readonly ignorethem: string;
    readonly unignorethem: string;
  };
  readonly helpAdminHeading: string;
  readonly ignoredHelpHint: string;
  readonly denied: string;
  readonly unavailable: string;
  readonly unknownSender: string;
  readonly configFailed: string;
  readonly alreadyAllowlisted: string;
  readonly configApplyUnavailable: string;
  readonly invalidChatId: (id: string) => string;
  readonly configWrittenApplyFailed: (message: string) => string;
  readonly allowlistFailed: (message: string) => string;
  readonly allowlistAdded: string;
  readonly restartRequired: (count: number) => string;
  readonly ignoreUnknownSender: string;
  readonly chatNotFound: string;
  readonly updateIgnoredFailed: (message: string) => string;
  readonly ignoredDone: string;
  readonly unignoredDone: string;
  readonly memberTargetRequired: (command: string) => string;
  /** `username` carries its `@`. */
  readonly memberTargetUnknown: (username: string, command: string) => string;
  readonly memberTargetIsBot: string;
  readonly memberIgnoredDone: (member: string) => string;
  readonly memberUnignoredDone: (member: string) => string;
  /** Tells members that their own ignore state is theirs to change; follows both replies above. */
  readonly selfIgnoreHint: string;
  readonly otherChangesDetailed: (paths: string) => string;
  readonly otherChangesCounted: (count: number) => string;
  readonly modelUnavailable: string;
  readonly invalidPage: string;
  readonly invalidIndex: string;
  readonly stoppedOldModelRuns: (count: number) => string;
  readonly resetModelFailed: (message: string) => string;
  readonly switchModelFailed: (message: string) => string;
  readonly notConfigured: string;
  readonly inheritedGlobalSuffix: string;
  readonly modelResetDone: (target: string) => string;
  readonly modelSwitched: (target: string) => string;
  readonly thinkingReset: (level: string) => string;
  readonly noModelConfigured: string;
  readonly modelNotRegistered: (label: string) => string;
  readonly invalidEffort: (argument: string) => string;
  readonly effortUnsupported: (label: string, level: string, supported: string) => string;
  readonly effortSetFailed: (message: string) => string;
  readonly effortSet: (level: string) => string;
  readonly effortResetFailed: (message: string) => string;
  readonly effortResetDone: (level: string) => string;
  readonly menuModelLine: (label: string) => string;
  readonly menuEffortLine: (level: string, inherited: boolean) => string;
  readonly menuAvailableLine: (supported: string, thinks: boolean) => string;
  readonly effortMenuHowTo: (thinks: boolean) => string;
  readonly modelListHeading: (page: number, pageCount: number, total: number) => string;
  readonly modelListOption: (index: number, provider: string, model: string, name: string) => string;
  readonly modelListNickname: (index: number, nickname: string) => string;
  readonly modelMenuHowTo: string;
  readonly modelListOmitted: (count: number) => string;
  readonly statusChatTokens: (tokens: string) => string;
  readonly statusGlobalTokens: (used: string, max: string, percentage: string) => string;
  readonly statusRead: (tokens: string) => string;
  readonly statusWrite: (tokens: string) => string;
  readonly statusCacheRead: (tokens: string) => string;
  readonly statusCacheWrite: (tokens: string) => string;
  readonly statusPaused: string;
  readonly contextNotEstablished: string;
  readonly contextLine: (topicId: string | null, messages: number | string, sends: number | string) => string;
  readonly contextsOmitted: (count: number) => string;
  readonly lastCleanupNotYet: string;
  readonly lastCleanupAt: (time: string) => string;
  readonly participationActive: string;
  readonly participationSilent: (askSupported: boolean) => string;
  readonly participationAttentionUntil: (until: string) => string;
  readonly participationAskOnly: string;
  readonly participationMentionOnly: string;
  readonly paused: string;
  /** `paused` for a member who could run `/pause` but cannot run the `/resume` that undoes it. */
  readonly pausedByMember: string;
  readonly resumed: string;
  readonly cutTopicDone: (cutPoint: string) => string;
  readonly rebuildNotStored: string;
  readonly rebuildNoContext: string;
  readonly rebuildDone: string;
  readonly unknownCommand: string;
  readonly notInServer: string;
  readonly channelNotEnabled: string;
  readonly threadNotSupported: string;
  readonly commandFailed: string;
  readonly commandNotRun: string;
}

const CATALOGS: Readonly<Record<ChatLanguage, BotCommandMessages>> = {
  ar,
  'en-US': enUS,
  de,
  fr,
  es,
  ru,
  ko,
  ja,
  'zh-CN': zhCN,
  'zh-HK': zhHK,
  'zh-TW': zhTW,
};

/** The message catalog for one Chat language. */
export function commandMessages(language: ChatLanguage): BotCommandMessages {
  return CATALOGS[language];
}
