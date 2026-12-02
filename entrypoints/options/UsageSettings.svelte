<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import { interfaceLocale, t } from '../../lib/i18n';
  import { presets } from '../../lib/providers/presets';
  import { updateSettings } from '../../lib/settings';
  import type { Settings } from '../../lib/settings/types';
  import Toggle from '../../lib/ui/Toggle.svelte';
  import { dollars, spendText } from '../../lib/ui/usage';
  import {
    exceededLimit,
    usageCsv,
    usageSummary,
    type UsageLedger,
  } from '../../lib/usage/accounting';
  import { usageItem } from '../../lib/usage/storage';

  let {
    settings,
    section,
  }: { settings: Settings; section: 'cache' | 'usage' } = $props();
  let ledger = $state<UsageLedger>({ rows: {}, cache: {} });
  let stats = $state({ count: 0, bytes: 0 });
  let confirmClear = $state(false);
  let clearing = $state(false);
  let error = $state('');
  const summary = $derived(usageSummary(ledger));
  const warning = $derived(exceededLimit(settings.limits, summary));
  const integer = new Intl.NumberFormat(interfaceLocale());
  const size = new Intl.NumberFormat(interfaceLocale(), {
    maximumFractionDigits: 2,
  });
  const smallSize = new Intl.NumberFormat(interfaceLocale(), {
    style: 'unit',
    unit: 'kilobyte',
    maximumFractionDigits: 2,
  });

  onMount(() => {
    let current = true;
    let changed = false;
    const unwatch = usageItem.watch((value) => {
      changed = true;
      ledger = value;
      if (section === 'cache') void cacheStats('cacheStats');
    });
    void usageItem
      .getValue()
      .then((value) => {
        if (current && !changed) ledger = value;
      })
      .catch(() => {
        if (current) error = t('errorSave');
      });
    if (section === 'cache') void cacheStats('cacheStats');
    return () => {
      current = false;
      unwatch();
    };
  });

  let statsRequest = 0;
  async function cacheStats(type: 'cacheStats' | 'clearCache' | 'cleanCache') {
    const request = ++statsRequest;
    try {
      const value = await browser.runtime.sendMessage({ type });
      if (!value) throw new Error();
      if (request === statsRequest) stats = value;
    } catch {
      error = t('errorSave');
    }
  }

  async function clearCache() {
    clearing = true;
    error = '';
    await cacheStats('clearCache');
    clearing = false;
    confirmClear = false;
  }

  async function setCache(patch: Partial<Settings['cache']>) {
    error = '';
    try {
      await updateSettings((current) => ({
        ...current,
        cache: { ...current.cache, ...patch },
      }));
      if (patch.maxMb !== undefined) await cacheStats('cleanCache');
    } catch {
      error = t('errorSave');
    }
  }

  async function setLimit(
    period: keyof Settings['limits'],
    field: HTMLInputElement,
  ) {
    if (!field.reportValidity()) return;
    error = '';
    try {
      await updateSettings((current) => {
        const limits = { ...current.limits };
        if (field.value) limits[period] = field.valueAsNumber;
        else delete limits[period];
        return { ...current, limits };
      });
    } catch {
      error = t('errorSave');
    }
  }

  function exportCsv() {
    const url = URL.createObjectURL(
      new Blob([usageCsv(summary.rows)], { type: 'text/csv;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'myneurotranslate-usage.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
</script>

{#if section === 'cache'}
  <h2 id="cache-heading">{t('cacheSettings')}</h2>
  <Toggle
    label={t('cacheEnabled')}
    checked={settings.cache.enabled}
    change={(enabled) => void setCache({ enabled })}
  />
  <label class="field">
    {t('cacheMax')}
    <input
      type="number"
      min="1"
      step="1"
      required
      value={settings.cache.maxMb}
      onchange={(event) => {
        if (event.currentTarget.reportValidity())
          void setCache({ maxMb: event.currentTarget.valueAsNumber });
      }}
    />
  </label>
  <dl>
    <dt>{t('cacheEntries')}</dt>
    <dd>{integer.format(stats.count)}</dd>
    <dt>{t('cacheSize')}</dt>
    <dd>
      {stats.bytes && stats.bytes < 1024 ** 2
        ? smallSize.format(stats.bytes / 1024)
        : t('cacheMb', size.format(stats.bytes / 1024 ** 2))}
    </dd>
    <dt>{t('cacheHits')}</dt>
    <dd>{integer.format(summary.cache.hits)}</dd>
    <dt>{t('cacheSaved')}</dt>
    <dd>≈ {dollars(summary.cache.savedUsd, 4)}</dd>
  </dl>
  {#if confirmClear}
    <div class="actions">
      <p role="status">{t('cacheClearQuestion')}</p>
      <button class="secondary danger" disabled={clearing} onclick={clearCache}
        >{t('cacheClear')}</button
      >
      <button
        class="text-button"
        disabled={clearing}
        onclick={() => {
          confirmClear = false;
        }}>{t('cancel')}</button
      >
    </div>
  {:else}
    <div>
      <button
        class="secondary danger"
        onclick={() => {
          confirmClear = true;
        }}>{t('cacheClear')}</button
      >
    </div>
  {/if}
{:else}
  <h2 id="usage-heading">{t('usageSettings')}</h2>
  <p class:warning>
    {t('usageSummary', [spendText(summary.today), spendText(summary.month)])}
  </p>
  <div class="limits">
    <label class="field">
      {t('usageDaily')}
      <input
        type="number"
        min="0"
        step="0.01"
        placeholder={t('usageUnlimited')}
        value={settings.limits.dailyUsd ?? ''}
        onchange={(event) => void setLimit('dailyUsd', event.currentTarget)}
      />
    </label>
    <label class="field">
      {t('usageMonthly')}
      <input
        type="number"
        min="0"
        step="0.01"
        placeholder={t('usageUnlimited')}
        value={settings.limits.monthlyUsd ?? ''}
        onchange={(event) => void setLimit('monthlyUsd', event.currentTarget)}
      />
    </label>
  </div>
  {#if summary.rows.length}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The table viewport must scroll with a keyboard.) -->
    <div
      class="table-scroll"
      role="region"
      aria-labelledby="usage-heading"
      tabindex="0"
    >
      <table>
        <thead>
          <tr>
            {#each ['usageDate', 'usageModel', 'usageInput', 'usageOutput', 'usageCost', 'usageRequests'] as const as key (key)}
              <th scope="col">{t(key)}</th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each summary.rows as row (JSON.stringify( [row.day, row.provider, row.model, row.billing] ))}
            <tr>
              <td>{row.day}</td>
              <th scope="row"
                >{row.model}
                <span class="caption"
                  >{presets[row.provider]?.label ?? row.provider}
                  · {t(
                    row.billing === 'subscription'
                      ? 'usageSubscription'
                      : row.billing === 'free'
                        ? 'usageFree'
                        : 'usagePaidApi',
                  )}</span
                >
              </th>
              <td
                >{row.estimated ? '≈ ' : ''}{integer.format(
                  row.inputTokens,
                )}</td
              >
              <td
                >{row.estimated ? '≈ ' : ''}{integer.format(
                  row.outputTokens,
                )}</td
              >
              <td
                >{row.costUsd === null
                  ? '—'
                  : (row.estimated || row.unknownTokens ? '≈ ' : '') +
                    dollars(row.costUsd, 4)}</td
              >
              <td>{integer.format(row.requests)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <p class="caption">{t('usageEmpty')}</p>
  {/if}
  <div>
    <button class="secondary" onclick={exportCsv}>{t('usageExport')}</button>
  </div>
{/if}

{#if error}<p class="error" role="alert">{error}</p>{/if}

<style>
  h2 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }
  .limits,
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
  }
  .field {
    display: grid;
    gap: 4px;
    justify-items: start;
  }
  .field input {
    width: 136px;
  }
  dl {
    display: grid;
    grid-template-columns: max-content max-content;
    gap: 6px 20px;
    margin: 0;
  }
  dt {
    color: var(--text-muted);
  }
  dd {
    margin: 0;
  }
  .danger {
    color: var(--danger);
  }
  .table-scroll {
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 8px;
    max-height: min(480px, 60vh);
  }
  table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
  }
  thead {
    position: sticky;
    inset-block-start: 0;
    background: var(--bg);
  }
  td,
  th {
    padding: 8px;
    border-block-end: 1px solid var(--border);
    text-align: start;
  }
  tbody th {
    font-weight: 500;
  }
  tbody th .caption {
    display: block;
  }
  td {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
</style>
