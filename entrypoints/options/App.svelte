<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { browser } from 'wxt/browser';
  import {
    failureText,
    interfaceLocale,
    sameLanguage,
    t,
  } from '../../lib/i18n';
  import { isEngine, type EngineInfo } from '../../lib/messaging/native';
  import { sendRuntime } from '../../lib/messaging/protocol';
  import { apiUrl, presets } from '../../lib/providers/presets';
  import type { ModelInfo } from '../../lib/providers/types';
  import {
    settingsItem,
    updateSettings,
    withSettingsLock,
  } from '../../lib/settings';
  import { secretsItem } from '../../lib/settings/secrets';
  import {
    anthropicEfforts,
    reasoningEfforts,
    type Preset,
    type Price,
    type ProviderProfile,
    type Settings,
  } from '../../lib/settings/types';
  import UsageSettings from './UsageSettings.svelte';
  import PreferenceSettings from './PreferenceSettings.svelte';
  import SiteSettings from './SiteSettings.svelte';
  import GlossarySettings from './GlossarySettings.svelte';
  import BridgeInstall from '../../lib/ui/BridgeInstall.svelte';
  import ConfirmDialog from '../../lib/ui/ConfirmDialog.svelte';
  import { modelPrice } from '../../lib/usage/prices';

  const sections = {
    providers: 'providers',
    languages: 'languagesSettings',
    display: 'displaySettings',
    sites: 'sitesSettings',
    glossary: 'glossarySettings',
    cache: 'cacheSettings',
    usage: 'usageSettings',
    about: 'aboutSettings',
    welcome: 'welcomeSettings',
  } as const;
  type Section = keyof typeof sections;

  function getSection(): Section {
    const hash = location.hash.slice(1);
    return Object.hasOwn(sections, hash) ? (hash as Section) : 'providers';
  }

  const welcomeSteps = [
    'welcomeStart',
    'welcomeConnection',
    'displaySettings',
    'welcomeSiteRule',
    'welcomeReady',
  ] as const;
  let settings = $state<Settings>();
  let section = $state(getSection());
  let step = $state(0);
  const welcome = $derived(section === 'welcome');
  let profile = $state<ProviderProfile>();
  const canAdvance = $derived(
    Boolean(
      settings &&
      (step !== 0 ||
        !sameLanguage(settings.targetLang, 'en') ||
        settings.secondLang) &&
      (step !== 1 ||
        (!profile &&
          settings.profiles.some(({ id }) => id === settings?.pageProfileId))),
    ),
  );
  let stepHeading = $state<HTMLHeadingElement>();

  async function advance(delta: number) {
    if (step + delta === welcomeSteps.length) {
      location.hash = '#providers';
      step = 0;
      return;
    }
    step += delta;
    await tick();
    stepHeading?.focus();
  }
  let original = $state<ProviderProfile>();
  let inputPrice = $state<number>();
  let outputPrice = $state<number>();
  let apiKey = $state('');
  let showKey = $state(false);
  let manual = $state(false);
  let search = $state('');
  let models = $state<ModelInfo[]>();
  let status = $state('');
  let error = $state('');
  let networkError = $state(false);
  let busy = $state<'listModels' | 'testProfile' | 'save' | 'bridgeStatus'>();
  let bridgeVersion = $state('');
  let engine = $state<EngineInfo>();
  let bridgeMissing = $state(false);
  let needsPermission = $state(false);
  let bridgeChecked = $state(false);
  let formTitle = $state<HTMLHeadingElement>();
  let listTitle = $state<HTMLHeadingElement>();
  let deletion = $state<{ item: ProviderProfile; invoker: HTMLElement }>();
  let requestId = 0;

  const preset = $derived(profile && presets[profile.preset]);
  const address = $derived(apiUrl(profile?.baseUrl));
  const standardPrice = $derived(
    profile &&
      modelPrice({ ...profile, price: undefined }, profile.model.trim()),
  );
  const local = $derived(preset?.kind === 'local');
  const canConnect = $derived(
    Boolean(
      profile &&
      (preset?.kind === 'mock' ||
        address ||
        (local &&
          engine?.models.length &&
          (engine.authorized || profile.preset === 'opencode'))) &&
      (preset?.key !== 'required' || apiKey.trim()),
    ),
  );
  const selectedModel = $derived(
    models?.find(({ id }) => id === profile?.model),
  );
  const manualPrice = $derived(
    profile?.kind === 'openai-compatible' &&
      profile.model.trim() &&
      !selectedModel?.price &&
      !standardPrice,
  );
  const efforts = $derived(selectedModel?.efforts ?? anthropicEfforts);
  const filtered = $derived(
    models?.filter(({ id, name }) =>
      (id + ' ' + (name ?? ''))
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
    ) ?? [],
  );
  const displayedModels = $derived(
    selectedModel && !filtered.includes(selectedModel)
      ? [selectedModel, ...filtered]
      : filtered,
  );
  const usd = new Intl.NumberFormat(interfaceLocale(), {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 6,
  });

  onMount(() => {
    const stopWatching = settingsItem.watch((value) => {
      if (value) settings = value;
    });
    void settingsItem
      .getValue()
      .then((value) => {
        settings = value;
      })
      .catch(() => {
        error = t('errorSave');
      });
    return stopWatching;
  });

  function label(id: Preset) {
    if (id === 'codex') return t('localCodex');
    if (id === 'opencode') return t('localOpenCode');
    return id === 'custom' ? t('customProvider') : (presets[id]?.label ?? id);
  }

  function resetStatus() {
    requestId += 1;
    status = '';
    error = '';
    networkError = false;
  }

  function resetCatalog() {
    resetStatus();
    models = undefined;
    search = '';
    bridgeVersion = '';
    engine = undefined;
    bridgeMissing = false;
    bridgeChecked = false;
    needsPermission = false;
  }

  function changeConnection() {
    if (profile && !manual) profile.model = '';
    inputPrice = undefined;
    outputPrice = undefined;
    resetCatalog();
  }

  async function edit(current?: ProviderProfile) {
    resetCatalog();
    original = current ? $state.snapshot(current) : undefined;
    inputPrice = current?.price?.inputPer1M;
    outputPrice = current?.price?.outputPer1M;
    try {
      apiKey = current
        ? ((await secretsItem.getValue())[current.id] ?? '')
        : '';
    } catch {
      error = t('errorSave');
      return;
    }
    showKey = false;
    manual = Boolean(current && current.kind !== 'local');
    profile = current
      ? $state.snapshot(current)
      : {
          id: crypto.randomUUID(),
          preset: 'anthropic',
          kind: 'anthropic',
          baseUrl: presets.anthropic?.baseUrl,
          name: '',
          model: '',
          params: {},
        };
    await tick();
    formTitle?.focus();
    if (profile?.kind === 'local') void checkBridge();
  }

  async function closeForm() {
    resetCatalog();
    profile = undefined;
    original = undefined;
    apiKey = '';
    await tick();
    listTitle?.focus();
  }

  function changePreset(value: Preset) {
    const next = presets[value];
    if (!profile || !next) return;
    profile = {
      ...profile,
      preset: value,
      kind: next.kind,
      baseUrl: next.baseUrl,
      model: '',
      params:
        value === 'ollama' || next.kind === 'local'
          ? { maxConcurrency: 1 }
          : {},
    };
    apiKey = '';
    inputPrice = undefined;
    outputPrice = undefined;
    showKey = false;
    manual = false;
    resetCatalog();
    if (next.kind === 'local') void checkBridge();
  }

  function chooseModel(value: string) {
    if (!profile) return;
    if (profile.model !== value) {
      inputPrice = undefined;
      outputPrice = undefined;
    }
    resetStatus();
    profile.model = value;
    const model = models?.find(({ id }) => id === value);
    if (local && !model?.variants?.includes(profile.params.localEffort ?? ''))
      delete profile.params.localEffort;
    if (
      model?.efforts &&
      profile.params.effort &&
      !model.efforts.includes(profile.params.effort)
    )
      delete profile.params.effort;
  }

  function priceText(price: Price) {
    return t('pricePerMillion', [
      usd.format(price.inputPer1M),
      usd.format(price.outputPer1M),
    ]);
  }

  function currentProfile() {
    if (!profile) return;
    const value = $state.snapshot(profile);
    value.name = value.name.trim();
    value.model = value.model.trim();
    value.baseUrl = address?.href;
    value.price =
      selectedModel?.price ??
      standardPrice ??
      (manualPrice && inputPrice !== undefined && outputPrice !== undefined
        ? { inputPer1M: inputPrice, outputPer1M: outputPrice }
        : undefined);
    return value;
  }

  async function command(type: 'listModels' | 'testProfile') {
    const value = currentProfile();
    if (!value || !canConnect || busy) return;
    resetStatus();
    const id = requestId;
    busy = type;
    try {
      const request = {
        profile: value,
        apiKey: preset?.key ? apiKey.trim() : '',
      };
      const response = await sendRuntime({ type, ...request });
      if (id !== requestId) return;
      if (!response.ok) {
        error = failureText(response.error);
        networkError =
          response.error.code === 'network' &&
          response.error.message === 'network';
      } else if ('models' in response.value) {
        models = response.value.models;
        if (
          profile &&
          !manual &&
          !models.some(({ id }) => id === profile?.model)
        )
          profile.model = '';
      } else if ('latencyMs' in response.value) {
        status = t('testSuccess', String(response.value.latencyMs));
      }
    } catch {
      if (id === requestId) error = t('errorServer');
    } finally {
      busy = undefined;
    }
  }

  async function checkBridge(requestAccess = false) {
    const value = currentProfile();
    if (value?.kind !== 'local' || !isEngine(value.preset) || busy) return;
    resetStatus();
    const id = requestId;
    busy = 'bridgeStatus';
    bridgeMissing = false;
    try {
      const permission = { permissions: ['nativeMessaging' as const] };
      const granted = requestAccess
        ? await browser.permissions.request(permission)
        : await browser.permissions.contains(permission);
      if (id !== requestId) return;
      needsPermission = !granted;
      if (!granted) {
        if (requestAccess) error = t('permissionDenied');
        return;
      }
      const response = await sendRuntime({
        type: 'bridgeStatus',
        profile: value,
        apiKey: '',
      });
      if (id !== requestId) return;
      if (!response.ok) {
        bridgeMissing = response.error.code === 'bridge_missing';
        if (response.error.message === 'native_permission')
          needsPermission = true;
        if (!bridgeMissing) error = failureText(response.error);
        bridgeVersion = '';
        engine = undefined;
        models = undefined;
        return;
      }
      bridgeVersion = response.value.bridge.version;
      engine = response.value.bridge.engines[value.preset];
      models = engine?.models.length ? engine.models : undefined;
      if (engine?.error && engine.error !== 'engine_missing')
        error = failureText({ code: engine.error, message: engine.error });
      if (profile && models && !models.some(({ id }) => id === profile?.model))
        profile.model = '';
    } catch {
      if (id === requestId) error = t('errorServer');
    } finally {
      if (id === requestId) bridgeChecked = true;
      busy = undefined;
    }
  }

  async function allowAccess() {
    if (!address) return;
    const hostPattern = address.protocol + '//' + address.hostname + '/*';
    try {
      if (await browser.permissions.request({ origins: [hostPattern] }))
        await command(preferredRetry);
      else error = t('permissionDenied');
    } catch {
      error = t('permissionDenied');
    }
  }

  let preferredRetry: 'listModels' | 'testProfile' = 'listModels';

  async function save() {
    const value = currentProfile();
    if (
      !value?.name ||
      !value.model ||
      !canConnect ||
      busy ||
      (welcome && !status)
    )
      return;
    resetStatus();
    busy = 'save';
    try {
      settings = await withSettingsLock(async () => {
        const stored = await settingsItem.getValue();
        const secrets = await secretsItem.getValue();
        const nextSecrets = { ...secrets };
        if (preset?.key && apiKey.trim()) nextSecrets[value.id] = apiKey.trim();
        else delete nextSecrets[value.id];
        const existing = stored.profiles.some(({ id }) => id === value.id);
        const profiles = existing
          ? stored.profiles.map((item) => (item.id === value.id ? value : item))
          : [...stored.profiles, value];
        const next = {
          ...stored,
          profiles,
          pageProfileId:
            !stored.pageProfileId && (welcome || stored.profiles.length === 0)
              ? value.id
              : stored.pageProfileId,
          popupProfileId:
            !stored.popupProfileId && (welcome || stored.profiles.length === 0)
              ? value.id
              : stored.popupProfileId,
        };
        await secretsItem.setValue(nextSecrets);
        try {
          await settingsItem.setValue(next);
        } catch (reason) {
          await secretsItem.setValue(secrets);
          throw reason;
        }
        return next;
      });
      await closeForm();
    } catch {
      error = t('errorSave');
    } finally {
      busy = undefined;
    }
  }

  async function remove(value: ProviderProfile) {
    try {
      settings = await withSettingsLock(async () => {
        const current = await settingsItem.getValue();
        const secrets = await secretsItem.getValue();
        const next = {
          ...current,
          profiles: current.profiles.filter(({ id }) => id !== value.id),
          pageProfileId:
            current.pageProfileId === value.id ? '' : current.pageProfileId,
          popupProfileId:
            current.popupProfileId === value.id ? '' : current.popupProfileId,
        };
        const nextSecrets = { ...secrets };
        delete nextSecrets[value.id];
        await secretsItem.setValue(nextSecrets);
        try {
          await settingsItem.setValue(next);
        } catch (reason) {
          await secretsItem.setValue(secrets);
          throw reason;
        }
        return next;
      });
      await tick();
      (listTitle ?? stepHeading)?.focus();
    } catch {
      error = t('errorSave');
    }
  }

  async function chooseProfile(
    field: 'pageProfileId' | 'popupProfileId',
    id: string,
  ) {
    try {
      settings = await updateSettings((current) => ({
        ...current,
        [field]:
          id && current.profiles.some((item) => item.id === id) ? id : '',
      }));
    } catch {
      error = t('errorSave');
    }
  }
</script>

<svelte:window
  onhashchange={() => {
    section = getSection();
  }}
/>
<header><h1>{t('extensionName')}</h1></header>
<div class="layout">
  <nav aria-label={t('settings')}>
    {#each Object.entries(sections) as [id, title] (id)}
      <a href={'#' + id} aria-current={section === id ? 'page' : undefined}
        >{t(title)}</a
      >
    {/each}
  </nav>
  <main id={section}>
    {#if welcome}
      <h2>{t('welcomeSettings')}</h2>
      <ol class="steps" aria-label={t('welcomeSettings')}>
        {#each welcomeSteps as title, index (title)}
          <li aria-current={index === step ? 'step' : undefined}>
            <span class="step-number">{index + 1}</span><span>{t(title)}</span>
          </li>
        {/each}
      </ol>
      <h3 bind:this={stepHeading} tabindex="-1">{t(welcomeSteps[step]!)}</h3>
    {/if}
    {#if section === 'cache' || section === 'usage'}
      {#if settings}{#key section}<UsageSettings
            {settings}
            {section}
          />{/key}{/if}
    {:else if section === 'languages' || section === 'display'}
      {#if settings}{#key section}<PreferenceSettings
            {settings}
            {section}
          />{/key}{/if}
    {:else if section === 'sites'}
      {#if settings}<SiteSettings {settings} />{/if}
    {:else if section === 'glossary'}
      {#if settings}<GlossarySettings target={settings.targetLang} />{/if}
    {:else if section === 'about'}
      <h2>{t('aboutSettings')}</h2>
      <p class="caption">
        {t('aboutVersion', browser.runtime.getManifest().version)}
      </p>
      <p>{t('aboutData')}</p>
      <p>{t('aboutLocalData')}</p>
    {:else if welcome && step !== 1}
      {#if settings}
        {#if step === 0}
          <PreferenceSettings {settings} section="welcomeLanguage" />
          {#if !canAdvance}<p class="caption">
              {t('welcomeSelectSecond')}
            </p>{/if}
        {:else if step === 2}
          <PreferenceSettings {settings} section="welcomeDisplay" />
        {:else if step === 3}
          <SiteSettings {settings} siteOnly />
        {:else}
          <p>{t('welcomeOpenArticle')}</p>
          <PreferenceSettings {settings} section="welcomeLimit" />
        {/if}
      {/if}
    {:else if profile}
      <h2 id="profile-form-title" bind:this={formTitle} tabindex="-1">
        {original ? t('editProfile') : t('addProfile')}
      </h2>
      <form
        aria-labelledby="profile-form-title"
        onsubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div class="field">
          <label for="preset">{t('preset')}</label>
          <select
            id="preset"
            value={profile.preset}
            onchange={(event) =>
              changePreset(event.currentTarget.value as Preset)}
            disabled={Boolean(busy)}
          >
            {#each Object.keys(presets) as id (id)}<option value={id}
                >{label(id as Preset)}</option
              >{/each}
          </select>
        </div>
        <div class="field">
          <label for="name">{t('profileName')}</label>
          <input
            id="name"
            bind:value={profile.name}
            required
            disabled={busy === 'save'}
          />
        </div>
        {#if local}
          <div class="field">
            {#if bridgeVersion && engine}
              <p class="caption" aria-live="polite">
                {t('bridgeVersion', bridgeVersion)} · {label(
                  profile.preset,
                )}{engine.version ? ' ' + engine.version : ''}
                · {t(
                  !engine.found
                    ? 'localNotFound'
                    : engine.authorized
                      ? 'localAuthorized'
                      : profile.preset === 'opencode' && engine.models.length
                        ? 'localFreeModels'
                        : 'localNotAuthorized',
                )}
              </p>
              {#if !engine.found || !engine.authorized}
                <p class="caption">
                  {t(
                    !engine.found
                      ? 'localInstallEngine'
                      : profile.preset === 'codex'
                        ? 'localCodexLogin'
                        : 'localOpenCodeLogin',
                  )}
                </p>
              {/if}
            {/if}
            {#if bridgeMissing && !needsPermission}
              <div role="status">
                <p>{t('bridgeMissing')}</p>
                <BridgeInstall />
              </div>
            {/if}
            {#if !engine?.authorized}
              <button
                class="secondary"
                type="button"
                disabled={Boolean(busy)}
                onclick={() => void checkBridge(needsPermission)}
                >{busy === 'bridgeStatus'
                  ? t('loading')
                  : needsPermission
                    ? t('allowLocalBridge')
                    : bridgeChecked
                      ? t('checkAgain')
                      : t('checkBridge')}</button
              >
            {/if}
          </div>
        {:else if preset?.kind !== 'mock'}
          <div class="field">
            <label for="address">{t('apiAddress')}</label>
            <input
              id="address"
              type="url"
              autocomplete="off"
              spellcheck="false"
              bind:value={profile.baseUrl}
              required
              disabled={Boolean(busy)}
              oninput={changeConnection}
            />
          </div>
        {/if}
        {#if preset?.key}
          <div class="field">
            <label for="api-key">{t('apiKey')}</label>
            <div class="key-row">
              <input
                id="api-key"
                class="mono"
                type={showKey ? 'text' : 'password'}
                autocomplete="off"
                spellcheck="false"
                bind:value={apiKey}
                required={preset.key === 'required'}
                disabled={Boolean(busy)}
                oninput={changeConnection}
              />
              <button
                class="secondary"
                type="button"
                onclick={() => {
                  showKey = !showKey;
                }}>{showKey ? t('hide') : t('show')}</button
              >
            </div>
          </div>
        {/if}

        {#if !local || models}
          <div class="field">
            {#if manual}
              <label for="manual-model">{t('model')}</label>
              <input
                id="manual-model"
                class="mono"
                required
                spellcheck="false"
                value={profile.model}
                disabled={Boolean(busy)}
                oninput={(event) => chooseModel(event.currentTarget.value)}
              />
              <button
                class="text-button"
                type="button"
                disabled={Boolean(busy)}
                onclick={() => {
                  manual = false;
                  if (!models && canConnect) {
                    preferredRetry = 'listModels';
                    void command('listModels');
                  }
                }}>{t('chooseModel')}</button
              >
            {:else}
              {#if models}
                <label for="model-search">{t('findModel')}</label>
                <input id="model-search" type="search" bind:value={search} />
                <label for="model">{t('model')}</label>
                <select
                  id="model"
                  required
                  value={profile.model}
                  disabled={Boolean(busy)}
                  onchange={(event) => chooseModel(event.currentTarget.value)}
                >
                  <option value="" disabled>{t('modelChoice')}</option>
                  {#each displayedModels as item (item.id)}
                    <option value={item.id}
                      >{item.name && item.name !== item.id
                        ? item.name + ' · '
                        : ''}{item.id}{item.price
                        ? ' · ' + priceText(item.price)
                        : ''}</option
                    >
                  {/each}
                </select>
                {#if filtered.length === 0}<p class="caption">
                    {t('noModels')}
                  </p>{/if}
              {:else}
                <button
                  class="secondary"
                  type="button"
                  disabled={!canConnect || Boolean(busy)}
                  onclick={() => {
                    preferredRetry = 'listModels';
                    void command('listModels');
                  }}
                  >{busy === 'listModels'
                    ? t('loading')
                    : t('loadModels')}</button
                >
              {/if}
              {#if !local}<button
                  class="text-button"
                  type="button"
                  disabled={Boolean(busy)}
                  onclick={() => {
                    manual = true;
                  }}>{t('manualModel')}</button
                >{/if}
            {/if}
            {#if selectedModel?.price?.longContext}
              <p class="caption">
                {t('longContextPrice', [
                  new Intl.NumberFormat(interfaceLocale()).format(
                    selectedModel.price.longContext.overTokens,
                  ),
                  priceText(selectedModel.price.longContext),
                ])}
              </p>
            {/if}
          </div>
        {/if}

        {#if local && selectedModel?.variants?.length}
          <div class="field">
            <label for="effort">{t('localEffort')}</label>
            <select
              id="effort"
              name="effort"
              bind:value={profile.params.localEffort}
              disabled={Boolean(busy)}
            >
              <option value={undefined}>{t('providerDefault')}</option>
              {#each selectedModel.variants as value (value)}<option {value}
                  >{value}</option
                >{/each}
            </select>
          </div>
        {:else if profile.preset === 'anthropic' && profile.model && efforts.length}
          <div class="field">
            <label for="effort">{t('effort')}</label>
            <select
              id="effort"
              value={profile.params.effort ?? ''}
              disabled={Boolean(busy)}
              onchange={(event) => {
                if (profile)
                  profile.params.effort = efforts.find(
                    (value) => value === event.currentTarget.value,
                  );
                resetStatus();
              }}
            >
              <option value=""
                >{t(
                  efforts.includes('low') ? 'defaultEffort' : 'providerDefault',
                )}</option
              >
              {#each efforts as value (value)}<option {value}>{value}</option
                >{/each}
            </select>
          </div>
        {:else if preset?.reasoning && profile.model}
          <div class="field">
            <label for="effort">{t('reasoningEffort')}</label>
            <select
              id="effort"
              value={profile.params.reasoningEffort ?? ''}
              disabled={Boolean(busy)}
              onchange={(event) => {
                if (profile)
                  profile.params.reasoningEffort = reasoningEfforts.find(
                    (value) => value === event.currentTarget.value,
                  );
                resetStatus();
              }}
            >
              <option value="">{t('providerDefault')}</option>
              {#each reasoningEfforts as value (value)}<option {value}
                  >{value}</option
                >{/each}
            </select>
          </div>
        {/if}

        {#if manualPrice}
          <div class="assignments">
            <label class="field">
              {t('inputPrice')}
              <input
                type="number"
                min="0"
                step="any"
                required={outputPrice !== undefined}
                bind:value={inputPrice}
                disabled={Boolean(busy)}
              />
            </label>
            <label class="field">
              {t('outputPrice')}
              <input
                type="number"
                min="0"
                step="any"
                required={inputPrice !== undefined}
                bind:value={outputPrice}
                disabled={Boolean(busy)}
              />
            </label>
          </div>
        {/if}
        <div class="actions">
          <button
            type="submit"
            disabled={!profile.name.trim() ||
              !profile.model.trim() ||
              !canConnect ||
              (welcome && !status) ||
              Boolean(busy)}>{t('save')}</button
          >
          <button
            class="secondary"
            type="button"
            disabled={!profile.model.trim() || !canConnect || Boolean(busy)}
            onclick={() => {
              preferredRetry = 'testProfile';
              void command('testProfile');
            }}
            >{busy === 'testProfile' ? t('testing') : t('testProfile')}</button
          >
          <button
            class="text-button"
            type="button"
            disabled={busy === 'save'}
            onclick={closeForm}>{t('cancel')}</button
          >
        </div>
        {#if status}<p role="status">{status}</p>{/if}
        {#if error}<p role="alert" class="error">{error}</p>{/if}
        {#if networkError && address}<button
            class="secondary"
            type="button"
            onclick={allowAccess}>{t('grantAccess')}</button
          >{/if}
      </form>
    {:else}
      {#if welcome && !canAdvance}<p>{t('welcomeConnectionHint')}</p>{/if}
      <div class="heading-row">
        {#if !welcome}<h2 bind:this={listTitle} tabindex="-1">
            {t('providers')}
          </h2>{/if}
        {#if settings && (!welcome || !canAdvance)}<button
            type="button"
            onclick={() => edit()}>{t('addProfile')}</button
          >{/if}
      </div>
      {#if error}<p role="alert" class="error">{error}</p>{/if}
      {#if settings?.profiles.length}
        <ul>
          {#each settings.profiles as item (item.id)}
            <li>
              <div>
                <strong>{item.name}</strong>
                <p class="caption">{label(item.preset)} · {item.model}</p>
                {#if item.kind !== 'mock'}
                  <p class="caption">
                    {t(
                      item.kind === 'local'
                        ? 'localConnection'
                        : 'cloudConnection',
                    )}
                  </p>
                {/if}
              </div>
              <div class="actions">
                <button
                  class="secondary"
                  type="button"
                  aria-label={t('editProfile') + ' · ' + item.name}
                  onclick={() => edit(item)}>{t('edit')}</button
                >
                <button
                  class="text-button danger"
                  type="button"
                  aria-label={t('deleteProfile', item.name)}
                  onclick={(event) =>
                    (deletion = { item, invoker: event.currentTarget })}
                  >{t('delete')}</button
                >
              </div>
            </li>
          {/each}
        </ul>
        <div class="assignments">
          <div class="field">
            <label for="page-profile">{t('pageProfile')}</label>
            <select
              id="page-profile"
              value={settings.pageProfileId}
              onchange={(event) =>
                chooseProfile('pageProfileId', event.currentTarget.value)}
            >
              <option value="">{t('none')}</option>
              {#each settings.profiles as item (item.id)}<option value={item.id}
                  >{item.name}</option
                >{/each}
            </select>
          </div>
          <div class="field">
            <label for="popup-profile">{t('popupProfile')}</label>
            <select
              id="popup-profile"
              value={settings.popupProfileId}
              onchange={(event) =>
                chooseProfile('popupProfileId', event.currentTarget.value)}
            >
              <option value="">{t('none')}</option>
              {#each settings.profiles as item (item.id)}<option value={item.id}
                  >{item.name}</option
                >{/each}
            </select>
          </div>
        </div>
      {:else if settings}
        <p class="caption">{t('emptyProfiles')}</p>
      {/if}
    {/if}
    {#if welcome}
      <div class="actions welcome-actions">
        {#if step > 0}
          <button
            class="secondary"
            disabled={Boolean(busy)}
            onclick={() => void advance(-1)}>{t('welcomeBack')}</button
          >
        {/if}
        {#if !profile || step !== 1}
          <button disabled={!canAdvance} onclick={() => void advance(1)}>
            {t(
              step === welcomeSteps.length - 1
                ? 'welcomeFinish'
                : 'welcomeNext',
            )}
          </button>
        {/if}
        <a href="#providers">{t('welcomeClose')}</a>
      </div>
    {/if}
    {#if deletion}
      <ConfirmDialog
        title={t('confirmDelete', deletion.item.name)}
        action={t('delete')}
        invoker={deletion.invoker}
        confirm={() => {
          const item = deletion?.item;
          deletion = undefined;
          if (item) void remove(item);
        }}
        cancel={() => (deletion = undefined)}
      />
    {/if}
  </main>
</div>

<style>
  header {
    border-bottom: 1px solid var(--border);
  }
  header h1 {
    box-sizing: border-box;
    max-width: 1280px;
    margin-inline: auto;
    padding: 16px 24px;
    font-size: 1.125rem;
    letter-spacing: -0.035em;
  }
  .layout {
    box-sizing: border-box;
    display: grid;
    grid-template-columns: 200px minmax(0, 1fr);
    max-width: 1280px;
    margin: 24px auto;
    border: 1px solid var(--border);
    border-radius: 8px;
  }
  nav {
    padding: 16px 12px;
    border-inline-end: 1px solid var(--border);
    background: var(--surface-muted);
  }
  nav a {
    display: block;
    padding: 8px 12px;
    border-radius: 6px;
    border: 1px solid transparent;
    color: var(--text-muted);
    text-decoration: none;
    font-weight: 500;
  }
  nav a:is(:hover, [aria-current='page']) {
    background: var(--surface);
    color: var(--text);
    border-color: var(--border);
  }
  nav a[aria-current='page'] {
    font-weight: 650;
  }
  main {
    min-width: 0;
    display: grid;
    gap: 16px;
    align-content: start;
    padding: 24px 32px;
  }
  h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }
  .steps {
    list-style: none;
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 4px;
    margin: 0;
    padding: 0;
    border-bottom: 1px solid var(--border);
    color: var(--text-muted);
  }
  .steps li {
    display: grid;
    place-items: center;
    justify-content: center;
    text-align: center;
    gap: 4px;
    border: 0;
    font-size: 12px;
  }
  .step-number {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 1px solid var(--control);
    border-radius: 50%;
  }
  .steps li[aria-current='step'] {
    color: var(--text);
    font-weight: 650;
  }
  li[aria-current='step'] .step-number {
    color: var(--action-text);
    background: var(--action);
    border-color: var(--action);
  }
  .welcome-actions {
    margin-block-start: 8px;
  }
  .welcome-actions a {
    color: var(--text-muted);
    margin-inline-start: 8px;
  }
  form {
    max-width: 540px;
    display: grid;
    gap: 16px;
    justify-items: start;
  }
  .field {
    display: grid;
    gap: 4px;
    width: 100%;
  }
  .field button {
    justify-self: start;
  }
  .key-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
  }
  .heading-row,
  li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .mono {
    font-family: var(--font-mono);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    border-block-start: 1px solid var(--border);
  }
  li {
    padding-block: 12px;
    border-block-end: 1px solid var(--border);
    overflow-wrap: anywhere;
  }
  strong {
    font-weight: 600;
  }
  .assignments {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
  }
  button.danger {
    color: var(--danger);
  }
  @media (max-width: 620px) {
    .layout {
      grid-template-columns: minmax(0, 1fr);
      margin: 0;
    }
    nav {
      display: flex;
      flex-wrap: wrap;
      border-inline-end: 0;
      border-bottom: 1px solid var(--border);
    }
    main {
      padding: 16px;
    }
    .assignments {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
