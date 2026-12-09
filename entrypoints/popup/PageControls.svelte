<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { browser } from 'wxt/browser';
  import { setSiteRule } from '../../lib/auto/controls';
  import type { SiteChoice } from '../../lib/auto/policy';
  import type { Settings } from '../../lib/settings/types';
  import DisplayModeControl from '../../lib/ui/DisplayMode.svelte';
  import { failureText, t } from '../../lib/i18n';
  import {
    sendPageCommand,
    type DisplayMode,
    type PageControls,
    type PageState,
  } from '../../lib/messaging/protocol';
  import LimitConfirmation from '../../lib/ui/LimitConfirmation.svelte';

  let {
    configured,
    profilePicker,
    profileSaving,
    openOptions,
    settings,
  }: {
    configured: boolean;
    profilePicker?: Snippet<[boolean]>;
    profileSaving: boolean;
    openOptions: () => void;
    settings: Settings;
  } = $props();
  let tabId: number | undefined;
  let controls = $state<PageControls>();
  let busy = $state(false);
  let ruleBusy = $state(false);
  let ruleError = $state('');
  const rule = $derived(
    (controls?.origin && settings.siteRules[controls.origin]) || 'manual',
  );
  let forcePending = false;
  let invoker = $state<HTMLElement>();
  const status = $derived(controls?.state.status);
  const translating = $derived(
    status === 'detecting' || status === 'translating',
  );
  const failure = $derived(controls?.state.error);
  const revoked = $derived(
    Boolean(
      controls?.origin && settings.autoAccess.revokedSites[controls.origin],
    ),
  );
  const active = $derived(!!controls && controls.state.status !== 'original');
  const canStart = $derived(!profileSaving && (!profilePicker || configured));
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

  async function changeRule(value: SiteChoice, field?: HTMLSelectElement) {
    if (!controls?.origin || ruleBusy) return;
    if (field) field.value = rule;
    ruleBusy = true;
    ruleError = '';
    try {
      if (!(await setSiteRule(controls.origin, value)))
        ruleError = t('sitePermissionDenied');
    } catch {
      ruleError = t('errorSave');
    } finally {
      ruleBusy = false;
      if (field) field.value = rule;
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

  async function toggle(
    force = false,
    confirmed = false,
    trigger?: HTMLElement,
  ) {
    if (tabId === undefined || !controls?.available) return;
    if ((!active || force) && !canStart) return;
    if ((!active || force) && !configured) {
      openOptions();
      return;
    }
    if (trigger) invoker = trigger;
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

<section class="page" aria-labelledby="page-label">
  <div class="page-heading" class:with-profile={profilePicker}>
    <div class="page-identity">
      <span class="site-icon">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
          <path d="M3 12h18" />
        </svg>
      </span>
      <div>
        <h2 id="page-label">{t('pageSection')}</h2>
        {#if controls?.origin}<p class="caption domain">
            {new URL(controls.origin).host}
          </p>{/if}
      </div>
    </div>
    {@render profilePicker?.(busy || translating || Boolean(controls?.warning))}
    {#if translating}
      <span class="activity page-status" role="status">{t('translating')}</span>
    {:else if status === 'done'}
      <span class="active page-status">{t('pageActive')}</span>
    {/if}
  </div>
  {#if controls}
    <div class="page-actions">
      <button
        class:secondary={active}
        disabled={busy ||
          !controls.available ||
          ((!active || status === 'error') && !canStart)}
        onclick={(event) =>
          void toggle(status === 'error', false, event.currentTarget)}
      >
        {t(
          status === 'error'
            ? 'pageRetry'
            : controls.available && active
              ? 'pageRestore'
              : 'pageTranslate',
        )}
        {#if !active && controls.available}
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"><path d="M4 12h15m-5-5 5 5-5 5" /></svg
          >
        {/if}
      </button>
      {#if controls.available && active && !translating}
        <button
          class="text-button"
          disabled={busy || (status !== 'error' && !canStart)}
          onclick={(event) =>
            void toggle(status !== 'error', false, event.currentTarget)}
        >
          {t(status === 'error' ? 'pageRestore' : 'pageRetranslate')}
        </button>
      {/if}
    </div>
    {#if controls.available}
      <div class="page-preferences">
        {#if mode}
          <div class="preference">
            <span class="caption" aria-hidden="true">{t('pageMode')}</span>
            <DisplayModeControl
              {mode}
              change={(value) => void setMode(value)}
              disabled={busy}
            />
          </div>
        {/if}
        {#if controls.origin}
          <div class="preference">
            <label class="caption" for="site-rule">{t('siteThis')}</label>
            <select
              id="site-rule"
              value={rule}
              disabled={ruleBusy}
              onchange={(event) =>
                void changeRule(
                  event.currentTarget.value as SiteChoice,
                  event.currentTarget,
                )}
            >
              <option value="manual">{t('siteManual')}</option>
              <option value="always">{t('siteAlways')}</option>
              <option value="never">{t('siteNever')}</option>
            </select>
          </div>
        {/if}
      </div>
    {/if}
    {#if revoked}
      <div class="notice">
        <p>{t('sitePermissionRevoked')}</p>
        <button
          class="text-button"
          type="button"
          disabled={ruleBusy}
          onclick={() => void changeRule('always')}
          >{t('grantSiteAccess')}</button
        >
      </div>
    {/if}
    {#if ruleError}<p class="error" role="alert">{ruleError}</p>{/if}
    {#if controls.warning}
      <LimitConfirmation
        warning={controls.warning}
        {invoker}
        confirm={() => void toggle(forcePending, true)}
        cancel={() => {
          if (controls) controls.warning = undefined;
        }}
      />
    {/if}
    {#if !controls.available}
      <p class="caption">{t('pageUnavailable')}</p>
    {:else if !configured && !active && !profilePicker}
      <p class="caption">{t('pageNeedsProfile')}</p>
    {:else if status === 'error'}
      <div class="notice error">
        <p role="alert">
          {failure
            ? failureText({ code: failure, message: '' })
            : t('pageFailed')}
        </p>
        {#if failure === 'bridge_missing'}
          <button class="text-button" type="button" onclick={openOptions}
            >{t('settings')}</button
          >
        {/if}
      </div>
    {:else if status === 'sameLanguage'}
      <p class="caption">{t('pageSameLanguage')}</p>
    {/if}
  {:else}
    <p class="caption" role="status">{t('loading')}</p>
  {/if}
</section>

<style>
  .page-actions,
  .page-preferences {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .page-heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
  }
  .page-heading.with-profile {
    grid-template-columns: minmax(0, 1fr) minmax(0, 46%);
  }
  .with-profile .page-status {
    grid-column: 1 / -1;
    justify-self: start;
  }
  .page-identity {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .site-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 32px;
    height: 32px;
    color: var(--text-muted);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 6px;
  }
  .page-actions > button:first-child {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    text-align: start;
    min-height: 36px;
  }
  .page-actions > button:first-child svg {
    flex: none;
  }
  .page-actions > button:first-child:disabled {
    background: var(--surface);
  }
  .page-preferences {
    align-items: start;
  }
  .preference {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  .preference:last-child {
    flex: 1;
  }
  select {
    min-height: 32px;
    width: 100%;
    padding: 4px;
    font-size: 13px;
  }
  .domain {
    overflow-wrap: anywhere;
    font: 0.6875rem / 1.4 var(--font-mono);
  }
  .active {
    padding: 4px 8px;
    background: var(--accent-soft);
    color: var(--accent);
    border-radius: 9999px;
    font-size: 0.6875rem;
  }
  .notice {
    padding: 8px;
    border-radius: 6px;
    background: var(--surface);
  }
  .page {
    display: grid;
    gap: 8px;
    margin-block-end: 12px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface-muted);
  }
  h2 {
    margin: 0;
    font-size: 0.875rem;
    font-weight: 650;
    line-height: 1.3;
    letter-spacing: -0.025em;
  }
</style>
