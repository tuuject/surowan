import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { PromptOverrideError, preparePromptOverride } from '../../../platform/agent-prompt.ts';
import { stripHtmlComments } from '../../../platform/prompt/markdown.ts';
import type {
  ConfigApplyResult,
  ConfigController,
  ConfigErrorCode,
  PersistedConfig,
} from '../../../platform/config/write.ts';
import { resolveChatConfig } from '../../../platform/config/index.ts';
import type { Orm } from '../../../store/store.ts';
import {
  getPromptVersion,
  hashPromptContent,
  latestPromptVersion,
  type PromptScope,
  type PromptVersionRecord,
  recordPromptVersion,
} from '../../../store/prompt-versions.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { affectedRunningInvocations } from './running.ts';

export interface PromptSaveInput {
  readonly scope: PromptScope;
  readonly chatId: bigint | undefined;
  readonly content: string;
  readonly note: string | undefined;
  readonly source: 'panel' | 'rollback';
  /** SHA-256 of the prompt content the caller last read, from `If-Match`. */
  readonly expectedHash: string;
  readonly username: string;
}

export type PromptSaveResult =
  | { readonly kind: 'unchanged'; readonly latest: PromptVersionRecord | undefined }
  | {
      readonly kind: 'saved';
      readonly version: PromptVersionRecord;
      readonly result: Extract<ConfigApplyResult, { readonly ok: true }>;
      readonly affectedRunning: number;
      /**
       * Whether the text the agent sees changed. A save that only edits HTML
       * comments rewrites the file and records a version, but leaves running
       * invocations and Conversation Contexts on an identical prompt.
       */
      readonly agentPromptChanged: boolean;
    }
  | {
      readonly kind: 'apply_failed';
      readonly version: PromptVersionRecord;
      readonly code: ConfigErrorCode;
      readonly message: string;
    };

/**
 * Writes one prompt version: validate, overwrite the prompt file, record the
 * version, then apply the configuration so the next invocation starts under it.
 * The file and the version keep the content as written, HTML comments
 * included; only agent prompt composition strips them. The `If-Match` hash pins
 * the file's current content, so a concurrent edit anywhere between the panel's
 * read and this write is refused instead of silently overwritten.
 */
export async function savePromptVersion(
  orm: Orm,
  reloader: ConfigController,
  input: PromptSaveInput,
  now = new Date(),
): Promise<PromptSaveResult> {
  const content = validatePromptContent(input.content, input.scope);
  let loaded: PersistedConfig;
  try {
    loaded = await reloader.readPersisted();
  } catch {
    // Config errors can quote command SecretRefs or arbitrary edited file text.
    throw new AdminQueryError('config_invalid', 'The configuration file cannot be loaded safely', 422);
  }
  const configDir = dirname(reloader.configPath);
  let chatId = 0n;
  let configuredChatId: bigint | undefined;
  let current = loaded.config.agent.system_prompt;
  const systemPromptFile = loaded.fileConfig.agent?.system_prompt_file;
  let promptPath: string;
  let creationRelative: string | undefined;
  if (systemPromptFile === undefined) {
    // No prompt file is configured: saving the global prompt creates the
    // conventional one next to the config file, then points the section at it.
    creationRelative = 'prompts/agent.md';
    promptPath = join(configDir, creationRelative);
  } else {
    promptPath = resolve(configDir, systemPromptFile);
  }
  let chatIndex = 0;
  if (input.scope === 'group') {
    if (input.chatId === undefined) {
      throw new AdminQueryError('invalid_body', 'chat is required for the group scope', 400);
    }
    const chat = resolveChatConfig(loaded.config, orm, { hostKind: 'telegram', hostChatId: input.chatId });
    if (chat === undefined) {
      throw new AdminQueryError('chat_unconfigured', 'The requested chat is not configured', 404);
    }
    configuredChatId = BigInt(chat.id);
    chatId = configuredChatId;
    current = chat.instructions;
    const fileChats = loaded.fileConfig.telegram?.chats ?? [];
    chatIndex = fileChats.findIndex((entry) => entry.id === chat.id);
    if (chatIndex < 0) {
      // `resolveChatConfig` found this chat in the same loaded configuration.
      throw new AdminQueryError('chat_unconfigured', 'The requested chat is not configured', 404);
    }
    const fileChat = fileChats[chatIndex];
    if (fileChat !== undefined && fileChat.instructions_file !== undefined) {
      // The global creation state does not carry over to an existing group file.
      creationRelative = undefined;
      promptPath = resolve(configDir, fileChat.instructions_file);
    } else {
      // Creating the group prompt: a conventional path next to the config file.
      // An existing file there is refused rather than clobbered.
      creationRelative = `prompts/chat-${chat.id}.md`;
      promptPath = join(configDir, creationRelative);
    }
  }
  if (creationRelative !== undefined && stripHtmlComments(content).length === 0) {
    throw new AdminQueryError('prompt_empty', 'This chat has no group prompt; provide content to create one', 400);
  }
  if (hashPromptContent(current) !== input.expectedHash) {
    throw new AdminQueryError(
      'prompt_conflict',
      'The prompt file changed since it was read; reload the prompt and try again',
      409,
    );
  }
  const latest = latestPromptVersion(orm, input.scope, chatId);
  if (current === content) {
    return { kind: 'unchanged', latest };
  }
  const agentPromptChanged = stripHtmlComments(current) !== stripHtmlComments(content);
  if (creationRelative !== undefined) {
    if (await fileExists(promptPath)) {
      throw new AdminQueryError(
        'prompt_file_exists',
        `A file already exists at ${creationRelative}; reference it in the configuration or remove it first`,
        409,
      );
    }
    await mkdir(dirname(promptPath), { recursive: true, mode: 0o700 }).catch(() => undefined);
  } else {
    await assertPromptWritable(promptPath);
  }
  await writePromptFile(promptPath, content);
  const recorded = recordPromptVersion(
    orm,
    input.scope,
    chatId,
    content,
    input.source,
    input.note,
    input.username,
    now,
  );
  const version = recorded ?? latest;
  if (version === undefined) {
    // Deduplication always has a previous version to point at.
    throw new Error('Deduplicated prompt version without a previous version');
  }
  // Applying the config re-reads the prompt files, publishes the new prompt for
  // the next invocation, and rebuilds the affected Conversation Contexts.
  const apply: ConfigApplyResult =
    creationRelative === undefined
      ? await reloader.reloadFromFile()
      : await reloader.writeAndApply(
          [
            input.scope === 'global'
              ? { path: ['agent', 'system_prompt_file'], value: creationRelative }
              : { path: ['telegram', 'chats', chatIndex, 'instructions_file'], value: creationRelative },
          ],
          await reloader.revision(),
        );
  if (!apply.ok) {
    return { kind: 'apply_failed', version, code: apply.code, message: apply.message };
  }
  // A comment-only edit still moves the config hash, but the running
  // invocations keep a byte-identical agent prompt, so none is affected.
  const affectedRunning = agentPromptChanged
    ? affectedRunningInvocations(orm, apply.status.activeHash, input.scope, configuredChatId).length
    : 0;
  return { kind: 'saved', version, result: apply, affectedRunning, agentPromptChanged };
}

/** Restores one recorded version by writing its content back as a new version. */
export async function restorePromptVersion(
  orm: Orm,
  reloader: ConfigController,
  versionId: bigint,
  input: { readonly expectedHash: string; readonly note: string | undefined; readonly username: string },
  now = new Date(),
): Promise<PromptSaveResult> {
  const version = getPromptVersion(orm, versionId);
  if (version === undefined) {
    throw new AdminQueryError('version_not_found', 'The prompt version does not exist', 404);
  }
  // The table CHECK keeps scope to the two literals; narrow it for the input.
  if (version.scope !== 'global' && version.scope !== 'group') {
    throw new AdminQueryError('prompt_invalid', 'The prompt version has an unknown scope', 422);
  }
  return await savePromptVersion(
    orm,
    reloader,
    {
      scope: version.scope,
      chatId: version.scope === 'group' ? version.chatId : undefined,
      content: version.content,
      note: input.note ?? `Restored from version ${version.seq}`,
      source: 'rollback',
      expectedHash: input.expectedHash,
      username: input.username,
    },
    now,
  );
}

/** The same validation boundary the replay override and the prompt files share. */
function validatePromptContent(content: string, scope: PromptScope): string {
  try {
    return preparePromptOverride(content, scope);
  } catch (error) {
    if (error instanceof PromptOverrideError) {
      if (error.code === 'replay_prompt_too_large') {
        throw new AdminQueryError('prompt_too_large', error.message, 413);
      }
      if (error.code === 'replay_prompt_empty') {
        throw new AdminQueryError('prompt_empty', error.message, 400);
      }
      throw new AdminQueryError('prompt_invalid', error.message, 400);
    }
    throw error;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function assertPromptWritable(promptPath: string): Promise<void> {
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(promptPath);
  } catch (error) {
    throw new AdminQueryError('prompt_write_failed', `Cannot read the prompt file: ${messageOf(error)}`, 500);
  }
  if (info.isSymbolicLink()) {
    // The rename below would replace the link itself with a regular file,
    // silently detaching the prompt file the operator thinks they edit.
    throw new AdminQueryError('prompt_symlink', `The prompt file must not be a symbolic link: ${promptPath}`, 409);
  }
}

async function writePromptFile(promptPath: string, content: string): Promise<void> {
  const temporary = join(
    dirname(promptPath),
    `.${basename(promptPath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, promptPath);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw new AdminQueryError('prompt_write_failed', `Cannot write the prompt file: ${messageOf(error)}`, 500);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
