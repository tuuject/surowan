/**
 * `/api/telegram`: the Telegram connection state and the fields the panel owns
 * in the `telegram` section — its Bot Token, the bucket timing and whether other
 * bots' messages are processed. The handler is the one both hosts' connection
 * pages share (`host-connection.ts`).
 */
import Compile from 'typebox/compile';
import { ConfigSchema } from '../../platform/config/schema.ts';
import { createHostConnectionAdminHandler, type HostConnectionAdminDeps } from './host-connection.ts';

export type TelegramAdminDeps = HostConnectionAdminDeps;

const telegramFields = ConfigSchema.properties.telegram.properties;

export function createTelegramAdminHandler(deps: TelegramAdminDeps) {
  return createHostConnectionAdminHandler(
    {
      section: 'telegram',
      label: 'Telegram',
      sectionPresentKey: 'telegram_section_present',
      keychainName: 'telegram',
      bucketFields: {
        bucket_window_seconds: { validator: Compile(telegramFields.bucket_window_seconds) },
        bucket_max_seconds: { validator: Compile(telegramFields.bucket_max_seconds) },
        bucket_bump_seconds: { validator: Compile(telegramFields.bucket_bump_seconds), absent: 0 },
      },
    },
    deps,
  );
}
