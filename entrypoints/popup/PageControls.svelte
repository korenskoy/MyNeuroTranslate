<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import { setSiteRule } from '../../lib/auto/controls';
  import type { SiteChoice } from '../../lib/auto/policy';
  import type { Settings } from '../../lib/settings/types';
  import DisplayModeControl from '../../lib/ui/DisplayMode.svelte';
  import { t } from '../../lib/i18n';
  import {
    sendPageCommand,
    type DisplayMode,
    type PageControls,
    type PageState,
  } from '../../lib/messaging/protocol';
  import LimitConfirmation from '../../lib/ui/LimitConfirmation.svelte';

  let {
    configured,
    openOptions,
    settings,
  }: { configured: boolean; openOptions: () => void; settings: Settings } =
    $props();
  let tabId: number | undefined;
  let controls = $state<PageControls>();
  let busy = $state(false);
  let ruleBusy = $state(false);
  let ruleError = $state('');
  const rule = $derived(
    (controls?.origin && settings.siteRules[controls.origin]) || 'manual',
  );
  let forcePending = false;
  const active = $derived(!!controls && controls.state.status !== 'original');
  const mode = $derived(controls?.state.mode ?? controls?.mode);

  onMount(() => {
    let mounted = true;
    const receive = (message: {
      type?: string;
      tabId?: number;
      state?: PageState;
    }) => {
      if (
        message.type === 'pageStateChanged' &&
        message.tabId === tabId &&
        controls &&
        message.state
      )
        controls = { ...controls, state: message.state };
    };
    browser.runtime.onMessage.addListener(receive);
    void browser.tabs
      .query({ active: true, lastFocusedWindow: true })
      .then(async ([tab]) => {
        tabId = tab?.id;
        if (tabId === undefined) throw new Error();
        const value = await sendPageCommand({ type: 'getTabState', tabId });
        if (mounted) controls = value;
      })
      .catch(() => {
        if (mounted)
          controls = {
            available: false,
            configured,
            mode: 'bilingual',
            state: { status: 'original' },
          };
      });
    return () => {
      mounted = false;
      browser.runtime.onMessage.removeListener(receive);
    };
  });

  async function changeRule(field: HTMLSelectElement) {
    if (!controls?.origin || ruleBusy) return;
    const value = field.value as SiteChoice;
    field.value = rule;
    ruleBusy = true;
    ruleError = '';
    try {
      if (!(await setSiteRule(controls.origin, value)))
        ruleError = t('sitePermissionDenied');
    } catch {
      ruleError = t('errorSave');
    } finally {
      ruleBusy = false;
      field.value = rule;
    }
  }

  async function setMode(mode: DisplayMode) {
    if (tabId === undefined || !controls?.available) return;
    try {
      controls = await sendPageCommand({ type: 'setTabMode', tabId, mode });
    } catch {
      controls = { ...controls, available: false };
    }
  }

  async function toggle(force = false, confirmed = false) {
    if (tabId === undefined || !controls?.available) return;
    if (!active && !configured) {
      openOptions();
      return;
    }
    busy = true;
    forcePending = force;
    try {
      controls = await sendPageCommand({
        ...(active && !force
          ? ({ type: 'restoreTab', tabId } as const)
          : ({ type: 'translateTab', tabId, force, confirmed } as const)),
      });
    } catch {
      controls = { ...controls, available: false };
    } finally {
      busy = false;
    }
  }
</script>

{#if controls}
  <div class="page" aria-labelledby="page-label">
    <h2 id="page-label">{t('pageSection')}</h2>
    <div class="page-actions">
      <button
        class="secondary"
        disabled={busy || !controls.available}
        onclick={() => void toggle()}
      >
        {t(controls.available && active ? 'pageRestore' : 'pageTranslate')}
      </button>
      {#if controls.available}
        {#if mode}<DisplayModeControl
            {mode}
            change={(value) => void setMode(value)}
            disabled={busy}
          />{/if}
        {#if active}
          <button
            class="text-button"
            disabled={busy}
            onclick={() => void toggle(true)}
          >
            {t('pageRetranslate')}
          </button>
        {/if}
      {/if}
    </div>
    {#if controls.origin}
      <div class="site-choice">
        <label for="site-rule">{t('siteThis')}</label>
        <select
          id="site-rule"
          value={rule}
          disabled={ruleBusy}
          onchange={(event) => void changeRule(event.currentTarget)}
        >
          <option value="manual">{t('siteManual')}</option>
          <option value="always">{t('siteAlways')}</option>
          <option value="never">{t('siteNever')}</option>
        </select>
      </div>
      {#if settings.autoAccess.revokedSites[controls.origin]}
        <p class="caption">{t('sitePermissionRevoked')}</p>
      {/if}
    {/if}
    {#if ruleError}<p class="error" role="alert">{ruleError}</p>{/if}
    {#if controls.warning}
      <LimitConfirmation
        warning={controls.warning}
        confirm={() => void toggle(forcePending, true)}
        cancel={() => {
          if (controls) controls.warning = undefined;
        }}
      />
    {/if}
    {#if !controls.available}<p class="caption">{t('pageUnavailable')}</p>
    {:else if !configured && !active}<p class="caption">
        {t('pageNeedsProfile')}
      </p>{/if}
  </div>
{/if}

<style>
  .page-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .site-choice {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .site-choice select {
    padding-block: 4px;
  }
  .page {
    display: grid;
    justify-items: start;
    gap: 8px;
    margin-block-end: 12px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface-muted);
  }
  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
</style>
