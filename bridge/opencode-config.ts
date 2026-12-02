import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const builtInProviders = new Set([
  'anthropic',
  'google',
  'google-vertex',
  'openai',
  'openai-compatible',
  'openai-responses',
  'azure',
  'amazon-bedrock',
  'openrouter',
  'deepseek',
  'groq',
  'mistral',
  'xai',
  'togetherai',
  'vercel',
  'cohere',
  'perplexity',
]);

function readConfig(path: string) {
  const source = readFileSync(path, 'utf8')
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (token) =>
      token.startsWith('"') ? token : ' ',
    )
    .replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g, (token) =>
      token.startsWith('"') ? token : '',
    );
  return JSON.parse(source) as {
    providers?: Record<string, { package?: string }>;
  };
}

export function userProviders(home: string) {
  const config =
    process.env.OPENCODE_CONFIG_DIR ||
    join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode');
  const paths = [
    join(config, 'opencode.json'),
    join(config, 'opencode.jsonc'),
    process.env.OPENCODE_CONFIG,
  ];
  const providers: Record<string, object> = Object.create(null);
  for (const file of paths) {
    if (!file || !existsSync(file)) continue;
    for (const [id, provider] of Object.entries(
      readConfig(file).providers ?? {},
    )) {
      if (!provider || typeof provider !== 'object') continue;
      const providerPackage = provider.package;
      const name = providerPackage?.replace(/^@opencode\/ai\/providers\//, '');
      if (
        providerPackage &&
        (!providerPackage.startsWith('@opencode/ai/providers/') ||
          !builtInProviders.has(name!))
      )
        continue;
      // Do not interpret user config references to other files.
      if (JSON.stringify(provider).includes('{file:')) continue;
      providers[id] = provider;
    }
  }
  return providers;
}

type Credential = {
  id: string;
  integrationID: string;
  label: string;
  value: string;
  connectorID: string | null;
  methodID: string | null;
};

export function userCredentials(home: string) {
  const data = process.env.XDG_DATA_HOME || join(home, '.local/share');
  const override = process.env.OPENCODE_DB;
  if (override === ':memory:') return [];
  const conventional = join(data, 'opencode/opencode.db');
  const path = override
    ? resolve(dirname(conventional), override)
    : conventional;
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `
      SELECT id, integration_id AS integrationID, label, value,
        connector_id AS connectorID, method_id AS methodID
      FROM credential WHERE integration_id IS NOT NULL AND active = 1
    `,
      )
      .all() as unknown as Credential[];
    return rows.map(({ value, connectorID, methodID, ...row }) => ({
      ...row,
      value: JSON.parse(value),
      ...(connectorID && { connectorID }),
      ...(methodID && { methodID }),
    }));
  } finally {
    db.close();
  }
}
