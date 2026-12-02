import 'fake-indexeddb/auto';
import { describe, expect, test } from 'vitest';
import {
  bytesPerMb,
  createTranslationCache,
  translationKey,
} from '../../lib/cache/translations';
import type { GlossaryEntry, ProviderProfile } from '../../lib/settings/types';
import {
  addCharges,
  charges,
  exceededLimit,
  limitApplies,
  pruneUsage,
  usageCsv,
  usageSummary,
  type UsageLedger,
} from '../../lib/usage/accounting';

const profile: ProviderProfile = {
  id: 'provider',
  name: 'Provider',
  kind: 'openai-compatible',
  preset: 'custom',
  model: 'test',
  baseUrl: 'http://localhost:9876',
  params: { reasoningEffort: 'low' },
  price: { inputPer1M: 2, outputPer1M: 5 },
};
const settings = { enabled: true, maxMb: 50, ttlDays: 30 };
const day = 86_400_000;
const batch = (key: string, dst = key) =>
  new Map([[key, { dst, savedUsd: 0.001 }]]);
const entry: GlossaryEntry = {
  id: 'harbor',
  term: 'Harbor',
  translation: 'Puerto',
  targetLang: 'es',
  caseSensitive: true,
};

describe('translation cache', () => {
  test('keys describe the translation, including applied glossary and effort', async () => {
    const src = '<g1>Harbor</g1> café';
    const key = await translationKey('page', profile, 'es', src, [entry]);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(
      await translationKey(
        'page',
        { ...profile, id: 'other', name: 'Other' },
        'es',
        src.normalize('NFD'),
        [
          { ...entry, id: 'another' },
          { ...entry, term: 'Mountain' },
        ],
      ),
    ).toBe(key);
    for (const altered of [
      translationKey('page', profile, 'es', src, [
        { ...entry, translation: 'Muelle' },
      ]),
      translationKey(
        'page',
        { ...profile, params: { reasoningEffort: 'high' } },
        'es',
        src,
        [entry],
      ),
      translationKey(
        'page',
        { ...profile, params: { ...profile.params, effort: 'high' } },
        'es',
        src,
        [entry],
      ),
      translationKey(
        'page',
        { ...profile, baseUrl: 'http://localhost:1234' },
        'es',
        src,
        [entry],
      ),
      translationKey('page', { ...profile, model: 'different' }, 'es', src, [
        entry,
      ]),
      translationKey('page', { ...profile, preset: 'ollama' }, 'es', src, [
        entry,
      ]),
      translationKey('page', profile, 'fr', src, [entry]),
      translationKey('page', profile, 'es', src.replaceAll('g1', 'g2'), [
        entry,
      ]),
      translationKey('text', profile, 'es', src, [entry]),
    ])
      expect(await altered).not.toBe(key);
  });

  test('TTL uses the last regular read and daily cleaning deletes expired entries', async () => {
    const cache = createTranslationCache('ttl');
    const now = Date.now();
    await cache.write(batch('recent'), settings, false, now - 35 * day);
    await cache.read(['recent'], settings, false, false, now - 10 * day);
    await cache.write(batch('expired'), settings, false, now - 35 * day);
    expect([
      ...(
        await cache.read(['expired', 'recent'], settings, true, false, now)
      ).keys(),
    ]).toEqual(['recent']);
    expect(await cache.stats()).toMatchObject({ count: 2 });
    await cache.clean(settings);
    expect(await cache.stats()).toMatchObject({ count: 1 });
  });

  test('size limit evicts the least recently used and skips oversized entries', async () => {
    const cache = createTranslationCache('lru');
    const small = { ...settings, maxMb: 100 / bytesPerMb };
    await cache.write(batch('a'), small, false, 1);
    await cache.write(batch('b'), small, false, 2);
    await cache.read(['a'], small, false, false, 3);
    await cache.write(batch('c'), small, false, 4);
    await cache.write(batch('large', 'x'.repeat(100)), small, false, 5);
    expect([
      ...(
        await cache.read(['a', 'b', 'c', 'large'], small, true, false, 6)
      ).keys(),
    ]).toEqual(['a', 'c']);
    expect(await cache.stats()).toEqual({ count: 2, bytes: 68 });
    await cache.clear();
    expect(await cache.stats()).toEqual({ count: 0, bytes: 0 });
  });

  test('private read leaves LRU and writes alone, while forced translation replaces an entry', async () => {
    const cache = createTranslationCache('private');
    expect((await cache.read(['a'], settings, true)).size).toBe(0);
    expect(await indexedDB.databases()).not.toContainEqual(
      expect.objectContaining({ name: 'private' }),
    );
    await cache.write(batch('a', 'original'), settings, false, 1);
    expect(
      (await cache.read(['a'], settings, true, false, 2)).get('a')?.dst,
    ).toBe('original');
    await cache.write(batch('a', 'private'), settings, true, 3);
    expect(
      (await cache.read(['a'], settings, true, false, 4)).get('a'),
    ).toMatchObject({ used: 1, dst: 'original' });
    expect((await cache.read(['a'], settings, false, true, 5)).size).toBe(0);
    await cache.write(batch('a', 'new'), settings, false, 6);
    expect(
      (await cache.read(['a'], settings, true, false, 7)).get('a'),
    ).toMatchObject({ created: 6, used: 6, dst: 'new' });
    expect(
      (await cache.read(['a'], { ...settings, enabled: false }, true, false, 7))
        .size,
    ).toBe(0);
  });
});

describe('usage accounting', () => {
  const prompt = { system: '12345678', user: 'прим', maxTokens: 100 };
  test('estimates missing usage and respects explicit costs and unknown rates', () => {
    const [estimated] = charges(profile, prompt, 'some text');
    expect(estimated).toMatchObject({
      inputTokens: 6,
      outputTokens: 3,
      estimated: true,
      costUsd: 0.000027,
      requests: 1,
    });
    const openrouter = { ...profile, preset: 'openrouter' } as const;
    expect(
      charges(openrouter, prompt, 'text', {
        inputTokens: 2,
        outputTokens: 1,
        costUsd: 0.15,
      })[0],
    ).toMatchObject({ costUsd: 0.15, estimated: false });
    expect(
      charges({ ...profile, price: undefined }, prompt, 'text')[0]?.costUsd,
    ).toBeNull();
  });

  test('groups Anthropic iterations by actual model and counts one network request', () => {
    const items = charges(
      { ...profile, preset: 'anthropic' },
      prompt,
      'answer',
      {
        inputTokens: 10,
        outputTokens: 10,
        costUsd: 999,
        iterations: [
          {
            model: 'claude-sonnet-5-5',
            inputTokens: 1000,
            outputTokens: 50,
            cacheReadInputTokens: 500,
          },
          { model: 'claude-haiku-5-5', inputTokens: 500, outputTokens: 100 },
        ],
      },
    );
    const ledger: UsageLedger = { rows: {}, cache: {} };
    addCharges(ledger, 'anthropic', items, '2026-11-02');
    addCharges(ledger, 'anthropic', items, '2026-11-02');
    expect(Object.values(ledger.rows)).toEqual([
      expect.objectContaining({
        model: 'claude-sonnet-5-5',
        inputTokens: 3000,
        outputTokens: 100,
        costUsd: 0.0051,
        requests: 2,
      }),
      expect.objectContaining({
        model: 'claude-haiku-5-5',
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.0002,
        requests: 0,
      }),
    ]);
  });

  test('summarizes day and month limits excluding subscriptions and free models, and prunes history', () => {
    const ledger: UsageLedger = {
      rows: {},
      cache: {
        '2025-11-20': { hits: 4, savedUsd: 4 },
        '2026-11-26': { hits: 3, savedUsd: 0.03 },
      },
    };
    const amount = charges(profile, prompt, 'text', {
      inputTokens: 12,
      outputTokens: 3,
      costUsd: 3,
    });
    for (const date of ['2025-11-20', '2026-11-26', '2026-11-28'])
      addCharges(ledger, 'custom', amount, date);
    const codex = { ...profile, preset: 'codex' } as const;
    const free = { ...profile, preset: 'ollama' } as const;
    addCharges(
      ledger,
      'codex',
      charges(codex, prompt, 'text', {
        inputTokens: 25,
        outputTokens: 5,
        costUsd: 100,
      }),
      '2026-11-28',
    );
    addCharges(ledger, 'ollama', charges(free, prompt, 'text'), '2026-11-28');
    expect(limitApplies(codex)).toBe(false);
    expect(limitApplies(free)).toBe(false);
    expect(
      limitApplies({
        ...profile,
        preset: 'opencode',
        model: 'probe/fixture-free',
      }),
    ).toBe(false);
    expect(
      limitApplies({ ...profile, price: { inputPer1M: 0, outputPer1M: 0 } }),
    ).toBe(false);
    pruneUsage(ledger, new Date(2026, 10, 28));
    const summary = usageSummary(ledger, '2026-11-28');
    expect(Object.keys(ledger.rows)).toHaveLength(4);
    expect(summary).toMatchObject({
      today: { usd: 3, tokens: 30 },
      month: { usd: 6 },
      cache: { hits: 3, savedUsd: 0.03 },
    });
    expect(
      exceededLimit({ dailyUsd: 3, monthlyUsd: 6 }, summary),
    ).toBeUndefined();
    expect(exceededLimit({ dailyUsd: 1 }, summary)).toEqual({
      period: 'daily',
      usd: 1,
    });
    expect(exceededLimit({ dailyUsd: 1, monthlyUsd: 5 }, summary)).toEqual({
      period: 'monthly',
      usd: 5,
    });
  });

  test('exports stable CSV with empty unknown cost and safe quoting', () => {
    const ledger: UsageLedger = { rows: {}, cache: {} };
    const model = '=formula("a,b")';
    addCharges(
      ledger,
      'custom',
      charges({ ...profile, model, price: undefined }, prompt, 'text'),
      '2026-11-28',
    );
    const csv = usageCsv(usageSummary(ledger, '2026-11-28').rows);
    expect(csv).toContain(
      'day,provider,model,billing,input_tokens,output_tokens,cost_usd,requests,estimated,partial_cost\r\n',
    );
    expect(csv).toContain(
      `"2026-11-28","custom","'${model.replaceAll('"', '""')}","api",6,1,,1,true,false\r\n`,
    );
  });
});
