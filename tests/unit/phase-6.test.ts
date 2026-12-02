import { expect, test, vi } from 'vitest';
import {
  allowsAutoLanguage,
  reconcileAutoPermissions,
  siteOrigin,
  sitePattern,
  wantsAutoTranslation,
} from '../../lib/auto/policy';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  exportGlossary,
  parseGlossary,
} from '../../lib/settings/glossary-format';

vi.spyOn(fakeBrowser.i18n, 'getUILanguage').mockReturnValue('en');
const { defaultSettings } = await import('../../lib/settings');
const { applyAutoRegistrations } = await import('../../lib/auto/registrations');

const always = 'http://example.org:8080';
const never = 'https://example.org';

test('site rules override global mode and distinguish schemes and ports', () => {
  const settings = defaultSettings('es');
  settings.siteRules[always] = 'always';
  settings.siteRules[never] = 'never';
  expect(wantsAutoTranslation(settings, always)).toBe(true);
  expect(wantsAutoTranslation(settings, 'http://example.org')).toBe(false);
  settings.auto.allForeign = true;
  expect(wantsAutoTranslation(settings, never)).toBe(false);
  expect(wantsAutoTranslation(settings, always)).toBe(true);
  expect(wantsAutoTranslation(settings, 'https://other.example.org')).toBe(
    true,
  );
  expect(siteOrigin(always + '/article')).toBe(always);
  expect(sitePattern(always)).toBe('http://example.org/*');
  expect(siteOrigin('file:///article')).toBeUndefined();
});

test('auto translation requires a known source language outside the target and exceptions', () => {
  expect(allowsAutoLanguage('', 'es', ['fr'])).toBe(false);
  expect(allowsAutoLanguage('es-MX', 'es', ['fr'])).toBe(false);
  expect(allowsAutoLanguage('fr', 'es', ['fr-CA'])).toBe(false);
  expect(allowsAutoLanguage('en', 'es', ['fr'])).toBe(true);
});

test('registration follows granted rights, preserves never and remembers revoked settings', async () => {
  const initial = defaultSettings('es');
  initial.siteRules = { [always]: 'always', [never]: 'never' };
  initial.auto.allForeign = true;
  const permission = vi.fn(async () => true);
  const global = await reconcileAutoPermissions(initial, permission);
  expect(global.matches).toEqual(['*://*/*']);

  permission.mockImplementation(
    async (pattern: string = '') => pattern === sitePattern(always),
  );
  const site = await reconcileAutoPermissions(global.settings, permission);
  expect(site.matches).toEqual([sitePattern(always)]);
  expect(site.settings.auto.allForeign).toBe(false);
  expect(site.settings.autoAccess.globalRevoked).toBe(true);
  permission.mockResolvedValue(false);
  const revoked = await reconcileAutoPermissions(site.settings, permission);
  expect(revoked.matches).toEqual([]);
  expect(revoked.settings.siteRules).toEqual({ [never]: 'never' });
  expect(revoked.settings.autoAccess.revokedSites).toEqual({ [always]: true });

  const scripting = {
    getRegisteredContentScripts: vi
      .fn<() => Promise<chrome.scripting.RegisteredContentScript[]>>()
      .mockResolvedValue([]),
    registerContentScripts: vi.fn(),
    updateContentScripts: vi.fn(),
    unregisterContentScripts: vi.fn(),
  };
  await applyAutoRegistrations(scripting, site.matches);
  const script = {
    id: 'mnt-auto',
    matches: site.matches,
    js: ['content-scripts/content.js'],
    runAt: 'document_idle',
    persistAcrossSessions: true,
  } as const;
  expect(scripting.registerContentScripts).toHaveBeenCalledWith([script]);
  scripting.getRegisteredContentScripts.mockResolvedValue([
    { ...script, js: [...script.js] },
  ]);
  await applyAutoRegistrations(scripting, site.matches);
  expect(scripting.updateContentScripts).not.toHaveBeenCalled();
  await applyAutoRegistrations(scripting, global.matches);
  expect(scripting.updateContentScripts).toHaveBeenCalledWith([
    { ...script, matches: global.matches },
  ]);
  await applyAutoRegistrations(scripting, revoked.matches);
  expect(scripting.unregisterContentScripts).toHaveBeenCalledWith({
    ids: ['mnt-auto'],
  });
});

const entries = [
  {
    id: '1',
    term: 'Harbor, "north"',
    translation: 'Puerto\nNorte',
    targetLang: 'es',
    caseSensitive: true,
  },
  { id: '2', term: 'Fenwick', caseSensitive: false },
];

test.each(['csv', 'json'] as const)(
  'round trips %s with BOM and quoted fields',
  (format) => {
    expect(
      parseGlossary('\uFEFF' + exportGlossary(entries, format), format),
    ).toEqual(
      entries.map(({ term, translation, targetLang, caseSensitive }) => ({
        term,
        translation,
        targetLang,
        caseSensitive,
      })),
    );
  },
);

test.each([
  ['csv', 'term,translation,targetLang\r\nhello,hola,es'],
  ['csv', 'term,translation,targetLang,caseSensitive\n"broken,hola,es,false'],
  ['csv', 'term,translation,targetLang,caseSensitive\nhello,hola,es,unknown'],
  ['json', '{ "term": "hello" }'],
  ['json', '[{"term":"hello","translation":"hola","caseSensitive":false}]'],
  ['json', '[{"term":"hello","targetLang":"?","caseSensitive":false}]'],
] as const)(
  'rejects malformed %s without returning partial entries',
  (format, input) => {
    expect(() => parseGlossary(input, format)).toThrow();
  },
);
