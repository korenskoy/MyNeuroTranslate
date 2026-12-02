import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readlink,
  rename,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ProviderError, normalizeError } from '../lib/providers/errors.ts';
import type { EngineInfo, NativeTranslation } from '../lib/messaging/native.ts';
import type { ModelInfo, Usage } from '../lib/providers/types.ts';
import type { ClientRequest } from './codex-protocol/ClientRequest';
import type { InitializeResponse } from './codex-protocol/InitializeResponse';
import type { ServerNotification } from './codex-protocol/ServerNotification';
import type { GetAccountResponse } from './codex-protocol/v2/GetAccountResponse';
import type { ModelListResponse } from './codex-protocol/v2/ModelListResponse';
import type { ThreadStartResponse } from './codex-protocol/v2/ThreadStartResponse';
import type { Turn } from './codex-protocol/v2/Turn';
import type { TurnStartResponse } from './codex-protocol/v2/TurnStartResponse';
import { launch, processEnv, untilAborted } from './process.ts';

const disabledFeatures = [
  'shell_tool',
  'unified_exec',
  'unified_exec_tty',
  'shell_snapshot',
  'apps',
  'browser_use',
  'browser_use_external',
  'browser_use_full_cdp_access',
  'browser_annotation_api',
  'computer_use',
  'in_app_browser',
  'in_app_local_automation',
  'image_generation',
  'view_image',
  'plugins',
  'plugin_sharing',
  'remote_plugin',
  'hooks',
  'multi_agent',
  'multi_agent_v2',
  'multi_agent_v2_dynamic_tools',
  'runtime_agent_instances',
  'code_mode_host',
  'tool_suggest',
  'sleep_tool',
  'goals',
  'workspace_dependencies',
  'collaboration_modes',
  'apply_patch_freeform',
  'apply_patch_streaming_events',
  'tool_call_mcp_elicitation',
  'skill_mcp_dependency_install',
  'skill_search',
  'auth_elicitation',
  'prediction_preserve_parent_tools',
  'incremental_tools',
  'incremental_tools_legacy',
  'incremental_tools_legacy_gcp',
  'worktrees',
  'tool_search_always_defer_mcp_tools',
  'default_mode_request_user_input',
  'request_permissions_tool',
  'memories',
  'remote_control',
];
const textItems = new Set([
  'userMessage',
  'agentMessage',
  'reasoning',
  'contextCompaction',
]);
const exec = promisify(execFile);
type RpcRequest<T = ClientRequest> = T extends ClientRequest
  ? Omit<T, 'id'>
  : never;

function turnError(turn: Turn) {
  if (turn.status === 'interrupted') return new ProviderError('aborted');
  const info = turn.error?.codexErrorInfo;
  if (info === 'contextWindowExceeded') return new ProviderError('too_long');
  if (info === 'usageLimitExceeded' || info === 'rateLimitExceeded')
    return new ProviderError('rate_limit');
  if (info === 'misalignmentPolicyViolation')
    return new ProviderError('refusal');
  if (info && typeof info === 'object') {
    for (const detail of Object.values(info)) {
      if (detail && typeof detail === 'object' && 'httpStatusCode' in detail) {
        const error = normalizeError({ status: detail.httpStatusCode });
        return error.code === 'auth' ? new ProviderError('engine_auth') : error;
      }
    }
  }
  return new ProviderError('server');
}

export class Codex {
  private server?: ReturnType<typeof launch>;
  private startup?: Promise<EngineInfo>;
  private seq = 0;
  private pending = new Map<
    number,
    ReturnType<typeof Promise.withResolvers<unknown>>
  >();
  private event?: (frame: ServerNotification) => void;
  private tool?: () => void;
  private readonly lifetime = new AbortController();
  private readonly options: {
    file: string;
    dir: string;
    home: string;
    authHome: string;
    version: string;
  };

  constructor(options: Codex['options']) {
    this.options = options;
  }

  close() {
    this.lifetime.abort(new ProviderError('aborted'));
    this.server?.stop();
    return this.server?.closed;
  }

  private async start(): Promise<EngineInfo> {
    const { file, dir, home, authHome, version } = this.options;
    await mkdir(home, { recursive: true, mode: 0o700 });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const cwd = await mkdtemp(join(dir, 'cwd-'));
    const config = join(cwd, 'config.toml');
    await writeFile(
      config,
      [
        'web_search = "disabled"',
        'approval_policy = "never"',
        'sandbox_mode = "read-only"',
        'cli_auth_credentials_store = "file"',
        'project_doc_max_bytes = 0',
        '[analytics]',
        'enabled = false',
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    await rename(config, join(home, 'config.toml'));
    const auth = join(home, 'auth.json');
    const target = join(authHome, 'auth.json');
    if ((await readlink(auth).catch(() => '')) !== target) {
      const link = join(cwd, 'auth.json');
      await symlink(target, link);
      await rename(link, auth);
    }
    const env = { ...processEnv(cwd), CODEX_HOME: home, RUST_LOG: 'off' };
    const features = await exec(file, ['features', 'list'], {
      cwd,
      env,
      timeout: 5_000,
      signal: this.lifetime.signal,
    }).catch((error: NodeJS.ErrnoException) => {
      throw error.code === 'ENOENT'
        ? new ProviderError('engine_missing')
        : error;
    });
    const known = new Set(
      features.stdout.split('\n').map((line) => line.trim().split(/\s+/)[0]),
    );
    const flags = disabledFeatures
      .filter((feature) => known.has(feature))
      .flatMap((feature) => ['--disable', feature]);
    this.lifetime.signal.throwIfAborted();
    const server = launch(file, ['app-server', ...flags], cwd, env);
    this.server = server;
    server.lines.on('line', (line) => {
      if (this.server !== server) return;
      try {
        const frame = JSON.parse(line);
        if (frame.method) {
          if (frame.id !== undefined) {
            if (/(?:^item\/|approval|elicitation)/i.test(frame.method))
              this.tool?.();
            else
              server.child.stdin.write(
                JSON.stringify({
                  id: frame.id,
                  error: { code: -32601, message: 'Unavailable' },
                }) + '\n',
              );
          } else this.event?.(frame);
        } else {
          const pending = this.pending.get(frame.id);
          if (frame.error) pending?.reject(new ProviderError('server'));
          else pending?.resolve(frame.result);
        }
      } catch {
        server.stop();
      }
    });
    try {
      const initialized = await this.rpc<InitializeResponse>({
        method: 'initialize',
        params: {
          clientInfo: { name: 'myneurotranslate', title: null, version },
          capabilities: { experimentalApi: true, requestAttestation: false },
        },
      });
      server.child.stdin.write('{"method":"initialized"}\n');
      const account = await this.rpc<GetAccountResponse>({
        method: 'account/read',
        params: { refreshToken: false },
      });
      const models: ModelInfo[] = [];
      let cursor: string | null = null;
      do {
        const response: ModelListResponse = await this.rpc<ModelListResponse>({
          method: 'model/list',
          params: { cursor, limit: 100 },
        });
        for (const model of response.data) {
          models.push({
            id: model.model,
            name: model.displayName,
            variants: model.supportedReasoningEfforts.map(
              ({ reasoningEffort }) => reasoningEffort,
            ),
          });
        }
        cursor = response.nextCursor;
      } while (cursor);
      return {
        found: true,
        authorized: account.account?.type === 'chatgpt',
        models,
        version:
          initialized.userAgent
            .match(/(?:^|\/)\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0]
            .replace(/^\//, '') ?? initialized.userAgent,
      };
    } catch (error) {
      server.stop();
      throw error;
    }
  }

  info() {
    if (this.server?.signal.aborted) {
      this.server = undefined;
      this.startup = undefined;
    }
    if (!this.startup) {
      const startup = this.start().catch((error) => {
        if (this.startup === startup) this.startup = undefined;
        throw error;
      });
      this.startup = startup;
    }
    return this.startup;
  }

  private async rpc<T>(request: RpcRequest): Promise<T> {
    const server = this.server;
    if (!server) throw new ProviderError('server');
    const signal = AbortSignal.any([
      server.signal,
      AbortSignal.timeout(10_000),
    ]);
    signal.throwIfAborted();
    const id = ++this.seq;
    const result = Promise.withResolvers<unknown>();
    this.pending.set(id, result);
    try {
      server.child.stdin.write(JSON.stringify({ ...request, id }) + '\n');
      return (await untilAborted(result.promise, signal)) as T;
    } catch (error) {
      if (signal.aborted) server.stop();
      throw error;
    } finally {
      this.pending.delete(id);
    }
  }

  async translate(
    request: NativeTranslation,
    delta: (text: string) => void,
    signal: AbortSignal,
  ): Promise<Usage> {
    const info = await this.info();
    if (!info.authorized) throw new ProviderError('engine_auth');
    signal.throwIfAborted();
    const server = this.server!;
    const { thread } = await this.rpc<ThreadStartResponse>({
      method: 'thread/start',
      params: {
        model: request.model,
        cwd: server.cwd,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        baseInstructions: request.system,
        ephemeral: true,
        dynamicTools: [],
      },
    });
    const complete = Promise.withResolvers<Turn>();
    const unsafe = new AbortController();
    let usage: Usage = {
      inputTokens: 0,
      outputTokens: 0,
      billing: 'subscription',
    };
    let hasText = false;
    let turnId: string | undefined;
    this.tool = () => {
      unsafe.abort(new ProviderError('engine_tool_call'));
      server.stop();
    };
    this.event = (frame) => {
      if (!('threadId' in frame.params) || frame.params.threadId !== thread.id)
        return;
      if (frame.method === 'turn/started') turnId = frame.params.turn.id;
      if (
        frame.method === 'item/started' ||
        frame.method === 'item/completed'
      ) {
        if (
          !textItems.has(frame.params.item.type) ||
          (frame.params.item.type === 'agentMessage' &&
            frame.params.item.questions?.length)
        )
          this.tool?.();
      }
      if (
        frame.method === 'item/agentMessage/delta' &&
        !signal.aborted &&
        !unsafe.signal.aborted
      ) {
        hasText ||= Boolean(frame.params.delta.trim());
        delta(frame.params.delta);
      }
      if (frame.method === 'thread/tokenUsage/updated') {
        const {
          inputTokens,
          outputTokens,
          cachedInputTokens,
          cacheWriteInputTokens,
        } = frame.params.tokenUsage.total;
        usage = {
          ...usage,
          inputTokens,
          outputTokens,
          cacheReadInputTokens: cachedInputTokens,
          cacheCreationInputTokens: cacheWriteInputTokens,
        };
      }
      if (frame.method === 'turn/completed')
        complete.resolve(frame.params.turn);
    };
    try {
      signal.throwIfAborted();
      const started = await this.rpc<TurnStartResponse>({
        method: 'turn/start',
        params: {
          threadId: thread.id,
          input: [{ type: 'text', text: request.user, text_elements: [] }],
          effort: request.effort,
          collaborationMode: {
            mode: 'default',
            settings: {
              model: request.model,
              reasoning_effort: request.effort ?? null,
              developer_instructions: '',
            },
          },
        },
      });
      turnId = started.turn.id;
      const turn = await untilAborted(
        complete.promise,
        AbortSignal.any([unsafe.signal, signal, server.signal]),
      );
      if (turn.status !== 'completed') throw turnError(turn);
      if (!hasText) throw new ProviderError('bad_output');
      return usage;
    } catch (error) {
      if (unsafe.signal.aborted) throw unsafe.signal.reason;
      if (signal.aborted && turnId && !server.signal.aborted) {
        try {
          await this.rpc({
            method: 'turn/interrupt',
            params: { threadId: thread.id, turnId },
          });
          await untilAborted(
            complete.promise,
            AbortSignal.any([server.signal, AbortSignal.timeout(2_000)]),
          );
        } catch {
          server.stop();
        }
      }
      throw error;
    } finally {
      this.event = undefined;
      this.tool = undefined;
      if (!server.signal.aborted) {
        await this.rpc({
          method: 'thread/unsubscribe',
          params: { threadId: thread.id },
        }).catch(() => server.stop());
      }
      if (server.signal.aborted) await server.closed;
    }
  }
}
