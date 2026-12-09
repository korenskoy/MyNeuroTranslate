<script lang="ts">
  import { t } from '../../lib/i18n';
  import type { PageStatus } from '../../lib/messaging/protocol';
  import type { LimitWarning, Spend } from '../../lib/usage/accounting';
  import LimitConfirmation from '../../lib/ui/LimitConfirmation.svelte';
  import { spendText } from '../../lib/ui/usage';

  let {
    status,
    total,
    done,
    skipped,
    error,
    hidden,
    restore,
    retry,
    force,
    options,
    warning,
    confirm,
    cost,
  }: {
    status: PageStatus;
    total: number;
    done: number;
    skipped: number;
    error: string;
    hidden: boolean;
    restore: () => void;
    retry: () => void;
    force: () => void;
    options?: () => void;
    warning?: LimitWarning;
    confirm: () => void;
    cost?: Spend;
  } = $props();
  let dismissed = $state(false);
  const translating = $derived(
    status === 'detecting' || status === 'translating',
  );
</script>

{#if !hidden && (!dismissed || warning)}
  <aside lang={t('interfaceLocale')}>
    {#if warning}
      <LimitConfirmation {warning} {confirm} cancel={restore} />
    {:else}
      <div class="row">
        {#if status === 'error'}
          <span class="error" role="alert">{error}</span>
          {#if options}
            <button class="text-button" onclick={options}
              >{t('settings')}</button
            >
          {/if}
          <button class="text-button" onclick={retry}>{t('pageRetry')}</button>
        {:else if status === 'sameLanguage'}
          <span role="status">{t('pageSameLanguage')}</span>
          <button class="text-button" onclick={force}>{t('pageForce')}</button>
        {:else}
          <span role="status" class:activity={translating}>
            {status === 'done'
              ? skipped
                ? t('pageSkipped', String(skipped))
                : t(total ? 'pageDone' : 'pageNoText')
              : total
                ? t('pageProgress', [String(done), String(total)])
                : t('translating')}
          </span>
        {/if}
        {#if cost}<span class="caption">{spendText(cost, 4)}</span>{/if}
        {#if status === 'done' && skipped}
          <button class="text-button" onclick={retry}>{t('pageRetry')}</button>
        {/if}
        <button class="text-button" onclick={restore}>{t('pageRestore')}</button
        >
        <button
          class="text-button dismiss"
          type="button"
          aria-label={t('hideIndicator')}
          title={t('hideIndicator')}
          onclick={() => (dismissed = true)}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            aria-hidden="true"
          >
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      {#if translating && total}
        <progress
          value={done + skipped}
          max={total}
          aria-label={t('translating')}
        ></progress>
      {/if}
    {/if}
  </aside>
{/if}
