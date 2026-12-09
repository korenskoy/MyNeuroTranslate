<script lang="ts">
  import { t } from '../i18n';
  import type { LimitWarning } from '../usage/accounting';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import { limitText } from './usage';

  let {
    warning,
    confirm,
    cancel,
    invoker,
  }: {
    warning: LimitWarning;
    confirm: () => void;
    cancel: () => void;
    invoker?: HTMLElement;
  } = $props();
</script>

<ConfirmDialog
  title={t('limitReached')}
  description={limitText(warning)}
  action={t('limitConfirm')}
  {confirm}
  {cancel}
  {invoker}
/>
