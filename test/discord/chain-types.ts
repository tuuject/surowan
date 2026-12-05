/**
 * The shape of the assembled Discord chain; `openChain` in `chain-fixtures.ts`
 * builds it.
 */
import type { FauxProviderHandle } from '@earendil-works/pi-ai';
import type { GatewayInteractionCreateDispatchData, GatewayMessageCreateDispatchData } from 'discord-api-types/v10';
import type { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import type { DiscordIngestion } from '../../src/ingress/discord-ingestion/index.ts';
import type { BotCommandService } from '../../src/orchestration/bot-commands/index.ts';
import type { createCoreRuntime } from '../../src/orchestration/runtime.ts';
import type { ImHost } from '../../src/platform/im-host/index.ts';
import type { chainMedia } from './chain-media.ts';
import type { ConnectionFixture, FakeGateway } from './connection-fixtures.ts';
import type { FakeCdn } from './media-fakes.ts';
import type { FakeDiscordRest } from './rest-fakes.ts';

export interface Chain extends ConnectionFixture {
  readonly faux: FauxProviderHandle;
  readonly rest: FakeDiscordRest;
  /** The CDN behind the REST fake: what the media downloader and the avatar reader fetch from. */
  readonly cdn: FakeCdn;
  /** The real media service, reading Discord rows through the real downloader over the fake CDN. */
  readonly media: ReturnType<typeof chainMedia>['media'];
  /** The downloader the media service and the admin reader share. */
  readonly downloader: ReturnType<typeof chainMedia>['downloader'];
  readonly host: ImHost;
  readonly ingestion: DiscordIngestion;
  readonly core: ReturnType<typeof createCoreRuntime>;
  readonly gateway: FakeGateway;
  readonly commands: BotCommandService;
  readonly reloader: ConfigReloader;
  /** Delivers `INTERACTION_CREATE` and waits until the bot has finished answering it. */
  interact(interaction: GatewayInteractionCreateDispatchData): Promise<void>;
  /** Delivers `INTERACTION_CREATE` and waits only until it is acknowledged; the command behind it may still run. */
  acknowledge(interaction: GatewayInteractionCreateDispatchData): Promise<void>;
  /** Waits for every command already acknowledged to be answered. */
  settled(): Promise<void>;
  /** Delivers `MESSAGE_CREATE` through the Gateway and the connection's event queue. */
  create(message: GatewayMessageCreateDispatchData): Promise<void>;
  /** Delivers `MESSAGE_UPDATE` through the Gateway and the connection's event queue. */
  update(message: GatewayMessageCreateDispatchData): Promise<void>;
  /** Waits until every event delivered so far has been handled, and the commands behind them answered. */
  drain(): Promise<void>;
  /** Every time the handler asked the scheduler to look at new work. */
  readonly wakes: number[];
  /** Turns the due bucket(s) into invocations as the Scheduler would once the window (15 s) has passed. */
  due(from: Date, afterMs?: number): bigint[];
  /** Runs one invocation against scripted model responses and returns its outcome. */
  run(invocationId: bigint, responses: Parameters<FauxProviderHandle['setResponses']>[0]): Promise<unknown>;
  closeChain(): Promise<void>;
}
