<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import { clearDiagnostics, diagnosticsItem } from '../../lib/diagnostics';
  import { t } from '../../lib/i18n';

  let entries = $state<Awaited<ReturnType<typeof diagnosticsItem.getValue>>>(
    [],
  );
  let status = $state('');

  onMount(() => {
    let changed = false;
    const stop = diagnosticsItem.watch((value) => {
      changed = true;
      entries = value;
      status = '';
    });

    void diagnosticsItem
      .getValue()
      .then((value) => {
        if (!changed) entries = value;
      })
      .catch(() => {
        status = t('diagnosticsReadError');
      });

    return stop;
  });

  async function copy() {
    try {
      await navigator.clipboard.writeText(
        JSON.stringify({
          version: browser.runtime.getManifest().version,
          errors: entries,
        }),
      );
      status = t('copied');
    } catch {
      status = t('errorCopy');
    }
  }

  async function clear() {
    try {
      await clearDiagnostics();
      status = t('diagnosticsEmpty');
    } catch {
      status = t('errorSave');
    }
  }
</script>

<h3>{t('diagnosticsTitle')}</h3>
<p>{t('diagnosticsHint')}</p>
<div class="actions">
  <button
    class="secondary"
    type="button"
    disabled={!entries.length}
    onclick={copy}
  >
    {t('diagnosticsCopy')}
  </button>
  <button
    class="text-button"
    type="button"
    disabled={!entries.length}
    onclick={clear}
  >
    {t('diagnosticsClear')}
  </button>
</div>
<p class="caption" role="status">
  {status || (!entries.length ? t('diagnosticsEmpty') : '')}
</p>

<style>
  h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
