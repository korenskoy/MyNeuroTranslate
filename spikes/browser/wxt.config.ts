import { defineConfig } from 'wxt';
import { chromeUnpackedKey } from '../../wxt.config';

export default defineConfig({
  manifestVersion: 3,
  entrypointsDir: 'spikes/browser/entrypoints',
  outDir: '.spikes-tmp/browser',
  outDirTemplate: '{{browser}}-mv{{manifestVersion}}{{modeSuffix}}',
  manifest: ({ browser, mode }) => ({
    name: 'MyNeuroTranslate phase 0 probe',
    default_locale: 'en',
    permissions: [
      'scripting',
      'activeTab',
      'contextMenus',
      ...(mode === 'native-e2e' ? ['nativeMessaging'] : []),
    ],
    ...(mode === 'native-e2e'
      ? {}
      : { optional_permissions: ['nativeMessaging'] }),
    optional_host_permissions: ['<all_urls>'],
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: { id: 'myneurotranslate-spike@example.org' },
          },
        }
      : { key: chromeUnpackedKey }),
  }),
});
