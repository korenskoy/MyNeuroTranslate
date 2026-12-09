<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../i18n';

  let {
    title,
    description,
    action,
    confirm,
    cancel,
    invoker,
  }: {
    title: string;
    description?: string;
    action: string;
    confirm: () => void;
    cancel: () => void;
    invoker?: HTMLElement;
  } = $props();

  const id = $props.id();
  let dialog: HTMLDialogElement;

  onMount(() => {
    dialog.showModal();
  });

  function close() {
    invoker?.focus({ preventScroll: true });
    if (dialog.returnValue === 'confirm') confirm();
    else cancel();
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby={id}
  aria-describedby={description ? id + '-description' : undefined}
  onclose={close}
>
  <h2 {id}>{title}</h2>
  {#if description}<p id={id + '-description'}>{description}</p>{/if}
  <form method="dialog">
    <button class="secondary" value="cancel">{t('cancel')}</button>
    <button value="confirm">{action}</button>
  </form>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: min(360px, calc(100% - 24px));
    padding: 16px;
    border: 1px solid var(--control);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
    font:
      14px / 1.5 system-ui,
      sans-serif;
    overflow-wrap: anywhere;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.45);
  }
  h2 {
    margin: 0;
    font-size: 16px;
  }
  p {
    margin-top: 8px;
    color: var(--text-muted);
  }
  form {
    display: flex;
    justify-content: end;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 16px;
  }
</style>
