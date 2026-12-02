import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { browser } from 'wxt/browser';
import type { Secrets } from './types';

interface SecretsDB extends DBSchema {
  credentials: { key: string; value: Secrets };
}

let database: Promise<IDBPDatabase<SecretsDB>> | undefined;

async function openDatabase() {
  // Firefox exposes storage.local to content scripts. IndexedDB is scoped to the extension origin.
  return await navigator.locks.request(
    'myneurotranslate-credentials',
    async () => {
      const db = await openDB<SecretsDB>('mnt-credentials', 1, {
        upgrade: (db) => db.createObjectStore('credentials'),
      });
      const { secrets } = await browser.storage.local.get('secrets');
      if (secrets) {
        if (!(await db.get('credentials', 'api-keys')))
          await db.put('credentials', secrets as Secrets, 'api-keys');
        await browser.storage.local.remove(['secrets', 'secrets$']);
      }
      return db;
    },
  );
}

function getDatabase() {
  return (database ??= openDatabase().catch((error) => {
    database = undefined;
    throw error;
  }));
}

export const secretsItem = {
  async getValue(): Promise<Secrets> {
    return (await (await getDatabase()).get('credentials', 'api-keys')) ?? {};
  },
  async setValue(secrets: Secrets) {
    await (await getDatabase()).put('credentials', secrets, 'api-keys');
  },
};
