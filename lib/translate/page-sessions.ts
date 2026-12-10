import { browser, type Browser } from 'wxt/browser';
import {
  isPageRequest,
  type PageContext,
  type PageResponse,
  type PageSegment,
  type PageState,
} from '../messaging/protocol';
import {
  parsePageTranslation,
  parseTranslation,
  decodeText,
  placeholderCounts,
  plainTranslation,
  escapeText,
} from '../dom/serialize';
import { createProvider } from '../providers';
import {
  normalizeError,
  needsProviderSettings,
  ProviderError,
  type ErrorCode,
} from '../providers/errors';
import type { TranslationProvider, Usage } from '../providers/types';
import { glossaryItem, settingsItem, withSettingsLock } from '../settings';
import type { GlossaryEntry, ProviderProfile } from '../settings/types';
import { secretsItem } from '../settings/secrets';
import { BatchParser } from './batch-parser';
import { pagePrompt } from './prompt';
import { inactivityTimeout, tabConcurrency } from './resilience';
import { translationCache, translationKey } from '../cache/translations';
import { charges, spend } from '../usage/accounting';
import { recordCharges, recordHits } from '../usage/storage';
import { weightedLength } from './tokens';
import { recordDiagnostic } from '../diagnostics';

type Segment = PageSegment & { cacheKey?: string };

// Local engines add thousands of their own instruction tokens to every
// request, so they get larger batches. API batches stay small to stream sooner.
const batchLimits = {
  first: { segments: 8, chars: 6_000 },
  api: { segments: 30, chars: 6_000 },
  local: { segments: 80, chars: 16_000 },
};

type Job = {
  segments: Segment[];
  retry: boolean;
  retriedInvalid?: boolean;
  recoveredFragments?: Map<string, string>;
  timeouts?: number;
  transientRetries?: number;
};

function splitOnMarkers(segment: Segment) {
  const slots = segment.src.split(/(<\/?g\d+>|<x\d+\/>|<x\d+>[^<>]*<\/x\d+>)/g);
  if (slots.length < 2) return;
  const fragments: { id: string; src: string }[] = [];
  const context = slots
    .map((src, index) => {
      if (index % 2 || !/\p{L}/u.test(decodeText(src))) return src;
      const id = String(index + 1);
      fragments.push({ id, src });
      return `<f id="${id}">${src}</f>`;
    })
    .join('');
  if (fragments.length) return { segment, slots, fragments, context };
}

type Session = {
  port: Browser.runtime.Port;
  controller: AbortController;
  queued: Segment[];
  retries: Job[];
  pending: Set<string>;
  first: boolean;
  profile?: ProviderProfile;
  provider?: TranslationProvider;
  context?: PageContext;
  target?: string;
  failed?: boolean;
  concurrency?: ReturnType<typeof tabConcurrency>;
  resumeTimer?: ReturnType<typeof setTimeout>;
  glossary?: GlossaryEntry[];
  privateWindow: boolean;
  configuration?: Promise<string>;
  connectingProvider?: Promise<TranslationProvider>;
  active: Map<AbortController, Set<string>>;
};

const maxTab = 3;
const maxTotal = 6;

function send(session: Session, response: PageResponse) {
  if (session.controller.signal.aborted) return;
  try {
    session.port.postMessage(response);
  } catch {
    session.controller.abort();
  }
}

function segmentError(session: Session, id: string, code: ErrorCode) {
  session.pending.delete(id);
  send(session, { type: 'segmentError', id, code, retryable: true });
}

function segmentResult(
  session: Session,
  id: string,
  dst: string,
  plain = false,
  cached = false,
) {
  session.pending.delete(id);
  send(session, { type: 'segment', id, dst, cached, plain });
}

function nextJob(session: Session): Job | undefined {
  const retry = session.retries.shift();
  if (retry) return retry;
  if (!session.queued.length) return;
  const limit = session.first
    ? batchLimits.first
    : session.profile?.kind === 'local'
      ? batchLimits.local
      : batchLimits.api;
  session.first = false;
  let count = 0;
  let chars = 0;
  for (const { src } of session.queued) {
    const size = weightedLength(src) + 24;
    if (count === limit.segments || (count && chars + size > limit.chars))
      break;
    count++;
    chars += size;
  }
  return { segments: session.queued.splice(0, count), retry: false };
}

async function translate(session: Session, job: Job) {
  const pending = new Map(
    job.segments
      .filter(({ id }) => session.pending.has(id))
      .map((segment) => [segment.id, segment]),
  );
  if (!pending.size) return;
  const request = new AbortController();
  session.active.set(request, new Set(pending.keys()));
  const timeout = inactivityTimeout(
    import.meta.env.MODE === 'e2e' && session.profile?.model === 'mock-timeout'
      ? 1000
      : undefined,
  );
  const signal = AbortSignal.any([
    session.controller.signal,
    request.signal,
    timeout.signal,
  ]);
  const parser = new BatchParser();
  let refusal = false;
  const profile = session.profile!;
  const segments = [...pending.values()];
  const fallback = job.retriedInvalid
    ? splitOnMarkers(segments[0]!)
    : undefined;
  const translatedFragments = new Map(job.recoveredFragments);
  const fragmentsToTranslate = fallback?.fragments.filter(
    ({ id }) => !translatedFragments.has(id),
  );
  const fragmentIds = new Set(fragmentsToTranslate?.map(({ id }) => id));
  const prompt = pagePrompt(
    fragmentsToTranslate ?? segments,
    session.context!,
    session.target!,
    session.glossary,
    fallback?.context,
  );
  prompt.onActivity = timeout.reset;
  const accepted: { segment: Segment; dst: string }[] = [];
  const delivered: string[] = [];
  let output = '';
  let completed = false;
  let usage: Usage | undefined;
  try {
    const localResults = [];
    for await (const event of session.provider!.stream(prompt, signal)) {
      signal.throwIfAborted();
      if (event.type === 'done') {
        completed = true;
        usage = event.usage;
        refusal = ['refusal', 'content_filter'].includes(event.stopReason);
        break;
      }
      timeout.reset();
      output += event.text;
      const results = [...parser.push(event.text)];
      if (session.profile?.kind === 'local') localResults.push(...results);
      else for (const result of results) accept(result);
    }
    if (!refusal) {
      for (const result of localResults) accept(result);
      if (fallback && session.pending.has(fallback.segment.id)) {
        const { segment, slots, fragments } = fallback;
        const complete = translatedFragments.size === fragments.length;
        if (!complete && !job.recoveredFragments) {
          pending.delete(segment.id);
          session.retries.push({
            ...job,
            recoveredFragments: translatedFragments,
          });
        } else if (translatedFragments.size) {
          const dst = slots
            .map((src, index) => {
              const text = translatedFragments.get(String(index + 1));
              if (text === undefined) return src;
              return (
                (src.match(/^\s*/)?.[0] ?? '') +
                escapeText(text) +
                (src.match(/\s*$/)?.[0] ?? '')
              );
            })
            .join('');
          pending.delete(segment.id);
          if (complete) accepted.push({ segment, dst });
          delivered.push(segment.id);
          segmentResult(session, segment.id, dst);
        }
      }
      session.concurrency!.succeeded();
    }

    function accept({ id, text }: { id: string; text: string }) {
      if (fallback) {
        const fragment = decodeText(text).trim();
        if (
          fragmentIds.has(id) &&
          /[\p{L}\p{N}]/u.test(fragment) &&
          parseTranslation(text, 0, 0) &&
          !translatedFragments.has(id)
        )
          translatedFragments.set(id, fragment);
        return;
      }
      const segment = pending.get(id);
      if (!segment || !session.pending.has(id)) return;
      pending.delete(id);
      if (text.trim() && parsePageTranslation(segment.src, text)) {
        accepted.push({ segment, dst: text });
        delivered.push(id);
        segmentResult(session, id, text);
      } else if (!job.retriedInvalid) {
        session.retries.push({
          segments: [segment],
          retry: true,
          retriedInvalid: true,
        });
      } else {
        const { groups, atoms } = placeholderCounts(segment.src);
        const plain = groups || atoms ? '' : plainTranslation(text);
        if (plain.trim()) {
          delivered.push(id);
          segmentResult(session, id, escapeText(plain), true);
        } else segmentError(session, id, 'bad_output');
      }
    }
  } catch (error) {
    if (error instanceof ProviderError && error.usage) {
      completed = true;
      usage = error.usage;
    }
    if (session.controller.signal.aborted || request.signal.aborted) return;
    const failure = timeout.signal.aborted
      ? new ProviderError('timeout')
      : normalizeError(error, signal);
    if (failure.code === 'aborted') return;
    refusal = failure.code === 'refusal';
    if (!refusal) {
      const remaining = [...pending.values()].filter(({ id }) =>
        session.pending.has(id),
      );
      const attempts = job.transientRetries ?? 0;
      const timeouts = job.timeouts ?? 0;
      if (needsProviderSettings(failure)) {
        session.failed = true;
        send(session, {
          type: 'fatal',
          code: failure.code,
          message: failure.message,
        });
        for (const active of session.active.keys()) active.abort();
        await recordDiagnostic(
          'page',
          profile.preset,
          failure,
          session.privateWindow,
        );
      } else if (failure.code === 'timeout' && timeouts < 1) {
        session.retries.push({
          ...job,
          segments: remaining,
          timeouts: timeouts + 1,
        });
      } else if (failure.code === 'too_long' && remaining.length > 1) {
        const mid = Math.ceil(remaining.length / 2);
        session.retries.push(
          { ...job, segments: remaining.slice(0, mid) },
          { ...job, segments: remaining.slice(mid) },
        );
      } else {
        if (failure.code === 'rate_limit')
          session.concurrency!.rateLimited(
            failure.retryAfterMs ?? 1000 * 2 ** attempts,
          );
        const limit = failure.code === 'network' ? 1 : 2;
        if (
          ['rate_limit', 'server', 'network'].includes(failure.code) &&
          attempts < limit
        ) {
          session.retries.push({
            ...job,
            segments: remaining,
            transientRetries: attempts + 1,
          });
        } else {
          for (const { id } of remaining)
            segmentError(session, id, failure.code);

          if (remaining.length)
            await recordDiagnostic(
              'page',
              profile.preset,
              failure,
              session.privateWindow,
            );
        }
      }
      return;
    }
  } finally {
    timeout.dispose();
    session.active.delete(request);
    if (completed || accepted.length) {
      const items = charges(profile, prompt, output, usage);
      const amount = spend(items);
      const sourceWeight = segments.reduce(
        (sum, { src }) => sum + weightedLength(src),
        0,
      );
      const values = new Map(
        accepted.flatMap(({ segment, dst }) =>
          segment.cacheKey
            ? [
                [
                  segment.cacheKey,
                  {
                    dst,
                    savedUsd:
                      (amount.usd * weightedLength(segment.src)) /
                      Math.max(1, sourceWeight),
                  },
                ] as const,
              ]
            : [],
        ),
      );
      if (values.size && !session.privateWindow)
        await withSettingsLock(async () => {
          const { cache } = await settingsItem.getValue();
          await translationCache.write(values, cache, false);
        }).catch(() => {});
      if (completed) {
        await recordCharges(profile, items).catch(() => {});
        send(session, { type: 'usage', spend: amount });
      }
    }
    if (delivered.length) send(session, { type: 'settled', ids: delivered });
  }

  const missing = [...pending.values()].filter(({ id }) =>
    session.pending.has(id),
  );
  if (!missing.length) return;
  if (job.retry) {
    for (const { id } of missing)
      segmentError(session, id, refusal ? 'refusal' : 'bad_output');
    return;
  }
  const size = refusal ? 1 : Math.max(1, Math.ceil(job.segments.length / 2));
  for (let i = 0; i < missing.length; i += size)
    session.retries.push({ segments: missing.slice(i, i + size), retry: true });
}

function engineSlot(profile: ProviderProfile) {
  return profile.kind === 'local' || profile.preset === 'ollama'
    ? profile.preset
    : undefined;
}

export function createPageSessions(
  updateState: (tabId: number, state: PageState) => void,
) {
  const sessions = new Map<number, Session>();
  const engineSlots = new Set<string>();
  const activeTabs = new Map<number, number>();
  let running = 0;

  function pump() {
    for (const [tabId, session] of sessions) {
      if (
        !session.provider ||
        session.controller.signal.aborted ||
        session.failed
      )
        continue;
      const profile = session.profile!;
      const engine = engineSlot(profile);
      clearTimeout(session.resumeTimer);
      const { limit, pause } = session.concurrency!;
      if (pause) {
        session.resumeTimer = setTimeout(pump, Math.min(pause, 2_147_483_647));
        continue;
      }
      while (
        running < maxTotal &&
        (activeTabs.get(tabId) ?? 0) < limit &&
        (!engine || !engineSlots.has(engine))
      ) {
        const job = nextJob(session);
        if (!job) break;
        running++;
        activeTabs.set(tabId, (activeTabs.get(tabId) ?? 0) + 1);
        if (engine) engineSlots.add(engine);
        void translate(session, job).finally(() => {
          running--;
          const active = (activeTabs.get(tabId) ?? 1) - 1;
          if (active) activeTabs.set(tabId, active);
          else activeTabs.delete(tabId);
          if (engine) engineSlots.delete(engine);
          pump();
        });
      }
    }
  }

  function close(tabId: number) {
    const session = sessions.get(tabId);
    if (!session) return;
    clearTimeout(session.resumeTimer);
    sessions.delete(tabId);
    session.controller.abort();
    session.port.disconnect();
    pump();
  }

  async function configure(session: Session) {
    const { profile, key, glossary } = await withSettingsLock(async () => {
      const settings = await settingsItem.getValue();
      const profile = settings.profiles.find(
        ({ id }) => id === settings.pageProfileId,
      );
      const secrets = await secretsItem.getValue();
      return {
        profile,
        key: profile ? (secrets[profile.id] ?? '') : '',
        glossary: await glossaryItem.getValue(),
      };
    });
    session.controller.signal.throwIfAborted();
    if (!profile?.model) throw new ProviderError('bad_output');
    session.profile = profile;
    session.glossary = glossary;
    session.concurrency = tabConcurrency(
      Math.max(1, Math.min(maxTab, profile.params.maxConcurrency ?? maxTab)),
    );
    return key;
  }

  async function enqueue(
    session: Session,
    segments: PageSegment[],
    force: boolean,
  ) {
    const fresh = segments.filter(({ id }) => {
      if (session.pending.has(id)) return false;
      session.pending.add(id);
      return true;
    });
    if (!fresh.length) return;
    try {
      const key = await (session.configuration ??= configure(session));
      const { cache: options } = await settingsItem.getValue();
      const keyed = await Promise.all(
        fresh.map(async (segment): Promise<Segment> => ({
          ...segment,
          cacheKey: options.enabled
            ? await translationKey(
                'page',
                session.profile!,
                session.target!,
                segment.src,
                session.glossary,
              )
            : undefined,
        })),
      );
      const hits = await translationCache
        .read(
          keyed.flatMap(({ cacheKey }) => (cacheKey ? [cacheKey] : [])),
          options,
          session.privateWindow,
          force,
        )
        .catch(() => new Map<string, never>());
      session.controller.signal.throwIfAborted();
      let hitCount = 0;
      let savedUsd = 0;
      for (const segment of keyed) {
        if (!session.pending.has(segment.id)) continue;
        const hit = segment.cacheKey ? hits.get(segment.cacheKey) : undefined;
        if (hit) {
          segmentResult(session, segment.id, hit.dst, false, true);
          hitCount++;
          savedUsd += hit.savedUsd;
        } else session.queued.push(segment);
      }
      void recordHits(hitCount, savedUsd, session.privateWindow).catch(
        () => {},
      );
      if (!session.queued.length) return;
      session.provider ??= await (session.connectingProvider ??= createProvider(
        session.profile!,
        key,
      ));
      pump();
    } catch (error) {
      if (session.failed || session.controller.signal.aborted) return;
      const failure = normalizeError(error, session.controller.signal);
      const { code, message } = failure;
      session.failed = true;
      send(session, { type: 'fatal', code, message });
      await recordDiagnostic(
        'page',
        session.profile?.preset,
        failure,
        session.privateWindow,
      );
    }
  }

  function connect(port: Browser.runtime.Port) {
    const { tab, frameId, url, id } = port.sender ?? {};
    if (
      tab?.id === undefined ||
      frameId !== 0 ||
      id !== browser.runtime.id ||
      !url
    ) {
      port.disconnect();
      return;
    }
    const tabId = tab.id;
    close(tabId);
    const session: Session = {
      port,
      controller: new AbortController(),
      queued: [],
      retries: [],
      pending: new Set(),
      first: true,
      privateWindow: tab.incognito,
      active: new Map(),
    };
    sessions.set(tabId, session);
    port.onDisconnect.addListener(() => {
      if (sessions.get(tabId) === session) close(tabId);
    });
    port.onMessage.addListener((message: unknown) => {
      if (session.controller.signal.aborted || !isPageRequest(message)) return;
      if (message.type === 'state') {
        updateState(tabId, message.state);
      } else if (message.type === 'cancel') {
        for (const id of message.ids) session.pending.delete(id);
        session.queued = session.queued.filter(({ id }) =>
          session.pending.has(id),
        );
        for (const [request, ids] of session.active)
          if (![...ids].some((id) => session.pending.has(id))) request.abort();
        pump();
      } else if (message.type === 'translate') {
        if (session.failed) return;
        try {
          const target = new Intl.Locale(message.target).baseName;
          if (session.target && target !== session.target) return;
          session.target = target;
        } catch {
          send(session, {
            type: 'fatal',
            code: 'bad_output',
            message: 'bad_output',
          });
          return;
        }
        session.context ??= message.context;
        void enqueue(session, message.segments, message.force === true);
      }
    });
  }

  return { connect, close };
}
