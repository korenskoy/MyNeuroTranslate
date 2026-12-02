import { defineConfig, type UserConfig } from 'wxt';
import type { SvelteModuleOptions } from '@wxt-dev/module-svelte';

export const chromeUnpackedKey =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu5pINWdQvoJpkPJNXgEEYBQz3tyWkEv+o2cWkclt2ZMdGf1zdPoktB8ljeMr0GVZU1iS5BiaVdcavwzUctTP4c48qwUhtzfpjz7GXDO73nsZsGwaqyg2/pMPWZyHADMbB5B6mJMQ0EBrh5mMKploIXGnY33+/WfPI1Cr20kaU7wsmdDNJodRKiA8uO0Wd/Tw7iRvdHXpx3MvTpeFPIXeT+XJIlucqh8kYxkhPamiayM2oMmnYoLHBqIUsa/0bKdHRnScTXC0CvCsenJXjNUe7krZcwl1VBOlaaorDuxIS33Gx0GXA16rdBeDHFcW/yeoCt14Xo85XxfyrBL6GiNURwIDAQAB';

const config: UserConfig & { svelte: SvelteModuleOptions } = {
  manifestVersion: 3,
  modules: ['@wxt-dev/module-svelte'],
  svelte: { vite: { configFile: 'svelte.config.js' } },
  zip: {
    excludeSources: [
      '.spikes-tmp',
      'test-results',
      'playwright-report',
      'coverage',
    ],
  },
  manifest: ({ browser, mode }) => ({
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    default_locale: 'en',
    permissions: [
      'storage',
      'activeTab',
      'scripting',
      'contextMenus',
      'alarms',
      ...(mode === 'local-e2e' ? ['nativeMessaging' as const] : []),
    ],
    optional_host_permissions: ['<all_urls>'],
    ...(mode === 'e2e' || mode === 'local-e2e'
      ? { host_permissions: ['http://127.0.0.1/*'] }
      : {}),
    optional_permissions: mode === 'local-e2e' ? [] : ['nativeMessaging'],
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'myneurotranslate@example.org',
              strict_min_version: '140.0',
              data_collection_permissions: {
                required: ['websiteContent' as const],
              },
            },
          },
        }
      : {
          minimum_chrome_version: '120',
          ...(mode === 'store' ? {} : { key: chromeUnpackedKey }),
        }),
  }),
};

export default defineConfig(config);
