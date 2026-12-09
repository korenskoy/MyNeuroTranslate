<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import {
    detectLanguage,
    failureText,
    languageName,
    languages,
    sameLanguage,
    t,
  } from '../../lib/i18n';
  import { openTextPort } from '../../lib/messaging/protocol';
  import { presets } from '../../lib/providers/presets';
  import {
    assignProfile,
    settingsItem,
    updateSettings,
    type ProfileAssignment,
  } from '../../lib/settings';
  import { draftItem } from '../../lib/settings/draft';
  import type { Settings } from '../../lib/settings/types';
  import { maxTextLength } from '../../lib/translate/prompt';
  import BridgeInstall from '../../lib/ui/BridgeInstall.svelte';
  import PageControls from './PageControls.svelte';
  import {
    exceededLimit,
    usageSummary,
    type LimitWarning,
  } from '../../lib/usage/accounting';
  import { usageItem } from '../../lib/usage/storage';
  import LimitConfirmation from '../../lib/ui/LimitConfirmation.svelte';
  import { spendText } from '../../lib/ui/usage';

  let settings = $state<Settings>();
  let text = $state('');
  let source = $state('');
  let result = $state('');
  let resultLang = $state('');
  let busy = $state(false);
  let received = $state(false);
  let translated = $state(false);
  let failed = $state(false);
  let copied = $state(false);
  let textRun = 0;
  let invoker = $state<HTMLElement>();
  let error = $state('');
  let profileError = $state<ProfileAssignment>();
  const savingProfiles = $state({ pageProfileId: 0, popupProfileId: 0 });
  let bridgeMissing = $state(false);
  let disconnect: (() => void) | undefined;
  let ledger = $state({ rows: {}, cache: {} });
  let revision = 0;
  let confirmation = $state<{
    warning: LimitWarning;
    input: string;
    language: string;
  }>();
  const summary = $derived(usageSummary(ledger));
  const overLimit = $derived(
    settings && exceededLimit(settings.limits, summary),
  );

  const profiles = $derived(
    settings?.profiles.filter(
      ({ model, preset }) => model && presets[preset],
    ) ?? [],
  );
  const profile = $derived(
    profiles.find(({ id }) => id === settings?.popupProfileId),
  );
  const pageProfile = $derived(
    profiles.find(({ id }) => id === settings?.pageProfileId),
  );
  const target = $derived(settings?.targetLang ?? '');
  const matches = $derived(sameLanguage(source, target));
  const second = $derived(
    settings?.secondLang && !sameLanguage(settings.secondLang, target)
      ? settings.secondLang
      : sameLanguage(target, 'en')
        ? ''
        : 'en',
  );
  const choices = $derived(languages(target, second, source, resultLang));
  const canTranslate = $derived(
    Boolean(
      text.trim() &&
      !busy &&
      !savingProfiles.popupProfileId &&
      (!matches || second),
    ),
  );

  onMount(() => {
    let mounted = true;
    const stopUsage = usageItem.watch((value) => {
      revision++;
      ledger = value;
    });
    const initialRevision = revision;
    void usageItem
      .getValue()
      .then((value) => {
        if (mounted && revision === initialRevision) ledger = value;
      })
      .catch(() => {});
    const stopWatching = settingsItem.watch((value) => {
      if (value) settings = value;
    });
    void Promise.all([settingsItem.getValue(), draftItem.getValue()])
      .then(([stored, saved]) => {
        if (!mounted) return;
        text = saved.text;
        result = saved.result;
        resultLang = saved.resultLang;
        settings = stored;
      })
      .catch(() => {
        error = t('errorSave');
      });
    return () => {
      mounted = false;
      stopWatching();
      stopUsage();
      textRun++;
      disconnect?.();
    };
  });

  $effect(() => {
    const input = text;
    if (!input.trim()) {
      source = '';
      return;
    }
    let valid = true;
    const timer = setTimeout(() => {
      void detectLanguage(input).then((value) => {
        if (valid) source = value;
      });
    }, 140);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  });

  function saveDraft() {
    void draftItem.setValue({ text, result, resultLang }).catch(() => {
      error = t('errorSave');
    });
  }

  function setLanguage(key: 'targetLang' | 'secondLang', value: string) {
    if (!settings) return;
    confirmation = undefined;
    settings = { ...settings, [key]: value };
    void updateSettings((current) => ({ ...current, [key]: value })).catch(
      () => {
        error = t('errorSave');
      },
    );
  }

  async function chooseProfile(
    field: ProfileAssignment,
    select: HTMLSelectElement,
  ) {
    profileError = undefined;
    savingProfiles[field]++;
    try {
      settings = await assignProfile(field, select.value);
      if (field === 'popupProfileId') {
        confirmation = undefined;
        if (failed) error = '';
        failed = bridgeMissing = false;
      }
    } catch {
      if (savingProfiles[field] === 1) select.value = settings?.[field] ?? '';
      profileError = field;
    } finally {
      savingProfiles[field]--;
    }
  }

  function openOptions() {
    void browser.runtime.openOptionsPage().catch(() => {
      error = t('errorNetwork');
    });
  }

  function finish() {
    textRun++;
    busy = false;
    disconnect?.();
    disconnect = undefined;
  }

  async function translate(trigger?: HTMLElement) {
    if (!canTranslate || !profile) return;
    invoker = trigger;
    const run = ++textRun;
    busy = true;
    received = false;
    translated = false;
    failed = false;
    error = '';
    const input = text;
    const detected = await detectLanguage(input);
    if (run !== textRun) return;
    source = detected;
    if (matches && !second) {
      busy = false;
      return;
    }
    startText(input, matches ? second : target);
  }

  function startText(input: string, language: string, confirmed = false) {
    const run = ++textRun;
    confirmation = undefined;
    busy = true;
    error = '';
    bridgeMissing = false;
    copied = false;
    received = false;
    try {
      disconnect = openTextPort(
        { type: 'translate', text: input, target: language, confirmed },
        (message) => {
          if (run !== textRun) return;
          if (message.type === 'delta') {
            if (!received) {
              received = true;
              result = '';
              resultLang = language;
            }
            result += message.text;
            saveDraft();
            return;
          }
          if (message.type === 'error') {
            error = failureText(message);
            bridgeMissing = message.code === 'bridge_missing';
            failed = Boolean(error);
          } else if (message.type === 'done') translated = true;
          if (message.type === 'limit')
            confirmation = { warning: message.warning, input, language };
          finish();
        },
        () => {
          if (run !== textRun) return;
          error = t('errorServer');
          failed = true;
          finish();
        },
      );
    } catch {
      error = t('errorServer');
      failed = true;
      finish();
    }
  }

  function shortcut(
    event: KeyboardEvent & { currentTarget: HTMLTextAreaElement },
  ) {
    if (
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey) &&
      !event.isComposing
    ) {
      event.preventDefault();
      void translate(event.currentTarget);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(result);
      copied = true;
    } catch {
      error = t('errorCopy');
    }
  }

  function swap() {
    const previousText = text;
    const previousSource = source;
    text = result.slice(0, maxTextLength);
    source = resultLang;
    result = previousText;
    resultLang = previousSource;
    setLanguage('targetLang', previousSource);
    copied = false;
    error = '';
    saveDraft();
  }

  function cancelText() {
    if (received) {
      result = '';
      resultLang = '';
      saveDraft();
    }
    finish();
    document.getElementById('source-text')?.focus();
  }

  function clear() {
    text = '';
    source = '';
    result = '';
    resultLang = '';
    translated = false;
    failed = false;
    error = '';
    bridgeMissing = false;
    copied = false;
    confirmation = undefined;
    finish();
    saveDraft();
  }
</script>

{#snippet profilePicker(field: ProfileAssignment, disabled: boolean)}
  {@const selected = field === 'pageProfileId' ? pageProfile : profile}
  {@const label = field === 'pageProfileId' ? 'pageProfile' : 'popupProfile'}
  <div class="picker">
    <label class="caption" for={field}>{t(label)}</label>
    <select
      id={field}
      name={field}
      value={selected?.id ?? ''}
      title={selected?.name}
      {disabled}
      onchange={(event) => void chooseProfile(field, event.currentTarget)}
    >
      <option value="" disabled>{t('none')}</option>
      {#each profiles as item (item.id)}
        <option value={item.id}>{item.name}</option>
      {/each}
    </select>
    {#if profileError === field}<p class="caption error" role="alert">
        {t('errorSave')}
      </p>{/if}
  </div>
{/snippet}

{#snippet pagePicker(disabled: boolean)}
  {@render profilePicker('pageProfileId', disabled)}
{/snippet}

<main>
  <header>
    <div class="mark" aria-hidden="true">
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path
          d="M4 5h10M9 3v2m3 0c-.5 4-3 7-7 9m2-6c1 2 3 4 5 5m2 7 3.5-8 3.5 8m-6-2h5"
        />
      </svg>
    </div>
    <h1>{t('extensionName')}</h1>
    <button
      class="text-button icon settings"
      type="button"
      aria-label={t('settings')}
      title={t('settings')}
      onclick={openOptions}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        aria-hidden="true"
      >
        <path d="M4 7h16M4 17h16" /><circle
          cx="9"
          cy="7"
          r="2.5"
          fill="var(--surface)"
        /><circle cx="15" cy="17" r="2.5" fill="var(--surface)" />
      </svg>
    </button>
  </header>
  {#if settings}
    <PageControls
      configured={Boolean(pageProfile)}
      profileSaving={savingProfiles.pageProfileId > 0}
      profilePicker={profiles.length ? pagePicker : undefined}
      {openOptions}
      {settings}
    />
  {/if}
  {#if !settings}
    <p role="status">{error || t('loading')}</p>
  {:else}
    <form
      aria-labelledby="text-title"
      onsubmit={(event) => {
        event.preventDefault();
        void translate(event.submitter ?? undefined);
      }}
    >
      <div class="toolbar" class:with-profile={profiles.length > 0}>
        <h2 id="text-title">{t('textSection')}</h2>
        <div class="picker">
          <label
            class="caption"
            class:visually-hidden={!profiles.length}
            for="target"
          >
            {t('targetLanguage')}
          </label>
          <select
            id="target"
            value={target}
            disabled={busy}
            onchange={(event) =>
              setLanguage('targetLang', event.currentTarget.value)}
          >
            {#each choices as { code, name } (code)}<option value={code}
                >{name}</option
              >{/each}
          </select>
        </div>
        {#if profiles.length}{@render profilePicker(
            'popupProfileId',
            busy,
          )}{/if}
      </div>
      <div class="source">
        <label class="visually-hidden" for="source-text"
          >{t('sourceText')}</label
        >
        <textarea
          id="source-text"
          rows="2"
          maxlength={maxTextLength}
          placeholder={t('textHint')}
          lang={source || undefined}
          dir="auto"
          aria-describedby="detected"
          readonly={busy}
          value={text}
          onkeydown={shortcut}
          oninput={(event) => {
            text = event.currentTarget.value;
            confirmation = undefined;
            source = '';
            result = '';
            resultLang = '';
            copied = false;
            translated = false;
            failed = false;
            error = '';
            bridgeMissing = false;
            saveDraft();
          }}
        ></textarea>
        <div class="source-meta caption">
          <span id="detected"
            >{text.trim()
              ? source
                ? t('sourceDetected', languageName(source))
                : t('sourceUnknown')
              : t('sourceAutomatic')}</span
          >
          <span class="char-count" aria-hidden="true">{text.length}</span>
        </div>
      </div>

      {#if matches}
        {#if second}
          <p class="caption">{t('sameLanguage', languageName(second))}</p>
        {:else}
          <label for="second">{t('secondLanguage')}</label>
          <select
            id="second"
            value=""
            onchange={(event) =>
              setLanguage('secondLang', event.currentTarget.value)}
          >
            <option value="" disabled>{t('chooseSecond')}</option>
            {#each choices.filter(({ code }) => !sameLanguage(code, target)) as { code, name } (code)}
              <option value={code}>{name}</option>
            {/each}
          </select>
        {/if}
      {/if}
      <div class="form-actions">
        <button
          class="secondary"
          type="submit"
          disabled={!canTranslate || !profile}>{t('translate')}</button
        >
        {#if busy}
          <button class="text-button" type="button" onclick={cancelText}
            >{t('cancel')}</button
          >
        {:else}
          <button
            class="text-button"
            type="button"
            disabled={!text && !result && !error}
            onclick={clear}>{t('clear')}</button
          >
        {/if}
      </div>
      {#if !profile && !profiles.length}
        <div class="notice">
          <p>{t('noProvider')}</p>
          <button class="text-button" type="button" onclick={openOptions}
            >{t('chooseProvider')}</button
          >
        </div>
      {/if}
      {#if error}
        <div class="notice error">
          <p role="alert">{error}</p>
          {#if failed && !busy}
            {#if bridgeMissing}
              <BridgeInstall />
              <button class="text-button" type="button" onclick={openOptions}
                >{t('settings')}</button
              >
            {/if}
            <button
              class="text-button"
              type="button"
              onclick={(event) => void translate(event.currentTarget)}
              >{t('pageRetry')}</button
            >
          {/if}
        </div>
      {/if}
    </form>

    <section class="output" aria-labelledby="result-label">
      <div class="row">
        <h2 id="result-label">
          {t('translation')}
          {#if resultLang && (!busy || received)}
            <span class="result-language"
              ><span aria-hidden="true">/</span>
              {languageName(resultLang)}</span
            >
          {/if}
        </h2>
        {#if result && !busy}
          <div class="actions">
            <button
              class="text-button icon"
              type="button"
              aria-label={t(copied ? 'copied' : 'copy')}
              title={t(copied ? 'copied' : 'copy')}
              onclick={copy}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path
                  d={copied ? 'm5 12 4 4L19 6' : 'M8 8h12v13H8zM16 5V3H4v13h1'}
                />
              </svg>
            </button>
            {#if source && resultLang}
              <button
                class="text-button icon"
                type="button"
                aria-label={t('swap')}
                title={t('swap')}
                onclick={swap}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  aria-hidden="true"
                >
                  <path d="M3 8h17m-5-5 5 5-5 5M21 16H4m5-5-5 5 5 5" />
                </svg>
              </button>
            {/if}
          </div>
        {/if}
      </div>
      {#if busy}
        <div class="activity">
          <span id="progress-label"
            >{t(received ? 'translating' : 'preparingText')}</span
          >
          <progress class="visually-hidden" aria-labelledby="progress-label"
          ></progress>
        </div>
      {/if}
      {#if result && (!busy || received)}
        <p class="result" lang={resultLang || undefined} dir="auto">{result}</p>
      {:else if !busy}
        <p class="caption">{t('emptyTranslation')}</p>
      {/if}
      <span class="visually-hidden" role="status">
        {copied ? t('copied') : translated ? t('pageDone') : ''}
      </span>
    </section>
  {/if}
  {#if confirmation}
    <LimitConfirmation
      warning={confirmation.warning}
      {invoker}
      confirm={() => {
        if (confirmation)
          startText(confirmation.input, confirmation.language, true);
      }}
      cancel={() => {
        confirmation = undefined;
      }}
    />
  {/if}
  {#if settings}
    <footer class="caption" class:warning={overLimit}>
      <a
        aria-label={t('popupUsage')}
        href="./options.html#usage"
        target="_blank"
        rel="noopener"
      >
        <span class="usage-link">{t('usageSettings')}</span>
        <span class="usage-total"
          >{t('usageSummary', [
            spendText(summary.today),
            spendText(summary.month),
          ])}</span
        >
      </a>
      {#if profile?.model}<span class="model" title={profile.model}
          >{profile.model}</span
        >{/if}
    </footer>
  {/if}
</main>

<style>
  :global(body) {
    /* The toolbar popup sizes itself from this document. */
    inline-size: 440px;
    max-inline-size: 100%;
  }
  main {
    padding: 0 16px;
    background: var(--surface);
  }
  header,
  footer {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-inline: -16px;
    padding: 8px 16px;
  }
  header {
    border-bottom: 1px solid var(--border);
    margin-bottom: 8px;
    min-height: 36px;
  }
  header h1 {
    font-size: 0.9375rem;
    font-weight: 650;
    line-height: 1.2;
    letter-spacing: -0.035em;
  }
  .mark {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 6px;
    background: var(--action);
    color: var(--action-text);
  }
  .settings {
    margin-inline-start: auto;
  }
  footer {
    justify-content: space-between;
    align-items: baseline;
    margin-top: 8px;
    border-top: 1px solid var(--border);
    font-size: 0.6875rem;
  }
  footer a {
    display: grid;
    gap: 4px;
    min-width: 0;
    text-decoration: none;
  }
  .usage-link {
    text-decoration: underline;
  }
  .usage-total {
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  footer.warning .usage-total {
    color: var(--warning);
  }
  .model {
    min-width: 0;
    max-width: 42%;
    text-align: end;
    overflow-wrap: anywhere;
  }
  form,
  .output {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  .toolbar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 42%);
    align-items: center;
    gap: 8px;
  }
  .toolbar.with-profile {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
    row-gap: 4px;
  }
  .with-profile h2 {
    grid-column: 1 / -1;
  }
  .picker {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  select,
  textarea {
    width: 100%;
  }
  .picker select {
    min-height: 32px;
    padding-block: 4px;
    font-size: 0.8125rem;
    text-overflow: ellipsis;
  }
  .source {
    min-width: 0;
    border: 1px solid var(--control);
    border-radius: 6px;
  }
  .source:focus-within {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }
  textarea {
    display: block;
    min-height: 68px;
    max-height: 240px;
    resize: vertical;
    border: 0;
    font-size: 0.8125rem;
    line-height: 1.5;
  }
  textarea:focus {
    outline: none;
  }
  textarea::placeholder {
    color: var(--text-muted);
  }
  .source-meta {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 8px;
    background: var(--surface-muted);
    border-top: 1px solid var(--border);
    border-radius: 0 0 5px 5px;
    font-size: 0.6875rem;
  }
  .char-count {
    font-family: var(--font-mono);
  }
  .row,
  .actions,
  .form-actions {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .form-actions {
    justify-content: start;
  }
  .form-actions .text-button {
    color: var(--text-muted);
  }
  .notice {
    padding: 8px;
    border-radius: 6px;
    background: var(--surface-muted);
  }
  .output {
    align-content: start;
    justify-items: start;
    margin-top: 8px;
    padding: 8px 12px 12px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface-muted);
  }
  .output .row {
    justify-self: stretch;
    min-height: 28px;
  }
  h2 {
    margin: 0;
    font-size: 0.875rem;
    font-weight: 650;
    line-height: 1.3;
    letter-spacing: -0.025em;
  }
  .output h2 {
    font-size: 0.8125rem;
  }
  .result-language {
    color: var(--accent);
    font-weight: 500;
  }
  .result-language span {
    margin-inline: 4px;
    color: var(--text-muted);
  }
  .result {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: 1rem;
    line-height: 1.6;
    letter-spacing: -0.011em;
  }
  .actions .icon {
    min-width: 32px;
  }
  .icon {
    display: inline-grid;
    place-items: center;
    padding-inline: 8px;
    color: var(--text-muted);
  }
</style>
