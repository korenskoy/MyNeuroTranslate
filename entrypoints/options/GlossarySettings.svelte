<script lang="ts">
  import { onMount } from 'svelte';
  import { languageName, languages, t } from '../../lib/i18n';
  import { glossaryItem, withSettingsLock } from '../../lib/settings';
  import {
    exportGlossary,
    glossaryEntry,
    parseGlossary,
  } from '../../lib/settings/glossary-format';
  import type { GlossaryEntry } from '../../lib/settings/types';
  import Toggle from '../../lib/ui/Toggle.svelte';

  let { target }: { target: string } = $props();
  let entries = $state<GlossaryEntry[]>([]);
  let draft = $state<GlossaryEntry>();
  let keepTerm = $state(false);
  let busy = $state(false);
  let error = $state('');
  let status = $state('');

  onMount(() => {
    let changed = false;
    const stop = glossaryItem.watch((value) => {
      changed = true;
      entries = value;
    });
    void glossaryItem
      .getValue()
      .then((value) => {
        if (!changed) entries = value;
      })
      .catch(() => {
        error = t('errorSave');
      });
    return stop;
  });

  async function write(update: (current: GlossaryEntry[]) => GlossaryEntry[]) {
    busy = true;
    error = '';
    status = '';
    try {
      await withSettingsLock(async () => {
        const next = update(await glossaryItem.getValue());
        await glossaryItem.setValue(next);
        entries = next;
      });
      return true;
    } catch {
      error = t('errorSave');
      return false;
    } finally {
      busy = false;
    }
  }

  function edit(entry?: GlossaryEntry) {
    draft = entry
      ? { ...entry }
      : {
          id: crypto.randomUUID(),
          term: '',
          targetLang: target,
          caseSensitive: false,
        };
    keepTerm = Boolean(entry && !entry.translation);
    error = '';
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!draft) return;
    try {
      if (!keepTerm && !draft.translation?.trim()) throw new Error();
      const value = {
        id: draft.id,
        ...glossaryEntry({
          ...draft,
          translation: keepTerm ? undefined : draft.translation,
        }),
      };
      const ok = await write((current) =>
        current.some(({ id }) => id === value.id)
          ? current.map((entry) => (entry.id === value.id ? value : entry))
          : [...current, value],
      );
      if (ok) draft = undefined;
    } catch {
      error = t('glossaryInvalidEntry');
    }
  }

  async function importFile(field: HTMLInputElement) {
    const file = field.files?.[0];
    field.value = '';
    if (!file) return;
    busy = true;
    error = '';
    status = '';
    try {
      const format = /\.csv$/i.test(file.name)
        ? 'csv'
        : /\.json$/i.test(file.name)
          ? 'json'
          : undefined;
      if (!format) throw new Error();
      const values = parseGlossary(await file.text(), format).map((entry) => ({
        ...entry,
        id: crypto.randomUUID(),
      }));
      if (await write((current) => [...current, ...values]))
        status = t(
          'glossaryImported',
          new Intl.NumberFormat().format(values.length),
        );
    } catch {
      error = t('glossaryInvalidFile');
    } finally {
      busy = false;
    }
  }

  function download(format: 'csv' | 'json') {
    const type = format === 'csv' ? 'text/csv' : 'application/json';
    const url = URL.createObjectURL(
      new Blob([exportGlossary(entries, format)], {
        type: type + ';charset=utf-8',
      }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'myneurotranslate-glossary.' + format;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
</script>

<h2 id="glossary-heading">{t('glossarySettings')}</h2>
<div class="settings-actions">
  <button disabled={busy || !!draft} onclick={() => edit()}
    >{t('glossaryAdd')}</button
  >
  <label class="secondary file-button">
    {t('glossaryImport')}
    <input
      type="file"
      accept=".csv,.json"
      disabled={busy}
      onchange={(event) => void importFile(event.currentTarget)}
    />
  </label>
  <button class="secondary" onclick={() => download('csv')}
    >{t('glossaryExportCsv')}</button
  >
  <button class="secondary" onclick={() => download('json')}
    >{t('glossaryExportJson')}</button
  >
</div>
{#if draft}
  <form aria-label={t('glossarySettings')} onsubmit={save}>
    <div class="settings-actions">
      <label class="settings-field">
        {t('glossaryTerm')}
        <input required bind:value={draft.term} />
      </label>
      {#if !keepTerm}
        <label class="settings-field">
          {t('glossaryTranslation')}
          <input required bind:value={draft.translation} />
        </label>
      {/if}
      <label class="settings-field">
        {t('targetLanguage')}
        <select bind:value={draft.targetLang} required={!keepTerm}>
          <option value={undefined}>{t('glossaryAllLanguages')}</option>
          {#each languages(target, draft.targetLang ?? '') as { code, name } (code)}
            <option value={code}>{name}</option>
          {/each}
        </select>
      </label>
    </div>
    <div class="settings-actions">
      <Toggle
        label={t('glossaryKeep')}
        checked={keepTerm}
        change={(value) => {
          keepTerm = value;
        }}
      />
      <Toggle
        label={t('glossaryCase')}
        checked={draft.caseSensitive}
        change={(value) => {
          if (draft) draft.caseSensitive = value;
        }}
      />
    </div>
    <div class="settings-actions">
      <button disabled={busy}>{t('save')}</button>
      <button
        class="text-button"
        type="button"
        disabled={busy}
        onclick={() => {
          draft = undefined;
        }}>{t('cancel')}</button
      >
    </div>
  </form>
{/if}
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if status}<p role="status">{status}</p>{/if}
{#if entries.length}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling.) -->
  <div
    class="settings-table"
    role="region"
    aria-labelledby="glossary-heading"
    tabindex="0"
  >
    <table>
      <thead>
        <tr>
          {#each ['glossaryTerm', 'glossaryTranslation', 'targetLanguage', 'glossaryCase', 'rowActions'] as const as column (column)}
            <th scope="col">{t(column)}</th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each entries as entry (entry.id)}
          <tr>
            <th scope="row">{entry.term}</th>
            <td>{entry.translation ?? t('glossaryKeep')}</td>
            <td
              >{entry.targetLang
                ? languageName(entry.targetLang)
                : t('glossaryAllLanguages')}</td
            >
            <td>{t(entry.caseSensitive ? 'yes' : 'no')}</td>
            <td>
              <div class="settings-actions">
                <button
                  class="text-button"
                  disabled={busy || !!draft}
                  aria-label={t('editItem', entry.term)}
                  onclick={() => edit(entry)}>{t('edit')}</button
                >
                <button
                  class="text-button"
                  disabled={busy || !!draft}
                  aria-label={t('removeItem', entry.term)}
                  onclick={() =>
                    void write((current) =>
                      current.filter(({ id }) => id !== entry.id),
                    )}>{t('delete')}</button
                >
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{:else}
  <p class="caption">{t('glossaryEmpty')}</p>
{/if}

<style>
  form {
    display: grid;
    gap: 12px;
    padding-block: 12px;
    border-block: 1px solid var(--border);
  }
  .file-button {
    position: relative;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    font-weight: 500;
  }
  .file-button:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .file-button input {
    position: absolute;
    inset: 0;
    width: 100%;
    opacity: 0;
    cursor: pointer;
  }
</style>
