import { openDB, type DBSchema } from 'idb';
import type { ProviderProfile, Settings } from '../settings/types';
import { matchingGlossary, PROMPT_VERSION } from '../translate/prompt';

const encoder = new TextEncoder();
const dayMs = 86_400_000;
export const bytesPerMb = 1024 ** 2;
type CacheOptions = Settings['cache'];
type CacheValue = { dst: string; savedUsd: number };
type CacheEntry = CacheValue & {
  key: string;
  created: number;
  used: number;
  size: number;
};
interface CacheDB extends DBSchema {
  translations: { key: string; value: CacheEntry; indexes: { used: number } };
  stats: { key: 'totals'; value: { count: number; bytes: number } };
}
const empty = { count: 0, bytes: 0 };

async function hash(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export async function translationKey(
  kind: 'page' | 'text',
  profile: ProviderProfile,
  target: string,
  src: string,
  glossary: Parameters<typeof matchingGlossary>[1] = [],
) {
  const entries = matchingGlossary([{ src }], glossary, target).map(
    ({ term, translation, targetLang, caseSensitive }) => [
      term,
      translation,
      targetLang,
      caseSensitive,
    ],
  );
  return hash(
    JSON.stringify([
      PROMPT_VERSION[kind],
      kind,
      profile.preset,
      profile.baseUrl,
      profile.model,
      profile.params.effort,
      profile.params.reasoningEffort,
      profile.params.localEffort,
      target,
      await hash(JSON.stringify(entries)),
      src.replace(/\r\n?/g, '\n').normalize('NFC'),
    ]),
  );
}

export function createTranslationCache(name = 'translation-cache') {
  const connect = () =>
    openDB<CacheDB>(name, 1, {
      upgrade(db) {
        db.createObjectStore('translations', { keyPath: 'key' }).createIndex(
          'used',
          'used',
        );
        db.createObjectStore('stats');
      },
    });
  let connection: ReturnType<typeof connect> | undefined;
  function database() {
    return (connection ??= connect().catch((error) => {
      connection = undefined;
      throw error;
    }));
  }

  async function exists() {
    return (
      connection || (await indexedDB.databases()).some((db) => db.name === name)
    );
  }

  async function prune(
    options: CacheOptions,
    now: number,
    values: Map<string, CacheValue>,
  ) {
    const db = await database();
    const tx = db.transaction(['translations', 'stats'], 'readwrite');
    const store = tx.objectStore('translations');
    const stats = tx.objectStore('stats');
    const totals = (await stats.get('totals')) ?? { ...empty };
    const cap = options.maxMb * bytesPerMb;
    for (const [key, value] of values) {
      const size = encoder.encode(key + value.dst).byteLength + 32;
      if (size > cap) continue;
      const old = await store.get(key);
      totals.bytes += size - (old?.size ?? 0);
      if (!old) totals.count++;
      await store.put({ ...value, key, size, created: now, used: now });
    }
    const cutoff = now - options.ttlDays * dayMs;
    for (
      let cursor = await store.index('used').openCursor();
      cursor && (cursor.key <= cutoff || totals.bytes > cap);
      cursor = await cursor.continue()
    ) {
      totals.count--;
      totals.bytes -= cursor.value.size;
      await cursor.delete();
    }
    await stats.put(totals, 'totals');
    await tx.done;
  }

  return {
    async read(
      keys: string[],
      options: CacheOptions,
      privateWindow: boolean,
      force = false,
      now = Date.now(),
    ) {
      const hits = new Map<string, CacheEntry>();
      if (!options.enabled || force || !keys.length) return hits;
      if (privateWindow && !(await exists())) return hits;
      const db = await database();
      const tx = db.transaction(
        'translations',
        privateWindow ? 'readonly' : 'readwrite',
      );
      const unique = [...new Set(keys)];
      const entries = await Promise.all(unique.map((key) => tx.store.get(key)));
      for (const entry of entries) {
        if (!entry || entry.used <= now - options.ttlDays * dayMs) continue;
        hits.set(entry.key, entry);
        if (!privateWindow && tx.store.put)
          await tx.store.put({ ...entry, used: Math.max(now, entry.used) });
      }
      await tx.done;
      return hits;
    },
    async write(
      values: Map<string, CacheValue>,
      options: CacheOptions,
      privateWindow: boolean,
      now = Date.now(),
    ) {
      if (options.enabled && !privateWindow && values.size)
        await prune(options, now, values);
    },
    clean: (options: CacheOptions) => prune(options, Date.now(), new Map()),
    async stats(privateWindow = false) {
      if (privateWindow && !(await exists())) return { ...empty };
      return (await (await database()).get('stats', 'totals')) ?? { ...empty };
    },
    async clear() {
      const tx = (await database()).transaction(
        ['translations', 'stats'],
        'readwrite',
      );
      await Promise.all([
        tx.objectStore('translations').clear(),
        tx.objectStore('stats').clear(),
        tx.done,
      ]);
    },
  };
}

export const translationCache = createTranslationCache();
