import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { execFileSync } from 'node:child_process';
import { providerFetch } from '../../lib/providers/sdk-fetch.ts';

const origins = [
  'chrome-extension://eflljbehhcpmiaaligbcebpkoahmoigp',
  'moz-extension://b4fc3d29-490e-4730-87ea-d687d7599d75',
];
const targets = [
  ['Anthropic', 'https://api.anthropic.com'],
  ['OpenAI', 'https://api.openai.com/v1'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai/'],
];

async function capture(name, baseURL, filtered) {
  const requests = [];
  const record = async (url, init) => {
    const { method, headers } = new Request(url, init);
    requests.push({
      url,
      method,
      headers: Array.from(headers.keys()).sort(),
    });
    return Response.json({ error: { message: 'Local mock' } }, { status: 401 });
  };
  // The placeholder goes only to the in-process mock. Preflight sends header names only.
  const options = {
    baseURL,
    apiKey: 'local-placeholder',
    dangerouslyAllowBrowser: true,
    maxRetries: 0,
    fetch: filtered ? providerFetch(record) : record,
  };
  const client =
    name === 'Anthropic' ? new Anthropic(options) : new OpenAI(options);
  const calls = [client.models.list()];
  if (client instanceof Anthropic) {
    const input = {
      model: 'claude-opus-5-5',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'Hello' }],
    };
    calls.push(
      client.models.retrieve(input.model),
      client.messages.stream(input).finalMessage(),
      client.beta.messages
        .stream({
          ...input,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        })
        .finalMessage(),
    );
  } else {
    calls.push(
      client.chat.completions.create({
        model: 'probe',
        stream: true,
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    );
  }
  const results = await Promise.allSettled(calls);
  if (
    results.some(
      (result) => result.status !== 'rejected' || result.reason.status !== 401,
    )
  )
    throw new Error('SDK did not receive the local mock response');
  return requests.sort(
    (left, right) =>
      left.url.localeCompare(right.url) ||
      left.headers.join().localeCompare(right.headers.join()),
  );
}

function preflight(url, origin, method, headers) {
  const response = execFileSync(
    '/usr/bin/curl',
    [
      '--silent',
      '--show-error',
      '--connect-timeout',
      '8',
      '--max-time',
      '15',
      '--dump-header',
      '-',
      '--output',
      '/dev/null',
      '--request',
      'OPTIONS',
      '--header',
      `Origin: ${origin}`,
      '--header',
      `Access-Control-Request-Method: ${method}`,
      '--header',
      `Access-Control-Request-Headers: ${headers.join(', ')}`,
      url,
    ],
    { encoding: 'utf8' },
  );
  const fields = Object.fromEntries(
    response
      .split(/\r?\n/)
      .filter((line) => /^Access-Control-Allow-/i.test(line))
      .map((line) => {
        const colon = line.indexOf(':');
        return [
          line.slice(0, colon).toLowerCase(),
          line.slice(colon + 1).trim(),
        ];
      }),
  );
  const allowed =
    fields['access-control-allow-headers']?.toLowerCase().split(/,\s*/) ?? [];
  const missing = headers.filter(
    (name) =>
      !allowed.includes(name) &&
      !(allowed.includes('*') && name !== 'authorization'),
  );
  const originAllowed = ['*', origin].includes(
    fields['access-control-allow-origin'],
  );
  const methods = fields['access-control-allow-methods']?.split(/,\s*/) ?? [];
  const status = response.match(/^HTTP\/\S+ (\d+)/gm)?.at(-1);
  const accepted =
    status?.split(' ')[1]?.startsWith('2') &&
    originAllowed &&
    (methods.includes(method) || methods.includes('*')) &&
    missing.length === 0;
  console.log(
    `  ${origin.split(':')[0]}: ${status} · ${accepted ? 'allowed' : 'blocked'}${missing.length ? ` · missing: ${missing.join(', ')}` : ''}`,
  );
  console.log(`    ${JSON.stringify(fields)}`);
}

for (const [name, address] of targets) {
  for (const filtered of [false, true]) {
    for (const { url, method, headers } of await capture(
      name,
      address,
      filtered,
    )) {
      console.log(
        `${name} ${filtered ? 'filtered' : 'SDK'} ${method} ${url}\n  ${headers.join(', ')}`,
      );
      if (!process.argv.includes('--capture-only')) {
        for (const origin of origins) {
          preflight(
            url,
            origin,
            method,
            headers.filter((name) => name !== 'accept'),
          );
        }
      }
    }
  }
}
