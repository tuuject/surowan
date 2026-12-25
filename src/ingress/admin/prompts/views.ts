import { AdminQueryError } from '../../../store/admin-query/common.ts';
import {
  getPromptVersion,
  listPromptVersions,
  PROMPT_VERSIONS_RETAINED,
  type PromptScope,
  type PromptVersionRecord,
} from '../../../store/prompt-versions.ts';
import type { Orm } from '../../../store/store.ts';
import { unifiedPromptDiff } from './diff.ts';

export function promptVersionView(row: PromptVersionRecord) {
  return {
    id: row.id.toString(),
    scope: row.scope,
    chat_id: row.scope === 'group' ? row.chatId.toString() : null,
    seq: row.seq.toString(),
    content_hash: row.contentHash,
    content_chars: row.content.length,
    source: row.source,
    note: row.note,
    created_by: row.createdBy,
    created_at: row.createdAt,
  };
}

export function promptVersionContentView(row: PromptVersionRecord) {
  return { ...promptVersionView(row), content: row.content };
}

export function promptVersionsView(orm: Orm, scope: PromptScope, chatId: bigint) {
  const items = listPromptVersions(orm, scope, chatId).map(promptVersionView);
  return {
    scope,
    chat_id: scope === 'group' ? chatId.toString() : null,
    retained: Number(PROMPT_VERSIONS_RETAINED),
    current: items.at(0) ?? null,
    items,
  };
}

export function promptDiffView(orm: Orm, fromId: bigint, toId: bigint) {
  const from = getPromptVersion(orm, fromId);
  if (from === undefined) {
    throw new AdminQueryError('version_not_found', 'The from version does not exist', 404);
  }
  const to = getPromptVersion(orm, toId);
  if (to === undefined) {
    throw new AdminQueryError('version_not_found', 'The to version does not exist', 404);
  }
  if (from.scope !== to.scope || from.chatId !== to.chatId) {
    throw new AdminQueryError('diff_scope_mismatch', 'The two versions belong to different prompt scopes', 400);
  }
  return {
    from: promptVersionView(from),
    to: promptVersionView(to),
    hunks: unifiedPromptDiff(from.content, to.content),
  };
}
