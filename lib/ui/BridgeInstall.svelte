<script lang="ts">
  import { t } from '../i18n';

  const command = 'npm run bridge:install';
  let feedback = $state('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      feedback = t('bridgeCommandCopied');
    } catch {
      feedback = t('bridgeCommandCopyError');
    }
  }
</script>

<div class="instruction">
  <p class="caption">{t('bridgeInstallHint')}</p>
  <div class="command">
    <code>{command}</code>
    <button class="secondary" type="button" onclick={copy}>{t('copy')}</button>
  </div>
  {#if feedback}<p class="caption" aria-live="polite">{feedback}</p>{/if}
</div>

<style>
  .instruction {
    display: grid;
    gap: 4px;
    margin-block-start: 4px;
  }
  .command {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  code {
    font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    color: var(--text);
  }
</style>
