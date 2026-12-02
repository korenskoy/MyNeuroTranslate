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
  import { settingsItem, updateSettings } from '../../lib/settings';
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
  let copied = $state(false);
  let error = $state('');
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

  const profile = $derived(
    settings?.profiles.find(({ id }) => id === settings?.popupProfileId),
  );
  const ready = $derived(Boolean(profile?.model && presets[profile.preset]));
  const pageReady = $derived(
    Boolean(
      settings?.profiles.some(
        ({ id, model }) => id === settings?.pageProfileId && model,
      ),
    ),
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
    Boolean(text.trim() && !busy && (!matches || second)),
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

  function openOptions() {
    void browser.runtime.openOptionsPage().catch(() => {
      error = t('errorNetwork');
    });
  }

  function finish() {
    busy = false;
    disconnect?.();
    disconnect = undefined;
  }

  async function translate() {
    if (!canTranslate || !ready) return;
    busy = true;
    error = '';
    const input = text;
    source = await detectLanguage(input);
    if (matches && !second) {
      busy = false;
      return;
    }
    startText(input, matches ? second : target);
  }

  function startText(input: string, language: string, confirmed = false) {
    confirmation = undefined;
    busy = true;
    error = '';
    bridgeMissing = false;
    copied = false;
    let first = true;
    try {
      disconnect = openTextPort(
        { type: 'translate', text: input, target: language, confirmed },
        (message) => {
          if (message.type === 'delta') {
            if (first) {
              first = false;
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
          }
          if (message.type === 'limit')
            confirmation = { warning: message.warning, input, language };
          finish();
        },
        () => {
          error = t('errorServer');
          finish();
        },
      );
    } catch {
      error = t('errorServer');
      finish();
    }
  }

  function shortcut(event: KeyboardEvent) {
    if (
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey) &&
      !event.isComposing
    ) {
      event.preventDefault();
      void translate();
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

  function clear() {
    text = '';
    source = '';
    result = '';
    resultLang = '';
    error = '';
    bridgeMissing = false;
    copied = false;
    confirmation = undefined;
    finish();
    saveDraft();
  }
</script>

<main>
  {#if settings}
    <PageControls configured={pageReady} {openOptions} {settings} />
  {/if}
  {#if !settings}
    <p role="status">{error || t('loading')}</p>
  {:else if !ready}
    <button type="button" onclick={openOptions}>{t('chooseProvider')}</button>
  {:else}
    <form
      onsubmit={(event) => {
        event.preventDefault();
        void translate();
      }}
    >
      <div class="toolbar">
        <label for="target">{t('targetLanguage')}</label>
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
        <button
          class="secondary icon"
          type="button"
          aria-label={t('settings')}
          onclick={openOptions}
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
            <path d="M4 7h16M4 17h16" /><circle
              cx="9"
              cy="7"
              r="2.5"
              fill="var(--surface)"
            /><circle cx="15" cy="17" r="2.5" fill="var(--surface)" />
          </svg>
        </button>
      </div>

      <div class="source">
        <div class="row">
          <label for="source-text">{t('sourceText')}</label>
          {#if text.trim()}<span class="caption" id="detected"
              >{source
                ? t('sourceDetected', languageName(source))
                : t('sourceUnknown')}</span
            >{/if}
        </div>
        <textarea
          id="source-text"
          rows="5"
          maxlength={maxTextLength}
          placeholder={t('textHint')}
          lang={source || undefined}
          dir="auto"
          aria-describedby={text.trim() ? 'detected' : undefined}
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
            error = '';
            bridgeMissing = false;
            saveDraft();
          }}
        ></textarea>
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
        <button type="submit" disabled={!canTranslate}>{t('translate')}</button>
        <button
          class="secondary"
          type="button"
          disabled={!text && !result && !error}
          onclick={clear}
        >
          {t('clear')}
        </button>
      </div>
    </form>

    {#if busy || result || error}
      <section class="output" aria-labelledby="result-label">
        <div class="row">
          <h2 id="result-label">
            {resultLang
              ? t('translationFor', languageName(resultLang))
              : t('translation')}
          </h2>
          {#if result && !busy}
            <div class="actions">
              <button class="text-button" type="button" onclick={copy}
                >{copied ? t('copied') : t('copy')}</button
              >
              {#if source && resultLang}
                <button
                  class="text-button icon"
                  type="button"
                  aria-label={t('swap')}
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
          <p id="progress-label" role="status" class="caption">
            {t('translating')}
          </p>
          <progress aria-labelledby="progress-label"></progress>
        {/if}
        <p
          class="result"
          aria-live="polite"
          lang={resultLang || undefined}
          dir="auto"
        >
          {result}
        </p>
        {#if error}
          <div class="error" role="alert">
            <p>{error}</p>
            {#if bridgeMissing && error === t('bridgeMissing')}<BridgeInstall
              />{/if}
          </div>
        {/if}
      </section>
    {/if}
  {/if}
  {#if confirmation}
    <LimitConfirmation
      warning={confirmation.warning}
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
    <footer class="caption" class:warning={overLimit} aria-live="polite">
      {t('usageSummary', [spendText(summary.today), spendText(summary.month)])}
    </footer>
  {/if}
</main>

<style>
  main {
    box-sizing: border-box;
    width: 380px;
    padding: 16px;
    background: var(--surface);
  }
  form,
  .source,
  .output {
    display: grid;
    gap: 8px;
  }
  form {
    gap: 12px;
  }
  .toolbar {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
  }
  select,
  textarea {
    width: 100%;
  }
  textarea {
    min-height: 96px;
    max-height: 240px;
    resize: vertical;
  }
  .row,
  .actions {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .form-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .output {
    margin-top: 16px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }
  .result {
    max-height: 196px;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  progress {
    appearance: none;
    width: 100%;
    height: 2px;
    border: 0;
    background: var(--accent);
  }
  progress::-webkit-progress-bar {
    background: var(--accent);
  }
  .icon {
    display: inline-grid;
    place-items: center;
    padding-inline: 8px;
    min-height: 32px;
  }
</style>
