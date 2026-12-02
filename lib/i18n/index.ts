import { browser } from 'wxt/browser';
import type messages from '../../public/_locales/en/messages.json';
import type { ProviderFailure } from '../providers/errors';

export function t(
  key: keyof typeof messages,
  substitutions?: string | string[],
): string {
  return chrome.i18n.getMessage(key, substitutions);
}

export function interfaceLocale() {
  return t('interfaceLocale') || browser.i18n.getUILanguage();
}

const supported =
  'af am ar az be bg bn bs ca cs cy da de el en es et eu fa fi fil fr ga gl gu he hi hr hu hy id is it ja ka kk ko lt lv mk ms nb nl pl pt ro ru sk sl sq sr sv sw ta te th tr uk ur vi zh'.split(
    ' ',
  );

export function languageName(code: string, locale = interfaceLocale()): string {
  return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code;
}

export function languages(...extra: string[]) {
  const locale = interfaceLocale();
  return [...new Set([...supported, ...extra.filter(Boolean)])]
    .map((code) => ({ code, name: languageName(code, locale) }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}

export function sameLanguage(first: string, second: string) {
  return Boolean(
    first &&
    second &&
    new Intl.Locale(first).language === new Intl.Locale(second).language,
  );
}

export async function detectLanguage(
  text: string,
  strict = false,
): Promise<string> {
  if (!text.trim()) return '';
  try {
    const result = await browser.i18n.detectLanguage(text.slice(0, 2048));
    const best = result.languages[0];
    return best &&
      best.language !== 'und' &&
      (result.isReliable || (!strict && best.percentage >= 70))
      ? new Intl.Locale(best.language).baseName
      : '';
  } catch {
    return '';
  }
}

export function failureText({ code, message }: ProviderFailure) {
  if (message === 'ollama_origins') return t('errorOllama');
  if (message === 'https_required') return t('errorHttps');
  if (message === 'native_permission') return t('nativePermission');
  switch (code) {
    case 'auth':
      return t('errorAuth');
    case 'rate_limit':
      return t('errorRateLimit');
    case 'quota':
      return t('errorQuota');
    case 'network':
      return t('errorNetwork');
    case 'too_long':
      return t('errorTooLong');
    case 'refusal':
      return t('errorRefusal');
    case 'bad_output':
      return t('errorBadOutput');
    case 'aborted':
      return '';
    case 'bridge_missing':
      return t('bridgeMissing');
    case 'engine_missing':
      return t('errorEngineMissing');
    case 'engine_auth':
      return t('errorEngineAuth');
    case 'timeout':
      return t('errorTimeout');
    case 'engine_tool_call':
      return t('errorEngineTool');
    default:
      return t('errorServer');
  }
}

export function localizeDocument() {
  document.documentElement.lang = interfaceLocale();
  document.title = t('extensionName');
}
