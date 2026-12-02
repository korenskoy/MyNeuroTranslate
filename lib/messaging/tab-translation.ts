import {
  allSites,
  siteOrigin,
  sitePattern,
  wantsAutoTranslation,
} from '../auto/policy';
import { hasHostPermission } from '../auto/registrations';
import { browser, type Browser } from 'wxt/browser';
import { t } from '../i18n';
import { settingsItem, updateSettings } from '../settings';
import { createPageSessions } from '../translate/page-sessions';
import { checkLimit } from '../usage/storage';
import {
  pagePortName,
  type ContentCommand,
  type PageCommand,
  type PageControls,
  type PageState,
} from './protocol';

const menuId = 'toggle-page-translation';
const original: PageState = { status: 'original' };

function supported(url?: string) {
  if (!url) return false;
  const { protocol, hostname, pathname } = new URL(url);
  return (
    ['http:', 'https:', 'file:'].includes(protocol) &&
    !(
      hostname === 'chromewebstore.google.com' ||
      hostname === 'addons.mozilla.org' ||
      (hostname === 'chrome.google.com' && pathname.startsWith('/webstore')) ||
      (hostname === 'microsoftedge.microsoft.com' &&
        pathname.startsWith('/addons'))
    ) &&
    !/\.pdf$/i.test(pathname)
  );
}

async function content(
  tabId: number,
  command: ContentCommand,
): Promise<PageState | undefined> {
  try {
    return await browser.tabs.sendMessage(tabId, command, { frameId: 0 });
  } catch {
    return undefined;
  }
}

export function registerTabTranslation() {
  const states = new Map<number, PageState>();
  const styledTabs = new Set<number>();

  async function updateMenu() {
    const [tab] = await browser.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    const state =
      tab?.id === undefined ? original : (states.get(tab.id) ?? original);
    await browser.contextMenus.update(menuId, {
      title: t(state.status === 'original' ? 'pageTranslate' : 'pageRestore'),
    });
  }

  function updateState(tabId: number, state: PageState) {
    if (state.status === 'original') states.delete(tabId);
    else states.set(tabId, state);
    const text =
      state.status === 'error'
        ? '!'
        : state.status === 'done'
          ? (state.target?.split('-')[0]?.toUpperCase() ?? '')
          : state.status === 'detecting' || state.status === 'translating'
            ? '…'
            : '';
    void browser.action.setBadgeText({ tabId, text }).catch(() => {});
    void updateMenu().catch(() => {});
    void browser.runtime
      .sendMessage({ type: 'pageStateChanged', tabId, state })
      .catch(() => {});
  }

  const sessions = createPageSessions(updateState);

  async function handle(
    command: PageCommand,
    fromMenu = false,
  ): Promise<PageControls> {
    const { tabId, type } = command;
    return await navigator.locks.request(
      `myneurotranslate-tab-${tabId}`,
      async () => {
        const settings = await settingsItem.getValue();
        const profile = settings.profiles.find(
          ({ id, model }) => id === settings.pageProfileId && Boolean(model),
        );
        const tab = await browser.tabs.get(tabId).catch(() => undefined);
        const controls: PageControls = {
          available: supported(tab?.url),
          configured: Boolean(profile),
          origin:
            tab?.url && supported(tab.url) ? siteOrigin(tab.url) : undefined,
          mode: settings.display.mode,
          state: original,
        };
        if (!controls.available) return controls;
        const state = await content(tabId, { type: 'getState' });
        controls.state = state ?? original;
        if (type === 'setTabMode') {
          await updateSettings((current) => ({
            ...current,
            display: { ...current.display, mode: command.mode },
          }));
          controls.mode = command.mode;
          controls.state =
            (await content(tabId, { type: 'setMode', mode: command.mode })) ??
            original;
          return controls;
        }
        if (type === 'getTabState') return controls;
        if (type === 'restoreTab') {
          controls.state =
            (await content(tabId, { type: 'restore' })) ?? original;
          sessions.close(tabId);
          updateState(tabId, controls.state);
          return controls;
        }
        if (!profile) return controls;
        const warning = command.confirmed
          ? undefined
          : await checkLimit(settings.limits, profile);
        if (warning && !fromMenu) return { ...controls, warning };
        try {
          if (!state) {
            await browser.scripting.executeScript({
              target: { tabId },
              files: ['content-scripts/content.js'],
            });
            if (!(await content(tabId, { type: 'getState' })))
              throw new Error();
          }
          if (!styledTabs.has(tabId)) {
            await browser.scripting.insertCSS({
              target: { tabId },
              files: ['translation.css'],
            });
          }
          styledTabs.add(tabId);
          if (command.force) {
            await content(tabId, { type: 'restore' });
            sessions.close(tabId);
          }
          const started = await content(tabId, {
            type: 'start',
            target: settings.targetLang,
            mode: settings.display.mode,
            style: settings.display.style,
            indicator: settings.display.indicator,
            force: command.force,
            warning,
          });
          if (!started) throw new Error();
          controls.state = started;
        } catch {
          controls.available = false;
        }
        return controls;
      },
    );
  }

  function makeMenu() {
    browser.contextMenus.create(
      {
        id: menuId,
        title: t('pageTranslate'),
        contexts: ['page'],
      },
      () => {
        void browser.runtime.lastError;
      },
    );
  }
  browser.runtime.onInstalled.addListener(makeMenu);
  browser.runtime.onStartup.addListener(makeMenu);
  browser.runtime.onConnect.addListener((port) => {
    if (port.name === pagePortName) sessions.connect(port);
  });
  browser.contextMenus.onClicked.addListener((info, tab) => {
    const tabId = tab?.id;
    if (info.menuItemId !== menuId || tabId === undefined) return;
    void handle({ type: 'getTabState', tabId })
      .then((controls) => {
        if (!controls.available) return;
        if (controls.state.status !== 'original')
          return handle({ type: 'restoreTab', tabId }).then(() => {});
        if (!controls.configured) return browser.runtime.openOptionsPage();
        return handle({ type: 'translateTab', tabId }, true).then(() => {});
      })
      .catch(() => {});
  });
  const refreshMenu = () => {
    void updateMenu().catch(() => {});
  };
  browser.tabs.onActivated.addListener(refreshMenu);
  browser.windows.onFocusChanged.addListener(refreshMenu);

  function clear(tabId: number) {
    sessions.close(tabId);
    styledTabs.delete(tabId);
    if (states.has(tabId)) updateState(tabId, original);
  }
  browser.tabs.onRemoved.addListener(clear);
  browser.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === 'loading') clear(tabId);
  });

  function canOpenOptions(sender: Browser.runtime.MessageSender) {
    return (
      sender.id === browser.runtime.id &&
      sender.frameId === 0 &&
      sender.tab?.id !== undefined &&
      states.get(sender.tab.id)?.status === 'error'
    );
  }

  async function autoStart(
    sender: Browser.runtime.MessageSender,
  ): Promise<ContentCommand | null> {
    const url = sender.url;
    const tabId = sender.tab?.id;
    if (!url || tabId === undefined || !supported(url)) return null;
    const origin = siteOrigin(url);
    if (!origin) return null;
    const settings = await settingsItem.getValue();
    if (!wantsAutoTranslation(settings, origin)) return null;
    const permission =
      settings.siteRules[origin] === 'always' ? sitePattern(origin) : allSites;
    if (!(await hasHostPermission(permission))) return null;
    const profile = settings.profiles.find(
      ({ id, model }) => id === settings.pageProfileId && Boolean(model),
    );
    if (!profile || (await checkLimit(settings.limits, profile))) return null;
    await browser.scripting.insertCSS({
      target: { tabId },
      files: ['translation.css'],
    });
    return {
      type: 'start',
      target: settings.targetLang,
      mode: settings.display.mode,
      style: settings.display.style,
      indicator: settings.display.indicator,
      autoKnownLangs: settings.auto.knownLangs,
    };
  }

  return { handle, canOpenOptions, autoStart };
}
