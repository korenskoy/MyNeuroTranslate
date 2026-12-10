import {
  isAutoChange,
  reconcileAuto,
  registerAutoTranslation,
} from '../lib/auto/registrations';
import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import {
  isRuntimeRequest,
  isPageCommand,
  isTextRequest,
  sendTextResponse,
  textPortName,
  type RuntimeRequest,
  type TextRequest,
} from '../lib/messaging/protocol';
import { registerTabTranslation } from '../lib/messaging/tab-translation';
import { createProvider } from '../lib/providers';
import { isEngine } from '../lib/messaging/native';
import { bridgeStatus } from '../lib/providers/local';
import { normalizeError, ProviderError } from '../lib/providers/errors';
import { recordDiagnostic } from '../lib/diagnostics';
import { settingsItem, withSettingsLock } from '../lib/settings';
import { secretsItem } from '../lib/settings/secrets';
import type { Preset } from '../lib/settings/types';
import { maxTextLength, textPrompt } from '../lib/translate/prompt';
import { translationCache, translationKey } from '../lib/cache/translations';
import { charges, spend } from '../lib/usage/accounting';
import {
  checkLimit,
  cleanUsage,
  recordCharges,
  recordHits,
} from '../lib/usage/storage';

async function runCommand(request: RuntimeRequest, privateWindow: boolean) {
  const signal = AbortSignal.timeout(30_000);
  try {
    if (request.type === 'bridgeStatus') {
      const engine = request.profile.preset;
      if (request.profile.kind !== 'local' || !isEngine(engine))
        throw new ProviderError('bad_output');
      const bridge = await bridgeStatus(engine, signal);
      const error = bridge.engines[engine]?.error;

      if (error)
        await recordDiagnostic(
          request.type,
          engine,
          new ProviderError(error),
          privateWindow,
        );

      return { ok: true, value: { bridge } };
    }
    const provider = await createProvider(request.profile, request.apiKey);
    const value =
      request.type === 'listModels'
        ? { models: await provider.listModels(signal) }
        : {
            latencyMs: await provider.test(signal, (prompt, output, usage) =>
              recordCharges(
                request.profile,
                charges(request.profile, prompt, output, usage),
              ).catch(() => {}),
            ),
          };
    return { ok: true, value };
  } catch (error) {
    const failure = signal.aborted
      ? new ProviderError('timeout')
      : normalizeError(error);
    await recordDiagnostic(
      request.type,
      request.profile.preset,
      failure,
      privateWindow,
    );
    const { code, message } = failure;
    return { ok: false, error: { code, message } };
  }
}

async function runTranslation(
  port: Browser.runtime.Port,
  request: TextRequest,
  signal: AbortSignal,
) {
  let privateWindow = true;
  let preset: Preset | undefined;

  try {
    if (!request.text.trim()) throw new ProviderError('bad_output');
    if (request.text.length > maxTextLength)
      throw new ProviderError('too_long');
    let target: string;
    let prompt;
    try {
      if (request.target.length > 64) throw new RangeError();
      target = new Intl.Locale(request.target).baseName;
      prompt = textPrompt(request.text, target);
    } catch {
      throw new ProviderError('bad_output');
    }
    const { profile, key, settings } = await withSettingsLock(async () => {
      const settings = await settingsItem.getValue();
      const profile = settings.profiles.find(
        ({ id }) => id === settings.popupProfileId,
      );
      const secrets = await secretsItem.getValue();
      return {
        profile,
        settings,
        key: profile ? (secrets[profile.id] ?? '') : '',
      };
    });
    signal.throwIfAborted();
    if (!profile?.model) throw new ProviderError('bad_output');
    const warning = request.confirmed
      ? undefined
      : await checkLimit(settings.limits, profile);
    if (warning) {
      sendTextResponse(port, { type: 'limit', warning });
      return;
    }
    const [tab] = await browser.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    privateWindow =
      browser.extension.inIncognitoContext ||
      Boolean(port.sender?.tab?.incognito || tab?.incognito);
    preset = profile.preset;
    const cacheKey = settings.cache.enabled
      ? await translationKey('text', profile, target, request.text)
      : undefined;
    if (cacheKey) {
      const hits = await translationCache
        .read([cacheKey], settings.cache, privateWindow)
        .catch(() => undefined);
      const hit = hits?.get(cacheKey);
      if (hit) {
        await recordHits(1, hit.savedUsd, privateWindow).catch(() => {});
        signal.throwIfAborted();
        sendTextResponse(port, { type: 'delta', text: hit.dst });
        sendTextResponse(port, { type: 'done' });
        return;
      }
    }
    const provider = await createProvider(profile, key);
    let translated = '';
    for (let attempt = 0; ; attempt += 1) {
      try {
        for await (const event of provider.stream(prompt, signal)) {
          signal.throwIfAborted();
          if (event.type === 'text') {
            sendTextResponse(port, { type: 'delta', text: event.text });
            translated += event.text;
          } else {
            const items = charges(profile, prompt, translated, event.usage);
            if (cacheKey && translated.trim() && !privateWindow)
              await withSettingsLock(async () =>
                translationCache.write(
                  new Map([
                    [cacheKey, { dst: translated, savedUsd: spend(items).usd }],
                  ]),
                  (await settingsItem.getValue()).cache,
                  false,
                ),
              ).catch(() => {});
            await recordCharges(profile, items).catch(() => {});
            signal.throwIfAborted();
            sendTextResponse(port, { type: 'done', usage: event.usage });
            return;
          }
        }
        throw new ProviderError('server');
      } catch (error) {
        if (error instanceof ProviderError && error.usage)
          await recordCharges(
            profile,
            charges(profile, prompt, translated, error.usage),
          ).catch(() => {});
        if (
          translated ||
          attempt === 2 ||
          !(error instanceof ProviderError) ||
          error.code !== 'server' ||
          error.message !== 'stream_interrupted'
        )
          throw error;
      }
    }
  } catch (error) {
    if (!signal.aborted) {
      const failure = normalizeError(error, signal);
      await recordDiagnostic('text', preset, failure, privateWindow);
      const { code, message } = failure;
      sendTextResponse(port, { type: 'error', code, message });
    }
  }
}

export default defineBackground(() => {
  const maintenance = 'translation-maintenance';
  async function scheduleMaintenance() {
    if (!(await browser.alarms.get(maintenance)))
      await browser.alarms.create(maintenance, { periodInMinutes: 1440 });
  }
  void scheduleMaintenance().catch(() => {});
  browser.alarms.onAlarm.addListener(({ name }) => {
    if (name !== maintenance) return;
    void Promise.allSettled([
      settingsItem
        .getValue()
        .then(({ cache }) => translationCache.clean(cache)),
      cleanUsage(),
    ]);
  });
  const tabs = registerTabTranslation();
  registerAutoTranslation();
  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install')
      void browser.tabs
        .create({
          url: new URL('/options.html#welcome', self.location.href).href,
        })
        .catch(() => {});
  });
  const isExtensionPage = (url: string | undefined, file: string) =>
    url?.split(/[?#]/, 1)[0] === new URL(file, self.location.href).href;
  // Chromium can hide storage.local from content scripts as well as following the import boundary.
  void browser.storage.local
    .setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
    .catch(() => {});
  void secretsItem.getValue().catch(() => {});
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
      (isExtensionPage(sender.url, '/options.html') ||
        isExtensionPage(sender.url, '/popup.html')) &&
      isAutoChange(message)
    ) {
      void reconcileAuto(message).then(sendResponse, () => sendResponse(null));
      return true;
    }
    if (
      message?.type === 'autoPageReady' &&
      sender.id === browser.runtime.id &&
      sender.frameId === 0 &&
      sender.tab?.id !== undefined
    ) {
      void tabs.autoStart(sender).then(sendResponse, () => sendResponse(null));
      return true;
    }
    if (isExtensionPage(sender.url, '/options.html')) {
      if (
        message?.type === 'cacheStats' ||
        message?.type === 'clearCache' ||
        message?.type === 'cleanCache'
      ) {
        const privateWindow =
          browser.extension.inIncognitoContext ||
          Boolean(sender.tab?.incognito);
        const operation = privateWindow
          ? Promise.resolve()
          : message.type === 'clearCache'
            ? translationCache.clear()
            : message.type === 'cleanCache'
              ? settingsItem
                  .getValue()
                  .then(({ cache }) => translationCache.clean(cache))
              : Promise.resolve();
        void operation
          .then(() => translationCache.stats(privateWindow))
          .then(sendResponse, () => sendResponse(null));
        return true;
      }
    }
    if (message?.type === 'openPageOptions' && tabs.canOpenOptions(sender)) {
      void browser.runtime.openOptionsPage().catch(() => {});
      sendResponse(true);
      return;
    }
    if (isExtensionPage(sender.url, '/popup.html') && isPageCommand(message)) {
      void tabs.handle(message).then(sendResponse, () => {
        sendResponse({
          available: false,
          configured: false,
          state: { status: 'original' },
        });
      });
      return true;
    }
    if (
      !isExtensionPage(sender.url, '/options.html') ||
      !isRuntimeRequest(message)
    )
      return;
    const privateWindow =
      browser.extension.inIncognitoContext || Boolean(sender.tab?.incognito);
    void runCommand(message, privateWindow).then(sendResponse);
    return true;
  });

  browser.runtime.onConnect.addListener((port) => {
    if (
      port.name !== textPortName ||
      !isExtensionPage(port.sender?.url, '/popup.html')
    )
      return;
    const controller = new AbortController();
    let running = false;
    port.onDisconnect.addListener(() => controller.abort());
    port.onMessage.addListener((message) => {
      if (running || !isTextRequest(message)) return;
      running = true;
      void runTranslation(port, message, controller.signal);
    });
  });
});
