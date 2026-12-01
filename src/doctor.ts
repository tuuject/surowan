import { mkdir, mkdtemp, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  type Api,
  type AssistantMessage,
  type Context,
  getSupportedThinkingLevels,
  type Model,
  type Models,
  type ModelThinkingLevel,
  type ThinkingLevel,
} from '@earendil-works/pi-ai';
import Database from 'better-sqlite3';
import { Bot } from 'grammy';
import sharp from 'sharp';
import Type from 'typebox';
import { assertConfigPermissions, loadConfig } from './adapters/local-monolith/config/index.ts';
import { SqliteStore } from './adapters/local-monolith/database.ts';
import { BUNDLED_MANUAL_DIR, bundledManualSpace, FileSystemDocSpaces } from './adapters/local-monolith/doc-spaces.ts';
import { resolveConversation } from './adapters/local-monolith/runtime/support.ts';
import { probeDoctorDecisionGate } from './doctor-decisions.ts';
import { BUNDLED_SYSTEM_RESOURCES_DIR, FileSystemResources } from './adapters/local-monolith/system-resources.ts';
import { resolveTelegramTokenSource } from './adapters/local-monolith/telegram/connection-token.ts';
import { grammyTelegramTransport } from './adapters/local-monolith/telegram/grammy-transport.ts';
import { createTelegramHost } from './adapters/local-monolith/telegram/host.ts';
import { awaitServerAttempts } from './capabilities/mcp/availability.ts';
import { McpManager } from './capabilities/mcp/index.ts';
import { TelegramMediaClient } from './adapters/local-monolith/telegram/media.ts';
import { createLottieCommand } from './capabilities/media/image.ts';
import { MediaService } from './capabilities/media/index.ts';
import { AgentRuntime } from './orchestration/agent-runtime/index.ts';
import { KeyedSemaphore } from './platform/concurrency.ts';
import { configuredModel, type McpServerConfig, type ProviderConfig, type RawConfig } from './platform/config/index.ts';
import { HOST_KINDS } from './platform/im-host/identity.ts';
import { unwiredImHost } from './platform/im-host/index.ts';
import { previewContext } from './platform/invocation-context.ts';
import { keychainPath, migrateKeychain } from './platform/keychain.ts';
import { renderOperatorPrompt } from './platform/agent-prompt.ts';
import type { PromptTemplateValues } from './platform/prompt-template.ts';
import { buildModelRegistry, configuredAgentModels, modelsForChats } from './platform/providers.ts';
import { RuntimeConfigurationStore } from './platform/runtime-config.ts';
import { SecretStore } from './platform/secrets.ts';
import { pickEnv, spawnProcess } from './platform/subprocess.ts';
import { BUILTIN_PLUGINS } from './plugins/builtin.ts';
import { loadPlugins } from './plugins/plugin.ts';

export async function runDoctor(configPath: string, outputAgentPrompt = false): Promise<void> {
  const loaded = await loadConfig(configPath);
  await assertConfigPermissions(loaded.configPath);
  // Diagnosing the real dependencies includes resolving secrets, so the one-time
  // keychain format migration runs here too.
  await migrateKeychain(keychainPath(loaded.configPath));
  const secrets = new SecretStore(keychainPath(loaded.configPath));
  try {
    await runDoctorChecks(loaded.config, loaded.hash, secrets, outputAgentPrompt);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(secrets.redact(message));
  }
}
export function renderDoctorAgentPrompt(config: RawConfig): string {
  const provider = config.agent.provider ?? 'unconfigured';
  const model = config.agent.model ?? 'unconfigured';
  const nickname = configuredModel(config, provider, model)?.nickname;
  const values: PromptTemplateValues = {
    agent: { provider, model, ...(nickname === undefined ? {} : { nickname }) },
    vision: { provider: config.vision.provider ?? 'unconfigured', model: config.vision.model ?? 'unconfigured' },
    timezone: config.timezone,
  };
  return renderOperatorPrompt(config.agent.system_prompt, values);
}
async function runDoctorChecks(
  config: RawConfig,
  configHash: string,
  secrets: SecretStore,
  outputAgentPrompt: boolean,
): Promise<void> {
  const telegram = await resolveDoctorTelegram(config, secrets);
  const decisionGate = await probeDoctorDecisionGate(config, secrets);
  await resolveAllSecrets(config.providers, config.mcp?.servers ?? [], secrets);
  const registry = await buildModelRegistry(config, null, secrets);
  const configStore = new RuntimeConfigurationStore({ config, hash: configHash, ...registry });
  await mkdir(config.data_dir, { recursive: true, mode: 0o700 });
  await mkdir(dirname(config.paths.database), { recursive: true, mode: 0o700 });
  await mkdir(config.paths.media_cache, { recursive: true, mode: 0o700 });
  await mkdir(config.paths.backups, { recursive: true, mode: 0o700 });
  const dataDirectory = await stat(config.data_dir);
  if (!dataDirectory.isDirectory()) {
    throw new Error(`Data path is not a directory: ${config.data_dir}`);
  }
  if (process.platform !== 'win32' && (dataDirectory.mode & 0o077) !== 0) {
    throw new Error('Data directory must not grant group or other permissions');
  }
  const filesystem = await statfs(config.data_dir);
  if (filesystem.bavail * filesystem.bsize < 100 * 1024 * 1024) {
    throw new Error('Data filesystem has less than 100 MiB available');
  }
  verifyFtsTrigram();
  await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } })
    .png()
    .toBuffer();
  await runDependency(['ffmpeg', '-version']);
  await runDependency(['ffprobe', '-version']);
  await verifyLottie(config.data_dir);
  // The manual ships inside the runtime source tree; a missing pack means the
  // build skipped scripts/manual-prepare.ts and the document tools are inert.
  const docSpaces = await FileSystemDocSpaces.load([bundledManualSpace(BUNDLED_MANUAL_DIR)]);
  if (docSpaces.missing.length > 0) {
    throw new Error(`Bundled user manual is missing from ${BUNDLED_MANUAL_DIR}; run pnpm run manual:prepare`);
  }

  const store = await SqliteStore.open(config);
  let mcp: McpManager | undefined;
  try {
    // Every configured provider gets a connectivity probe; one with no
    // text-capable model (a vision-only alias) is skipped rather than failing
    // the run, since the vision probe below covers it.
    for (const alias of Object.keys(config.providers)) {
      const model = registry.models.getModels(alias).find((candidate) => candidate.input.includes('text'));
      if (model === undefined) {
        continue;
      }
      await completeDoctorCall(
        store,
        registry.models,
        model,
        {
          systemPrompt: 'This is a connectivity probe. Return a short plain-text acknowledgement.',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply OK.' }], timestamp: Date.now() }],
        },
        doctorReasoning(model, 'low'),
      );
    }
    const probeSchema = Type.Object({}, { additionalProperties: false });
    const agentModels = configuredAgentModels(config, registry.models);
    for (const { model, thinkingLevel } of agentModels) {
      const agentResponse = await completeDoctorCall(
        store,
        registry.models,
        model,
        {
          systemPrompt: 'Call doctor_probe exactly once with an empty object. Do not answer with text.',
          messages: [
            { role: 'user', content: [{ type: 'text', text: 'Run the required probe.' }], timestamp: Date.now() },
          ],
          tools: [
            {
              name: 'doctor_probe',
              description: 'A no-side-effect doctor probe',
              parameters: probeSchema,
            },
          ],
        },
        doctorReasoning(model, thinkingLevel),
      );
      if (!agentResponse.content.some((entry) => entry.type === 'toolCall' && entry.name === 'doctor_probe')) {
        throw new Error(`Agent model ${model.provider}/${model.id} did not produce the required strict Tool Call`);
      }
    }
    // Without a vision model there is nothing to probe; the output reports it.
    const visionModel = registry.visionModel;
    if (visionModel !== undefined) {
      const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } })
        .png()
        .toBuffer();
      await completeDoctorCall(
        store,
        registry.models,
        visionModel,
        {
          systemPrompt: 'Describe the image in one word.',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Describe this image.' },
                { type: 'image', data: pixel.toString('base64'), mimeType: 'image/png' },
              ],
              timestamp: Date.now(),
            },
          ],
        },
        doctorReasoning(visionModel, config.vision.thinking_level ?? 'off'),
      );
    }

    // Telegram is optional. Without a token the service would run with the
    // Telegram host disabled, so the doctor skips only the Telegram network
    // probe and still validates the provider, vision (above) and MCP surface.
    const telegramBot = telegram.kind === 'token' ? { bot: new Bot(telegram.token), token: telegram.token } : undefined;
    const me = telegramBot === undefined ? undefined : await telegramBot.bot.api.getMe();
    const modelGate = new KeyedSemaphore();
    const media =
      telegramBot === undefined
        ? undefined
        : new MediaService({
            store,
            configStore,
            secrets,
            downloaders: { telegram: new TelegramMediaClient(telegramBot.bot.api, telegramBot.token) },
            modelGate,
          });
    const manager = new McpManager(store, config, secrets);
    mcp = manager;
    const runtime = new AgentRuntime({
      store,
      configStore,
      secrets,
      hosts:
        telegramBot === undefined
          ? { telegram: unwiredImHost('telegram', 'Telegram is disabled') }
          : {
              telegram: createTelegramHost({
                transport: grammyTelegramTransport(telegramBot.bot.api),
                sendRate: () => ({
                  sendsPerWindow: config.agent.rate_limits.sends_per_window,
                  windowSeconds: config.agent.rate_limits.window_seconds,
                }),
              }),
            },
      conversation: (target) => resolveConversation(store, target),
      bot:
        me === undefined
          ? { id: 0n, displayName: '', username: null }
          : {
              id: BigInt(me.id),
              displayName: [me.first_name, me.last_name].filter((part) => part !== undefined).join(' '),
              username: me.username ?? null,
            },
      modelGate,
      systemResources: await FileSystemResources.load(
        BUNDLED_SYSTEM_RESOURCES_DIR,
        loadPlugins(BUILTIN_PLUGINS).skillDirectories,
      ),
      ...(media === undefined
        ? {}
        : { directImageLoader: (context, signal) => media.loadDirectImages(context.directImages, signal) }),
      additionalTools: (context, deadline, _capabilities, config) => [
        ...manager.createTools(context, deadline, config),
      ],
      mcpSkills: (context, config) => manager.createSkillSource(context, config),
    });
    // The base registry (no MCP tools) must fit every configured model, even
    // ones no Telegram Chat uses: Playground work runs on those too. Each host
    // is checked with its own preview — the built-ins it measures against are
    // host-specific.
    for (const { model } of agentModels) {
      for (const host of HOST_KINDS) {
        runtime.validateAdditionalTools(previewContext(host), [], model);
      }
    }
    manager.setRegistryValidator((mcpTools, chatIds, host) => {
      // Each Chat gets its own tool set, so the models checked here are the ones
      // those Chats can actually run on.
      const chatModels = modelsForChats(
        config,
        agentModels.map((entry) => entry.model),
        chatIds,
        host,
      );
      for (const model of chatModels) {
        runtime.validateAdditionalTools(previewContext(host), mcpTools, model);
      }
    });
    // Every configured server is probed (start() does not wait for any), and
    // an unreachable one is a warning in the report — it would only degrade at
    // runtime — never a failed doctor run.
    await manager.start();
    const mcpServers = await awaitServerAttempts(manager);
    const unreachableMcp = mcpServers.filter((server) => server.state !== 'ready');
    console.log(
      JSON.stringify({
        status: 'ok',
        runtime: process.version,
        fts5_trigram: true,
        sharp: true,
        ffmpeg: true,
        ffprobe: true,
        lottie: true,
        manual_documents: docSpaces.summaries[0]?.documents ?? 0,
        providers: Object.keys(config.providers).length,
        vision: visionModel === undefined ? null : `${visionModel.provider}/${visionModel.id}`,
        mcp_servers: mcpServers.length,
        mcp_unavailable: unreachableMcp.map((server) => `${server.alias}:${server.error_code ?? 'unreachable'}`),
        telegram_status: me === undefined ? 'disabled' : 'connected',
        telegram_bot_id: me === undefined ? null : String(me.id),
        decision_gate: decisionGate,
        config_hash: configHash,
        ...(outputAgentPrompt ? { agent_prompt: renderDoctorAgentPrompt(config) } : {}),
      }),
    );
  } finally {
    await mcp?.stop();
    store.close();
  }
}

/**
 * The probe still reasons when the agent runs with `off`: at `low` where the
 * model offers it, otherwise at the weakest level it does offer.
 */
function doctorReasoning(model: Model<Api>, level: ModelThinkingLevel): ThinkingLevel | undefined {
  if (!model.reasoning) {
    return undefined;
  }
  if (level !== 'off') {
    return level;
  }
  const levels = getSupportedThinkingLevels(model).filter(
    (candidate): candidate is ThinkingLevel => candidate !== 'off',
  );
  return levels.includes('low') ? 'low' : levels[0];
}

async function completeDoctorCall(
  store: SqliteStore,
  models: Models,
  model: Model<Api>,
  context: Context,
  reasoning: ThinkingLevel | undefined,
): Promise<AssistantMessage> {
  const startedAt = performance.now();
  const now = new Date().toISOString();
  const created = store.db
    .prepare(
      "INSERT INTO model_calls(invocation_id, media_analysis_id, role, provider, model, attempt, state, created_at) VALUES (NULL, NULL, 'doctor', ?, ?, 1, 'pending', ?)",
    )
    .run(model.provider, model.id, now);
  const callId = BigInt(created.lastInsertRowid);
  try {
    const response = await models.completeSimple(model, context, {
      ...(reasoning === undefined ? {} : { reasoning }),
      signal: AbortSignal.timeout(30_000),
      maxTokens: Math.min(128, model.maxTokens),
      maxRetries: 0,
      maxRetryDelayMs: 0,
    });
    const usage = response.usage;
    const state = response.stopReason === 'error' || response.stopReason === 'aborted' ? 'error' : 'success';
    store.db
      .prepare(
        'UPDATE model_calls SET state = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?, total_tokens = ?, cost = ?, duration_ms = ?, error_code = ?, finished_at = ? WHERE id = ?',
      )
      .run(
        state,
        BigInt(usage.input),
        BigInt(usage.output),
        BigInt(usage.cacheRead),
        BigInt(usage.cacheWrite),
        BigInt(usage.totalTokens),
        usage.cost.total,
        BigInt(Math.max(0, Math.round(performance.now() - startedAt))),
        state === 'success' ? null : 'doctor_model_error',
        new Date().toISOString(),
        callId,
      );
    if (state === 'error') {
      throw new Error(`Doctor model probe failed for ${model.provider}/${model.id}`);
    }
    return response;
  } catch (error) {
    store.db
      .prepare(
        "UPDATE model_calls SET state = 'error', error_code = 'doctor_model_error', duration_ms = ?, finished_at = ? WHERE id = ? AND state = 'pending'",
      )
      .run(BigInt(Math.max(0, Math.round(performance.now() - startedAt))), new Date().toISOString(), callId);
    throw error;
  }
}

/**
 * What the doctor should probe for Telegram.
 *
 * `disabled` is a working deployment: no `telegram` section, or a section with
 * no token. An unreadable SecretRef is a configuration error, never a silent
 * "disabled", so the doctor fails instead of reporting a healthy run without
 * the bot the operator meant to connect.
 */
export type DoctorTelegramSource = { readonly kind: 'disabled' } | { readonly kind: 'token'; readonly token: string };

export async function resolveDoctorTelegram(config: RawConfig, secrets: SecretStore): Promise<DoctorTelegramSource> {
  const source = await resolveTelegramTokenSource(config, secrets);
  switch (source.kind) {
    case 'disabled':
      return { kind: 'disabled' };
    case 'unreadable':
      throw new Error(`Telegram token cannot be read: ${source.message}`);
    case 'token':
      return { kind: 'token', token: source.token };
  }
}

async function resolveAllSecrets(
  providers: Readonly<Record<string, ProviderConfig>>,
  servers: readonly McpServerConfig[],
  secrets: SecretStore,
): Promise<void> {
  for (const provider of Object.values(providers)) {
    await secrets.resolve(provider.api_key);
    if (provider.kind === 'custom') {
      for (const reference of Object.values(provider.headers ?? {})) {
        await secrets.resolve(reference);
      }
    }
  }
  for (const server of servers) {
    const references = server.transport === 'stdio' ? (server.env ?? {}) : (server.headers ?? {});
    for (const reference of Object.values(references)) {
      await secrets.resolve(reference);
    }
  }
}

function verifyFtsTrigram(): void {
  const database = new Database(':memory:');
  database.defaultSafeIntegers(true);
  try {
    database.exec("CREATE VIRTUAL TABLE probe USING fts5(value, tokenize='trigram');");
    database.prepare('INSERT INTO probe(value) VALUES (?)').run('telegram sticker');
    const result = database
      .prepare<[], { count: bigint }>("SELECT COUNT(*) AS count FROM probe WHERE probe MATCH 'stick'")
      .get();
    if (result?.count !== 1n) {
      throw new Error('SQLite FTS5 trigram probe returned an invalid result');
    }
  } finally {
    database.close();
  }
}

async function verifyLottie(dataDir: string): Promise<void> {
  const directory = await mkdtemp(join(dataDir, 'doctor-lottie-'));
  try {
    const input = join(directory, 'fixture.tgs');
    const output = join(directory, 'fixture.svg');
    const fixture = JSON.stringify({
      v: '5.7.4',
      fr: 30,
      ip: 0,
      op: 1,
      w: 1,
      h: 1,
      nm: 'doctor',
      ddd: 0,
      assets: [],
      layers: [],
    });
    await writeFile(input, gzipSync(fixture));
    await runDependency(createLottieCommand([input, output]));
    const rendered = await sharp(output).png().toBuffer({ resolveWithObject: true });
    if (rendered.info.format !== 'png') {
      throw new Error('lottie_convert.py did not produce a renderable SVG');
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function runDependency(argv: readonly string[]): Promise<void> {
  const processHandle = spawnProcess(argv, { env: pickEnv(DEPENDENCY_ENV_NAMES), stdout: 'ignore' });
  const timeout = setTimeout(() => processHandle.kill(), 10_000);
  try {
    const exitCode = await processHandle.exited;
    if (exitCode !== 0) {
      throw new Error(`${argv[0] ?? 'Dependency'} probe failed with exit code ${exitCode}`);
    }
  } finally {
    clearTimeout(timeout);
  }
}

const DEPENDENCY_ENV_NAMES =
  process.platform === 'win32'
    ? ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
    : ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR'];
