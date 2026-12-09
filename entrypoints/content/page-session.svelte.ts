/* eslint-disable svelte/prefer-svelte-reactivity -- Only the indicator's scalar state is reactive. */
import { allowsAutoLanguage } from '../../lib/auto/policy';
import { mount, unmount } from 'svelte';
import { browser, type Browser } from 'wxt/browser';
import { ContentScriptContext } from 'wxt/utils/content-script-context';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { detectLanguage, failureText, sameLanguage } from '../../lib/i18n';
import {
  replacement,
  trackTextWrites,
  type TextEdit,
} from '../../lib/dom/render-replacement';
import { splitSegment } from '../../lib/dom/split-segment';
import {
  renderBilingual,
  styleShadowTranslation,
} from '../../lib/dom/render-bilingual';
import {
  insideControl,
  segmentRegion,
  walkSegments,
  type Segment,
} from '../../lib/dom/segmenter';
import {
  parsePageTranslation,
  serialize,
  type Serialized,
} from '../../lib/dom/serialize';
import {
  pagePortName,
  type ContentCommand,
  type DisplayMode,
  type PageContext,
  type PageRequest,
  type PageResponse,
  type PageState,
  type PageStatus,
} from '../../lib/messaging/protocol';
import {
  needsProviderSettings,
  type ProviderFailure,
} from '../../lib/providers/errors';
import Indicator from './Indicator.svelte';
import indicatorCss from './indicator.css?inline';
import type { Spend } from '../../lib/usage/accounting';

type Start = Extract<ContentCommand, { type: 'start' }>;
type Item = {
  segment: Segment;
  parts?: Chunk[];
  removed?: boolean;
  node?: HTMLElement;
};
type Result = Extract<PageResponse, { type: 'segment' }>;
type Chunk = {
  item: Item;
  segment: Segment;
  source: Serialized;
  entry: Entry;
};
type Entry = {
  id: string;
  src: string;
  hash: string;
  chunks: Set<Chunk>;
  status: 'queued' | 'sent' | 'error' | 'done';
  result?: Result;
};

function visible(element: Element) {
  return element.checkVisibility({
    contentVisibilityAuto: true,
    checkOpacity: true,
    checkVisibilityCSS: true,
  });
}

function sourceHash(source: string) {
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++)
    hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

function inViewport(first: Node, last: Node, bottom: number) {
  const range = document.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  const rect = range.getBoundingClientRect();
  return rect.bottom > 0 && rect.top < bottom;
}

function pageLang() {
  try {
    return new Intl.Locale(document.documentElement.lang).baseName;
  } catch {
    return '';
  }
}

export function createPageSession(settings: Start) {
  // The entrypoint's WXT context is replaced even when a repeated injection does no work.
  const ctx = new ContentScriptContext('mnt-page-session', {
    noScriptStartedPostMessage: true,
  });
  const target = settings.target;
  const page: PageContext = {
    site: location.hostname,
    title: document.title.slice(0, 2000),
    description:
      document
        .querySelector('meta[name="description" i]')
        ?.getAttribute('content')
        ?.slice(0, 2000) ?? '',
  };
  let port: Browser.runtime.Port | undefined;
  let disposed = false;
  let scanning = true;
  let enabled = false;
  let autoPending = settings.autoKnownLangs !== undefined;
  let status = $state<PageStatus>('detecting');
  let mode = settings.mode;
  let skipped = $state(0);
  let total = $state(0);
  let done = $state(0);
  let hidden = $state(false);
  let failure = $state<ProviderFailure>();
  let warning = $state(settings.warning);
  let cost = $state<Spend>();
  const settling = new Set<string>();
  let disconnected = false;
  let reopen = 0;
  let flushTimer = 0;
  let hideTimer = 0;
  let visibilityTimer = 0;
  let idle = 0;
  let frame = 0;
  let resizeFrame = 0;
  let sample = '';
  let serial = 0;
  const ids = new Map<string, Entry>();
  const duplicates = new Map<string, Entry>();
  const blocks = new Map<Element, Item[]>();
  const waiting = new Map<Element, Item[]>();
  const intersecting = new Set<Element>();
  const queued = new Set<Entry>();
  const writes = new Set<Item>();
  const textWrites = trackTextWrites();
  const shadowObservers = new Map<ShadowRoot, MutationObserver>();
  const dirty = new Set<Element | ShadowRoot>();
  const changedText = new Set<Text>();
  let mutationTimer = 0;
  const walker = walkSegments(document, document.body, observeShadow);

  function getState(): PageState {
    return status === 'original' || autoPending
      ? { status: 'original' }
      : {
          status,
          target,
          mode,
          total,
          translated: done,
          ...(failure && { error: failure.code }),
        };
  }

  function post(message: PageRequest) {
    try {
      port?.postMessage(message);
    } catch {
      port?.disconnect();
    }
  }

  function setStatus(next: PageStatus) {
    if (status === next) return;
    status = next;
    hidden = false;
    clearTimeout(hideTimer);
    if (next === 'done' && !skipped)
      hideTimer = window.setTimeout(() => {
        hidden = true;
      }, 3500);
    post({ type: 'state', state: getState() });
  }

  function update() {
    if (failure) setStatus('error');
    else if (enabled)
      setStatus(
        scanning || done + skipped < total || writes.size || settling.size
          ? 'translating'
          : 'done',
      );
  }

  function draw(item: Item) {
    if (
      !item.parts?.every(
        ({ entry }) => entry.result || entry.status === 'error',
      )
    )
      return;
    writes.add(item);
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function removeDrawing(item: Item) {
    item.node?.remove();
    item.node = undefined;
    for (const { node } of item.segment.pieces)
      if (node instanceof Text) textWrites.restore(node);
  }

  function render(item: Item) {
    const { block, pieces } = item.segment;
    const first = pieces[0]!.node;
    if (
      !first.isConnected ||
      pieces.some(
        ({ node }) => !node.isConnected || changedText.has(node as Text),
      )
    )
      return;
    const chunks = item.parts!;
    if (!chunks.some(({ entry }) => entry.result)) return;
    const replace = mode === 'replace' || insideControl(block);
    const root = first.getRootNode();
    const container =
      root instanceof ShadowRoot && block === root.host ? root : block;
    const edits = new Map<Text, TextEdit[]>();
    const oldNode = item.node?.parentNode === container ? item.node : undefined;
    let translation: HTMLElement | undefined;
    for (const { segment, source, entry } of chunks) {
      const result = entry.result;
      const parts = parsePageTranslation(source.src, result?.dst ?? source.src);
      if (!parts) continue;
      if (replace) {
        if (!result) continue;
        for (const edit of replacement(segment.pieces, source, parts)) {
          const list = edits.get(edit.node) ?? [];
          list.push(edit);
          edits.set(edit.node, list);
        }
      } else {
        const node = renderBilingual(
          document,
          source,
          parts,
          target,
          settings.style,
          result?.plain,
        );
        if (translation) {
          translation.append(...node.childNodes);
          if (result?.plain) translation.dataset.mntPlain = '';
        } else translation = node;
      }
    }
    for (const [node, list] of edits) {
      let value = textWrites.original(node);
      for (const { start, end, value: text } of list.toReversed())
        value = value.slice(0, start) + text + value.slice(end);
      textWrites.write(node, value);
    }
    if (!translation) return;
    if (root instanceof ShadowRoot)
      styleShadowTranslation(translation, settings.style);
    const next =
      oldNode ??
      blocks
        .get(block)
        ?.find(
          (other) =>
            other.node?.parentNode === container &&
            Boolean(
              first.compareDocumentPosition(other.segment.pieces[0]!.node) &
              Node.DOCUMENT_POSITION_FOLLOWING,
            ),
        )?.node;
    container.insertBefore(translation, next ?? null);
    oldNode?.remove();
    item.node = translation;
  }

  function paint() {
    frame = 0;
    const until = performance.now() + 12;
    for (const item of writes) {
      if (performance.now() >= until) break;
      writes.delete(item);
      if (!item.removed) render(item);
    }
    if (writes.size) frame = requestAnimationFrame(paint);
    update();
  }

  function setMode(next: DisplayMode) {
    if (mode === next || disposed) return;
    mode = next;
    for (const items of blocks.values()) {
      for (const item of items) {
        if (insideControl(item.segment.block)) continue;
        removeDrawing(item);
        draw(item);
      }
    }
    post({ type: 'state', state: getState() });
  }

  function receive(message: PageResponse) {
    if (message.type === 'fatal') {
      failure = { code: message.code, message: message.message };
      for (const entry of ids.values())
        if (entry.status !== 'done' && entry.status !== 'error') {
          skipped += entry.chunks.size;
          entry.status = 'error';
        }
      queued.clear();
    } else if (message.type === 'usage') {
      cost = {
        usd: (cost?.usd ?? 0) + message.spend.usd,
        tokens: (cost?.tokens ?? 0) + message.spend.tokens,
        unknownTokens: (cost?.unknownTokens ?? 0) + message.spend.unknownTokens,
        estimated: Boolean(cost?.estimated || message.spend.estimated),
      };
    } else if (message.type === 'settled') {
      for (const id of message.ids) settling.delete(id);
    } else if (message.type === 'segment' || message.type === 'segmentError') {
      const entry = ids.get(message.id);
      if (entry?.status !== 'sent') return;
      if (message.type === 'segment') {
        if (message.cached && !cost)
          cost = { usd: 0, tokens: 0, unknownTokens: 0, estimated: false };
        if (!message.cached) settling.add(message.id);
        entry.status = 'done';
        entry.result = message;
        done += entry.chunks.size;
      } else {
        entry.status = 'error';
        skipped += entry.chunks.size;
      }
      for (const { item } of entry.chunks) draw(item);
      post({ type: 'state', state: getState() });
    }
    update();
  }

  function connect() {
    if (disposed || port) return;
    const connection = browser.runtime.connect({ name: pagePortName });
    port = connection;
    disconnected = false;
    connection.onMessage.addListener(receive);
    connection.onDisconnect.addListener(() => {
      if (port !== connection || disposed) return;
      port = undefined;
      settling.clear();
      update();
      disconnected = true;
      for (const entry of ids.values()) {
        if (entry.status !== 'sent') continue;
        entry.status = 'queued';
        queued.add(entry);
      }
      reopen = window.setTimeout(connect, 250);
    });
    post({ type: 'state', state: getState() });
    scheduleFlush();
  }

  const heartbeat = window.setInterval(() => post({ type: 'ping' }), 20_000);

  function scheduleFlush() {
    if (!flushTimer && queued.size && !disconnected)
      flushTimer = window.setTimeout(flush, 50);
  }

  function flush() {
    flushTimer = 0;
    if (!port || !queued.size) return;
    const entries = [...queued].sort(
      (left, right) => Number(left.id) - Number(right.id),
    );
    queued.clear();
    for (const entry of entries) entry.status = 'sent';
    post({
      type: 'translate',
      target,
      context: page,
      force: settings.force,
      segments: entries.map(({ id, src, hash }) => ({ id, src, hash })),
    });
  }

  function enqueue(item: Item, segment: Segment, source: Serialized) {
    segment = {
      ...segment,
      pieces: segment.pieces.map((piece) =>
        piece.node instanceof Text
          ? { ...piece, end: piece.end ?? piece.node.length }
          : piece,
      ),
    };
    const { src } = source;
    let entry = duplicates.get(src);
    if (!entry) {
      const id = String(++serial);
      entry = {
        id,
        src,
        hash: sourceHash(src),
        chunks: new Set(),
        status: 'queued',
      };
      duplicates.set(src, entry);
      ids.set(id, entry);
      queued.add(entry);
    }
    const chunk = { item, segment, source, entry };
    entry.chunks.add(chunk);
    total++;
    if (entry.result) done++;
    if (entry.status === 'error') skipped++;
    return chunk;
  }

  function removeItem(item: Item, cancelled: string[]) {
    item.removed = true;
    writes.delete(item);
    removeDrawing(item);
    for (const chunk of item.parts ?? []) {
      const { entry } = chunk;
      entry.chunks.delete(chunk);
      total--;
      if (entry.result) done--;
      else if (entry.status === 'error' && skipped > 0) skipped--;
      if (entry.chunks.size) continue;
      if (entry.status === 'sent') cancelled.push(entry.id);
      ids.delete(entry.id);
      if (!entry.result) duplicates.delete(entry.src);
      queued.delete(entry);
    }
  }

  function nearViewport() {
    visibilityTimer = 0;
    if (!enabled || failure) return;
    const until = performance.now() + 20;
    let retryVisibility = false;
    for (const block of intersecting) {
      if (performance.now() >= until) {
        retryVisibility = true;
        break;
      }
      const items = waiting.get(block);
      if (!items) continue;
      if (!visible(block)) {
        retryVisibility = true;
        continue;
      }
      const checkRun = block.getBoundingClientRect().height > innerHeight;
      const pending = [];
      for (const item of items) {
        if (performance.now() >= until) {
          pending.push(item);
          continue;
        }
        if (
          item.segment.pieces.some(({ node }) => changedText.has(node as Text))
        ) {
          pending.push(item);
          continue;
        }
        const pieces = item.segment.pieces.filter(({ node }) => {
          if (!node.isConnected) return false;
          const element =
            node.nodeType === Node.ELEMENT_NODE
              ? (node as Element)
              : (node.parentElement ?? (node.getRootNode() as ShadowRoot).host);
          return element !== null && (element === block || visible(element));
        });
        const first = pieces[0]?.node;
        const last = pieces.at(-1)?.node;
        if (
          !first ||
          !last ||
          !pieces.some(
            ({ node }) =>
              node.nodeType === Node.TEXT_NODE &&
              /\p{L}/u.test((node as Text).data),
          ) ||
          (checkRun && !inViewport(first, last, innerHeight * 2))
        ) {
          pending.push(item);
          continue;
        }
        const segment = { block, pieces };
        const source = serialize(segment);
        item.parts = splitSegment(segment, source.src.length).map((part) =>
          enqueue(item, part, part === segment ? source : serialize(part)),
        );
        draw(item);
      }
      if (pending.length) {
        waiting.set(block, pending);
        retryVisibility = true;
      } else {
        waiting.delete(block);
        observer.unobserve(block);
        intersecting.delete(block);
      }
    }
    if (retryVisibility) visibilityTimer = window.setTimeout(nearViewport, 250);
    scheduleFlush();
    update();
  }

  const observe = () =>
    new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) intersecting.add(entry.target);
          else intersecting.delete(entry.target);
        }
        if (!visibilityTimer) nearViewport();
      },
      { rootMargin: `0px 0px ${window.innerHeight}px 0px` },
    );
  let observer = observe();

  function resize() {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      observer.disconnect();
      intersecting.clear();
      observer = observe();
      for (const block of waiting.keys()) observer.observe(block);
    });
  }

  function discover(segment: Segment) {
    const { block } = segment;
    const item: Item = { segment };
    const list = blocks.get(block);
    if (list) list.push(item);
    else blocks.set(block, [item]);
    const rest = waiting.get(block);
    if (rest) rest.push(item);
    else {
      waiting.set(block, [item]);
      observer.observe(block);
    }
    if (!detecting && sample.length < 2048 && visible(block)) {
      const rect = block.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < window.innerHeight) {
        for (const { node } of segment.pieces) {
          if (
            node.nodeType === Node.TEXT_NODE &&
            node.parentElement &&
            visible(node.parentElement) &&
            (rect.height <= innerHeight || inViewport(node, node, innerHeight))
          )
            sample += ' ' + (node as Text).data.slice(0, 2048 - sample.length);
          if (sample.length >= 2048) break;
        }
      }
    }
  }

  function mutations(records: MutationRecord[]) {
    for (const record of records) {
      const node = record.target;
      if (record.type === 'characterData' && node instanceof Text) {
        if (textWrites.isOwn(node)) continue;
      } else if (
        [...record.addedNodes, ...record.removedNodes].every(
          (child) =>
            child instanceof Element && child.matches('mnt-t,mnt-indicator'),
        )
      )
        continue;
      const region = segmentRegion(node);
      if (!region) continue;
      if (record.type === 'characterData' && node instanceof Text)
        changedText.add(node);
      dirty.add(region);
    }
    if (!mutationTimer && dirty.size)
      mutationTimer = window.setTimeout(refresh, 100);
  }

  const mutationOptions = {
    subtree: true,
    childList: true,
    characterData: true,
  };
  const documentObserver = new MutationObserver(mutations);

  function observeShadow(root: ShadowRoot) {
    if (shadowObservers.has(root)) return;
    const observer = new MutationObserver(mutations);
    observer.observe(root, mutationOptions);
    shadowObservers.set(root, observer);
  }

  function refresh() {
    mutationTimer = 0;
    if (scanning) {
      mutationTimer = window.setTimeout(refresh, 100);
      return;
    }

    const regions = [...dirty].filter((region) => {
      if (!region.isConnected) return false;
      for (let parent = region.parentNode; parent; parent = parent.parentNode) {
        if (
          (parent instanceof Element || parent instanceof ShadowRoot) &&
          dirty.has(parent)
        )
          return false;
      }
      return true;
    });
    const candidates = new Map<Node, Segment>();
    for (const region of regions) {
      for (const segment of walkSegments(
        document,
        region,
        observeShadow,
        textWrites.original,
      ))
        if (segment) candidates.set(segment.pieces[0]!.node, segment);
    }

    const cancelled: string[] = [];
    for (const [block, items] of blocks) {
      const survivors = items.filter((item) => {
        const { pieces } = item.segment;
        const first = pieces[0]!.node;
        const candidate = candidates.get(first);
        const affected =
          candidate ||
          regions.some(
            (region) =>
              region.contains(first) ||
              (region instanceof Element && region.contains(block)) ||
              (region instanceof ShadowRoot &&
                first.getRootNode() === region &&
                block === region.host),
          );
        const valid =
          candidate?.block === block &&
          candidate.pieces.length === pieces.length &&
          pieces.every(({ node, wrappers }, index) => {
            const next = candidate.pieces[index]!;
            return (
              node === next.node &&
              !changedText.has(node as Text) &&
              wrappers.length === next.wrappers.length &&
              wrappers.every((el, i) => el === next.wrappers[i])
            );
          });
        if (valid) candidates.delete(first);
        if (
          block.isConnected &&
          pieces.every(({ node }) => node.isConnected) &&
          (!affected || valid)
        )
          return true;
        removeItem(item, cancelled);
        return false;
      });
      if (survivors.length) blocks.set(block, survivors);
      else blocks.delete(block);
      const waitingItems = waiting.get(block)?.filter((item) => !item.removed);
      if (waitingItems?.length) waiting.set(block, waitingItems);
      else if (waiting.delete(block)) {
        observer.unobserve(block);
        intersecting.delete(block);
      }
    }

    for (const [root, observer] of shadowObservers) {
      if (root.host.isConnected) continue;
      observer.disconnect();
      shadowObservers.delete(root);
    }
    if (cancelled.length) post({ type: 'cancel', ids: cancelled });
    dirty.clear();
    changedText.clear();
    for (const segment of candidates.values()) discover(segment);
    update();
  }

  function startRequests() {
    clearTimeout(visibilityTimer);
    enabled = true;
    nearViewport();
    update();
  }

  async function detect() {
    const detected = await detectLanguage(
      sample,
      settings.autoKnownLangs !== undefined,
    );
    if (disposed || warning) return;
    if (settings.autoKnownLangs) {
      if (!allowsAutoLanguage(detected, target, settings.autoKnownLangs)) {
        restore();
        return;
      }
      autoPending = false;
      connect();
      void showIndicator().catch(() => {});
      page.lang = detected;
    } else {
      page.lang = detected || pageLang();
    }
    if (!settings.force && sameLanguage(page.lang, target))
      setStatus('sameLanguage');
    else startRequests();
  }

  function discoverChunk(deadline: IdleDeadline) {
    const until = performance.now() + 20;
    do {
      const next = walker.next();
      if (next.done) {
        scanning = false;
        if (status === 'detecting' && !detecting) {
          detecting = true;
          void detect();
        }
        update();
        return;
      }
      if (next.value) discover(next.value);
    } while (
      performance.now() < until &&
      (deadline.didTimeout || deadline.timeRemaining() > 2)
    );
    if (!detecting && sample.length >= 512) {
      detecting = true;
      void detect();
    }
    idle = requestIdleCallback(discoverChunk, { timeout: 100 });
  }
  let detecting = false;

  function retry() {
    failure = undefined;
    skipped = 0;
    const previous = port;
    port = undefined;
    previous?.disconnect();
    clearTimeout(reopen);
    for (const entry of ids.values()) {
      if (entry.status === 'done') continue;
      entry.status = 'queued';
      queued.add(entry);
    }
    connect();
    clearTimeout(visibilityTimer);
    nearViewport();
    update();
  }

  function restore() {
    if (disposed) return;
    post({ type: 'state', state: { status: 'original' } });
    status = 'original';
    disposed = true;
    port?.disconnect();
    clearTimeout(reopen);
    clearTimeout(flushTimer);
    clearTimeout(hideTimer);
    clearTimeout(visibilityTimer);
    clearInterval(heartbeat);
    cancelIdleCallback(idle);
    cancelAnimationFrame(frame);
    cancelAnimationFrame(resizeFrame);
    observer.disconnect();
    window.removeEventListener('resize', resize);
    window.removeEventListener('pagehide', restore);
    clearTimeout(mutationTimer);
    documentObserver.disconnect();
    for (const observer of shadowObservers.values()) observer.disconnect();
    for (const items of blocks.values())
      for (const item of items) removeDrawing(item);
    ctx.abort();
  }

  async function showIndicator() {
    const ui = await createShadowRootUi(ctx, {
      name: 'mnt-indicator',
      anchor: 'body',
      position: 'inline',
      inheritStyles: true,
      onMount: (container) =>
        mount(Indicator, {
          target: container,
          props: {
            get status() {
              return status;
            },
            get warning() {
              return warning;
            },
            get cost() {
              return cost;
            },
            confirm: () => {
              warning = undefined;
              void detect();
            },
            get total() {
              return total;
            },
            get done() {
              return done;
            },
            get error() {
              return failure ? failureText(failure) : '';
            },
            get hidden() {
              return (
                !warning &&
                (hidden ||
                  (!settings.indicator &&
                    status !== 'sameLanguage' &&
                    status !== 'error'))
              );
            },
            get options() {
              return failure && needsProviderSettings(failure)
                ? () => {
                    void browser.runtime.sendMessage({
                      type: 'openPageOptions',
                    });
                  }
                : undefined;
            },
            get skipped() {
              return skipped;
            },
            restore,
            retry,
            force: startRequests,
          },
        }),
      onRemove: (component) => {
        if (component) void unmount(component);
      },
    });
    if (disposed) return;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(indicatorCss.replaceAll(':root', ':host'));
    ui.shadow.adoptedStyleSheets = [sheet];
    ui.mount();
  }

  ctx.onInvalidated(restore);
  if (!autoPending) connect();
  documentObserver.observe(document, mutationOptions);
  window.addEventListener('resize', resize);
  window.addEventListener('pagehide', restore, { once: true });
  idle = requestIdleCallback(discoverChunk, { timeout: 100 });
  if (!autoPending) void showIndicator().catch(() => {});
  return { getState, restore, setMode };
}
