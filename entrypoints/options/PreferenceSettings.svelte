<script lang="ts">
  import { languageName, languages, sameLanguage, t } from '../../lib/i18n';
  import { updateSettings } from '../../lib/settings';
  import type { Settings } from '../../lib/settings/types';
  import DisplayModeControl from '../../lib/ui/DisplayMode.svelte';
  import Toggle from '../../lib/ui/Toggle.svelte';

  let {
    settings,
    section,
  }: {
    settings: Settings;
    section:
      | 'languages'
      | 'display'
      | 'welcomeLanguage'
      | 'welcomeDisplay'
      | 'welcomeLimit';
  } = $props();

  const choices = $derived(
    languages(
      settings.targetLang,
      settings.secondLang,
      ...settings.auto.knownLangs,
    ),
  );
  let known = $state('');
  let error = $state('');

  async function save(update: (current: Settings) => Settings) {
    error = '';
    try {
      await updateSettings(update);
    } catch {
      error = t('errorSave');
    }
  }

  function setTarget(targetLang: string) {
    void save((current) => ({
      ...current,
      targetLang,
      secondLang:
        current.secondLang && !sameLanguage(current.secondLang, targetLang)
          ? current.secondLang
          : sameLanguage(targetLang, 'en')
            ? ''
            : 'en',
    }));
  }

  function setKnown(add: boolean, code: string) {
    void save((current) => ({
      ...current,
      auto: {
        ...current.auto,
        knownLangs: add
          ? [
              ...current.auto.knownLangs.filter(
                (lang) => !sameLanguage(lang, code),
              ),
              code,
            ]
          : current.auto.knownLangs.filter((lang) => lang !== code),
      },
    }));
    known = '';
  }

  function setDisplay(patch: Partial<Settings['display']>) {
    void save((current) => ({
      ...current,
      display: { ...current.display, ...patch },
    }));
  }

  function setLimit(field: HTMLInputElement) {
    if (!field.reportValidity()) return;
    const value = field.value === '' ? undefined : field.valueAsNumber;
    void save((current) => {
      const limits = { ...current.limits };
      if (value === undefined) delete limits.monthlyUsd;
      else limits.monthlyUsd = value;
      return { ...current, limits };
    });
  }
</script>

{#if section === 'languages' || section === 'welcomeLanguage'}
  {#if section === 'languages'}<h2>{t('languagesSettings')}</h2>{/if}
  <div class="settings-actions">
    <label class="settings-field">
      {t('targetLanguage')}
      <select
        value={settings.targetLang}
        onchange={(event) => setTarget(event.currentTarget.value)}
      >
        {#each choices as { code, name } (code)}<option value={code}
            >{name}</option
          >{/each}
      </select>
    </label>
    <label class="settings-field">
      {t('secondLanguage')}
      <select
        value={settings.secondLang}
        onchange={(event) => {
          const secondLang = event.currentTarget.value;
          void save((current) => ({ ...current, secondLang }));
        }}
      >
        <option value="">{t('none')}</option>
        {#each choices.filter(({ code }) => !sameLanguage(code, settings.targetLang)) as { code, name } (code)}
          <option value={code}>{name}</option>
        {/each}
      </select>
    </label>
  </div>
  {#if section === 'languages'}
    <div class="settings-actions">
      <label class="settings-field">
        {t('knownLanguages')}
        <select bind:value={known}>
          <option value="">{t('chooseLanguage')}</option>
          {#each choices.filter(({ code }) => !settings.auto.knownLangs.some( (lang) => sameLanguage(lang, code) )) as { code, name } (code)}
            <option value={code}>{name}</option>
          {/each}
        </select>
      </label>
      <button
        class="secondary"
        disabled={!known}
        onclick={() => setKnown(true, known)}>{t('add')}</button
      >
    </div>
    {#if settings.auto.knownLangs.length}
      <ul class="settings-list">
        {#each settings.auto.knownLangs as code (code)}
          <li>
            <span>{languageName(code)}</span>
            <button
              class="text-button"
              aria-label={t('removeItem', languageName(code))}
              onclick={() => setKnown(false, code)}>{t('delete')}</button
            >
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
{:else if section === 'display' || section === 'welcomeDisplay'}
  {#if section === 'display'}<h2>{t('displaySettings')}</h2>{/if}
  <DisplayModeControl
    mode={settings.display.mode}
    change={(mode) => setDisplay({ mode })}
  />
  {#if section === 'display'}
    <label class="settings-field">
      {t('displayPreset')}
      <select
        value={settings.display.style}
        onchange={(event) =>
          setDisplay({
            style: event.currentTarget.value as Settings['display']['style'],
          })}
      >
        <option value="muted">{t('displayMuted')}</option>
        <option value="border">{t('displayBorder')}</option>
        <option value="plain">{t('displayPlain')}</option>
      </select>
    </label>
  {/if}
  <div class="preview">
    {#if settings.display.mode === 'bilingual'}
      <p lang="en">{t('displayExampleSource')}</p>
      <p lang="ru" class={settings.display.style}>
        {t('displayExampleTranslation')}
      </p>
    {:else}
      <p lang="ru">{t('displayExampleTranslation')}</p>
    {/if}
  </div>
  {#if section === 'display'}
    <Toggle
      label={t('displayIndicator')}
      checked={settings.display.indicator}
      change={(indicator) => setDisplay({ indicator })}
    />
  {/if}
{:else}
  <label class="settings-field">
    {t('usageMonthly')}
    <input
      type="number"
      min="0"
      step="0.01"
      placeholder={t('usageUnlimited')}
      value={settings.limits.monthlyUsd ?? ''}
      onchange={(event) => setLimit(event.currentTarget)}
    />
  </label>
{/if}
{#if error}<p class="error" role="alert">{error}</p>{/if}

<style>
  .preview {
    border-block: 1px solid var(--border);
    padding-block: 12px;
  }
  .muted,
  .border,
  .plain {
    margin-block-start: 0.25em;
  }
  .muted {
    opacity: 0.75;
  }
  .border {
    border-inline-start: 2px solid
      color-mix(in srgb, currentColor 30%, transparent);
    padding-inline-start: 0.6em;
  }
</style>
