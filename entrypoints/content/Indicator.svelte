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
</script>

{#if !hidden}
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
          <span role="status">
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
        <button class="text-button" onclick={restore}
          >{t('pageOriginal')}</button
        >
      </div>
      {#if status === 'detecting' || status === 'translating'}
        <progress
          value={total ? done + skipped : undefined}
          max={total || 1}
          aria-label={t('translating')}
        ></progress>
      {/if}
    {/if}
  </aside>
{/if}
