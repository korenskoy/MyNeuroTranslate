<script lang="ts">
  import { t } from '../i18n';
  import type { LimitWarning } from '../usage/accounting';
  import { limitText } from './usage';

  let {
    warning,
    confirm,
    cancel,
  }: {
    warning: LimitWarning;
    confirm: () => void;
    cancel: () => void;
  } = $props();
</script>

<div class="confirmation">
  <span class="warning" role="alert">{limitText(warning)}</span>
  <button class="text-button" onclick={confirm}>{t('limitConfirm')}</button>
  <button class="text-button" onclick={cancel}>{t('cancel')}</button>
</div>

<style>
  .confirmation {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 8px;
  }
</style>
