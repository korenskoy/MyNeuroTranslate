import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'svelte/compiler';

import { expect, test } from 'vitest';
import en from '../../public/_locales/en/messages.json';
import ru from '../../public/_locales/ru/messages.json';

test('both locales supply every interface and manifest message', () => {
  expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
  for (const locale of [en, ru]) {
    for (const { message } of Object.values(locale)) {
      expect(message.trim()).not.toBe('');
    }
  }
});

test('Svelte markup routes interface text through i18n', () => {
  const words = /\p{L}/u;
  const labels = /^(aria-label|aria-description|alt|title|placeholder)$/;
  const findings: string[] = [];

  function visit(value: unknown, file: string) {
    if (Array.isArray(value)) {
      value.forEach((child) => visit(child, file));
      return;
    }
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    function check(text: unknown) {
      if (typeof text === 'string' && words.test(text))
        findings.push(file + ': ' + text.trim());
    }
    function expression(value: unknown) {
      if (!value || typeof value !== 'object') return;
      const item = value as Record<string, unknown>;
      if (item.type === 'Literal') check(item.value);
      if (item.type === 'TemplateLiteral') {
        for (const part of item.quasis as { value: { cooked?: string } }[])
          check(part.value.cooked);
        for (const child of item.expressions as unknown[]) expression(child);
      }
      if (item.type === 'ConditionalExpression') {
        expression(item.consequent);
        expression(item.alternate);
      }
      if (
        item.type === 'LogicalExpression' ||
        (item.type === 'BinaryExpression' && item.operator === '+')
      ) {
        expression(item.left);
        expression(item.right);
      }
    }

    if (node.type === 'Text') check(node.data);
    if (node.type === 'ExpressionTag') expression(node.expression);
    if (
      node.type === 'Attribute' &&
      (typeof node.name !== 'string' || !labels.test(node.name))
    )
      return;
    if (node.type === 'ExpressionTag') return;
    for (const child of Object.values(node)) visit(child, file);
  }

  for (const root of ['entrypoints', 'lib']) {
    for (const file of readdirSync(root, {
      recursive: true,
      encoding: 'utf8',
    }).filter((file) => file.endsWith('.svelte'))) {
      const path = join(root, file);
      visit(parse(readFileSync(path, 'utf8'), { modern: true }).fragment, path);
    }
  }
  expect(findings).toEqual([]);
});
