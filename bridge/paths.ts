import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function appData(home = homedir(), data = process.env.XDG_DATA_HOME) {
  return process.platform === 'darwin'
    ? join(home, 'Library/Application Support/MyNeuroTranslate')
    : join(data || join(home, '.local/share'), 'myneurotranslate');
}

// Homebrew deletes the versioned Cellar folder on upgrade, but keeps the
// opt/<formula> link pointing to the current version.
export function stableExecutable(file = process.execPath) {
  const link = file.replace(/\/Cellar\/([^/]+)\/[^/]+\//, '/opt/$1/');
  return link !== file && existsSync(link) ? link : file;
}
