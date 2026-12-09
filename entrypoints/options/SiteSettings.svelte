<script lang="ts">
  import { setGlobalAuto, setSiteRule } from '../../lib/auto/controls';
  import { siteOrigin, type SiteChoice } from '../../lib/auto/policy';
  import { t } from '../../lib/i18n';
  import type { Settings } from '../../lib/settings/types';
  import Toggle from '../../lib/ui/Toggle.svelte';

  let {
    settings,
    siteOnly = false,
  }: { settings: Settings; siteOnly?: boolean } = $props();
  let address = $state('');
  let choice = $state<'always' | 'never'>('always');
  let busy = $state(false);
  let error = $state('');
  const origins = $derived(
    [
      ...new Set([
        ...Object.keys(settings.siteRules),
        ...Object.keys(settings.autoAccess.revokedSites),
      ]),
    ].sort(),
  );

  async function save(
    operation: () => Promise<boolean>,
    denied: 'sitePermissionDenied' | 'globalPermissionDenied',
  ) {
    busy = true;
    error = '';
    try {
      const ok = await operation();
      if (!ok) error = t(denied);
      return ok;
    } catch {
      error = t('errorSave');
      return false;
    } finally {
      busy = false;
    }
  }

  function changeRule(origin: string, rule: SiteChoice) {
    return save(() => setSiteRule(origin, rule), 'sitePermissionDenied');
  }

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const origin = siteOrigin(address.trim());
    if (!origin) {
      error = t('siteInvalidOrigin');
      return;
    }
    if (await changeRule(origin, choice)) address = '';
  }
</script>

{#if !siteOnly}
  <h2>{t('sitesSettings')}</h2>
  <Toggle
    label={t('globalAuto')}
    checked={settings.auto.allForeign}
    disabled={busy}
    change={(checked) =>
      void save(() => setGlobalAuto(checked), 'globalPermissionDenied')}
  />
  {#if settings.autoAccess.globalRevoked}<p class="caption">
      {t('globalPermissionRevoked')}
    </p>{/if}
{/if}
<form class="settings-actions" onsubmit={add}>
  <label class="settings-field">
    {t('siteAddress')}
    <input
      type="url"
      placeholder={t('siteAddressExample')}
      bind:value={address}
      required
      disabled={busy}
    />
  </label>
  <label class="settings-field">
    {t('siteRule')}
    <select bind:value={choice} disabled={busy}>
      <option value="always">{t('siteAlways')}</option>
      <option value="never">{t('siteNever')}</option>
    </select>
  </label>
  <button class="secondary" disabled={busy}>{t('add')}</button>
</form>
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if origins.length}
  <ul class="settings-list">
    {#each origins as origin (origin)}
      {@const revoked = settings.autoAccess.revokedSites[origin]}
      <li>
        <div class="site">
          <strong>{origin}</strong>
          <p class="caption">
            {t(
              settings.siteRules[origin] === 'never'
                ? 'siteNever'
                : 'siteAlways',
            )}
            · {t(
              revoked
                ? 'sitePermissionRevoked'
                : settings.siteRules[origin] === 'never'
                  ? 'sitePermissionUnneeded'
                  : 'sitePermissionGranted',
            )}
          </p>
        </div>
        {#if revoked}
          <button
            class="secondary"
            disabled={busy}
            onclick={() => void changeRule(origin, 'always')}
            >{t('grantSiteAccess')}</button
          >
        {/if}
        <button
          class="text-button"
          disabled={busy}
          aria-label={t('removeItem', origin)}
          onclick={() => void changeRule(origin, 'manual')}
          >{t('delete')}</button
        >
      </li>
    {/each}
  </ul>
{:else}
  <p class="caption">{t('emptySites')}</p>
{/if}

<style>
  .site {
    overflow-wrap: anywhere;
    margin-inline-end: auto;
  }
</style>
