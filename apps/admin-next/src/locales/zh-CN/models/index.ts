/**
 * Mirrors `en/models/` key for key, split by topic the way English is; the
 * composed annotation below fails the build on drift.
 */
import type { Catalog } from '../../catalog.ts';
import type { models as modelsEn } from '../../en/models/index.ts';

import { compat, drafts, edit, picker, shared } from './catalog.ts';
import { connection, headers, wizard } from './connection.ts';
import { developer } from './developer.ts';
import { feedback, match, source, switchConfirm, validation } from './notes.ts';
import { page, restart } from './page.ts';
import { apiFormat, kind, modality, roles, toolModel } from './roles.ts';
import { settings } from './settings.ts';

export const models: Catalog<typeof modelsEn> = {
  models: {
    page,
    restart,
    roles,
    kind,
    apiFormat,
    modality,
    toolModel,
    headers,
    connection,
    wizard,
    picker,
    drafts,
    edit,
    compat,
    shared,
    feedback,
    match,
    source,
    switchConfirm,
    validation,
  },
  settings,
  developer,
};
