import { interfaceLocale, t } from '../i18n';
import type { LimitWarning, Spend } from '../usage/accounting';

export function dollars(value: number, digits = 2) {
  return (
    '$' +
    new Intl.NumberFormat(interfaceLocale(), {
      minimumFractionDigits: 2,
      maximumFractionDigits: digits,
    }).format(value)
  );
}

export function tokenText(tokens: number) {
  return t(
    'usageTokens',
    new Intl.NumberFormat(interfaceLocale()).format(tokens),
  );
}

export function spendText(spend: Spend, digits = 2) {
  const values = [];
  const tokens = spend.tokens + spend.unknownTokens;
  if (spend.usd || !tokens) values.push(dollars(spend.usd, digits));
  if (tokens) values.push(tokenText(tokens));
  return (spend.estimated ? '≈ ' : '') + values.join(' · ');
}

export function limitText(warning: LimitWarning) {
  return t(
    warning.period === 'daily' ? 'limitDailyWarning' : 'limitMonthlyWarning',
    '$' +
      new Intl.NumberFormat(interfaceLocale(), {
        maximumFractionDigits: 2,
      }).format(warning.usd),
  );
}
