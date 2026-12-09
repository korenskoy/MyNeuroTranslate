import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import {
  access,
  copyFile,
  mkdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeHost } from '../lib/messaging/native.ts';
import { appData, stableExecutable } from './paths.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));
const chromeOrigin = 'chrome-extension://eflljbehhcpmiaaligbcebpkoahmoigp/';
const firefoxId = 'myneurotranslate@example.org';
const [action, flag, root, ...extra] = process.argv.slice(2);
if (
  (action !== 'install' && action !== 'uninstall') ||
  (flag && (flag !== '--root' || !root)) ||
  extra.length
)
  throw new Error(
    'Usage: bridge/install.ts install|uninstall [--root <directory>]',
  );
if (!['darwin', 'linux'].includes(process.platform))
  throw new Error('Unsupported platform');

const home = root ? resolve(root) : homedir();
const config = root
  ? join(home, '.config')
  : process.env.XDG_CONFIG_HOME || join(home, '.config');
const appSupport = join(home, 'Library/Application Support');
const data = appData(
  home,
  root ? join(home, '.local/share') : process.env.XDG_DATA_HOME,
);
const runtime = join(data, 'bridge');
const launcher = join(data, 'bridge-host');
const opencodeTmp = join(data, 'opencode-tmp');
const mac = process.platform === 'darwin';
const agentFile = join(home, 'Library/LaunchAgents', nativeHost + '.plist');
const agentDomain = 'gui/' + process.getuid?.();
const agent = join(runtime, 'bridge/agent.ts');
const socket = join(data, 'ipc', 'bridge.sock');
const targets = [
  [
    'Google/Chrome',
    'google-chrome',
    'Google Chrome',
    ['google-chrome', 'google-chrome-stable'],
  ],
  ['Chromium', 'chromium', 'Chromium', ['chromium', 'chromium-browser']],
  [
    'Microsoft Edge',
    'microsoft-edge',
    'Microsoft Edge',
    ['microsoft-edge', 'microsoft-edge-stable'],
  ],
  [
    'BraveSoftware/Brave-Browser',
    'BraveSoftware/Brave-Browser',
    'Brave Browser',
    ['brave', 'brave-browser'],
  ],
  ['Arc/User Data', '', 'Arc', []],
  ['Mozilla', '.mozilla', 'Firefox', ['firefox', 'firefox-esr']],
] as const;

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  );
}

function loginPath(name: string) {
  try {
    const lines = execFileSync(
      process.env.SHELL || '/bin/sh',
      ['-lc', 'command -v ' + name],
      {
        encoding: 'utf8',
        timeout: 5_000,
        stdio: ['ignore', 'pipe', 'ignore'],
        ...(root && { env: { ...process.env, HOME: home } }),
      },
    )
      .trim()
      .split('\n');
    const path = lines.at(-1)?.trim();
    if (path && isAbsolute(path)) return stableExecutable(path);
  } catch {
    return undefined;
  }
}

function plistString(value: string) {
  return (
    '<string>' +
    value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;') +
    '</string>'
  );
}

function agentPlist(args: string[], variables: Record<string, string>) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>Label</key>' + plistString(nativeHost),
    '<key>ProgramArguments</key><array>' +
      args.map(plistString).join('') +
      '</array>',
    '<key>EnvironmentVariables</key><dict>',
    ...Object.entries(variables).map(
      ([key, value]) => `<key>${key}</key>${plistString(value)}`,
    ),
    '</dict>',
    '<key>KeepAlive</key><true/>',
    '<key>Umask</key><integer>63</integer>',
    '</dict></plist>',
    '',
  ].join('\n');
}

function stopAgent() {
  if (!mac || root) return;
  const target = agentDomain + '/' + nativeHost;
  try {
    execFileSync('/bin/launchctl', ['print', target], { stdio: 'ignore' });
  } catch {
    return;
  }
  execFileSync('/bin/launchctl', ['bootout', target], { stdio: 'inherit' });
}

async function atomicWrite(path: string, content: string, mode = 0o600) {
  const temp = path + '.' + process.pid + '.tmp';
  try {
    await writeFile(temp, content, { mode, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

stopAgent();
if (action === 'install') {
  const node = stableExecutable();
  const codex = loginPath('codex');
  const opencode = loginPath('opencode');
  const path = [
    ...new Set([
      dirname(node),
      ...(codex ? [dirname(codex)] : []),
      ...(opencode ? [dirname(opencode)] : []),
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
    ]),
  ].join(':');
  await mkdir(runtime, { mode: 0o700, recursive: true });
  const modules = [
    'bridge/host.ts',
    ...(mac ? ['bridge/agent.ts'] : []),
    'bridge/framing.ts',
    'bridge/process.ts',
    'bridge/codex.ts',
    'bridge/opencode.ts',
    'bridge/opencode-config.ts',
    'bridge/paths.ts',
    'lib/messaging/native.ts',
    'lib/providers/errors.ts',
  ];
  for (const file of modules) {
    const target = join(runtime, file);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(join(repo, file), target);
  }
  const variables = {
    PATH: path,
    MNT_CODEX_BIN: codex ?? join(data, 'codex-not-installed'),
    MNT_OPENCODE_BIN: opencode ?? join(data, 'opencode-not-installed'),
    MNT_BRIDGE_DATA: data,
    ...(root
      ? { HOME: home }
      : Object.fromEntries(
          [
            'CODEX_HOME',
            'XDG_CONFIG_HOME',
            'XDG_DATA_HOME',
            'XDG_CACHE_HOME',
            'OPENCODE_DB',
            'OPENCODE_CONFIG',
            'OPENCODE_CONFIG_DIR',
          ].flatMap((key) =>
            process.env[key] ? [[key, process.env[key]]] : [],
          ),
        )),
  };
  const nodeArgs = [node, '--disable-warning=ExperimentalWarning'];
  const agentArgs = [...nodeArgs, agent, socket];
  if (mac) {
    await mkdir(dirname(socket), { recursive: true, mode: 0o700 });
    await mkdir(dirname(agentFile), { recursive: true });
    await atomicWrite(agentFile, agentPlist(agentArgs, variables));
  }
  await atomicWrite(
    launcher,
    [
      '#!/bin/sh',
      ...(root
        ? [
            'unset CODEX_HOME XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME OPENCODE_DB OPENCODE_CONFIG OPENCODE_CONFIG_DIR',
          ]
        : []),
      ...Object.entries(mac ? {} : variables).map(
        ([key, value]) => 'export ' + key + '=' + quote(value),
      ),
      'exec ' +
        (mac
          ? [...agentArgs, '--connect']
          : [...nodeArgs, join(runtime, 'bridge/host.ts')]
        )
          .map(quote)
          .join(' '),
      '',
    ].join('\n'),
    0o700,
  );
  if (mac && !root)
    execFileSync('/bin/launchctl', ['bootstrap', agentDomain, agentFile], {
      stdio: 'inherit',
    });
}

let count = 0;
for (const [macPath, linuxPath, app, executables] of targets) {
  if (!mac && !linuxPath) continue;
  const firefox = app === 'Firefox';
  const profile = mac
    ? join(appSupport, macPath)
    : firefox
      ? join(home, linuxPath)
      : join(config, linuxPath);
  const hosts = join(
    profile,
    !mac && firefox ? 'native-messaging-hosts' : 'NativeMessagingHosts',
  );
  const manifest = join(hosts, nativeHost + '.json');
  if (action === 'install') {
    const installed =
      (Boolean(root) && (await exists(profile))) ||
      (mac
        ? (await exists(
            join(root ? home : '/', 'Applications', app + '.app'),
          )) || (await exists(join(home, 'Applications', app + '.app')))
        : !root && executables.some((name) => Boolean(loginPath(name))));
    if (!installed) continue;
    await mkdir(hosts, { recursive: true });
    await atomicWrite(
      manifest,
      JSON.stringify(
        {
          name: nativeHost,
          description: 'MyNeuroTranslate local engines',
          path: launcher,
          type: 'stdio',
          ...(firefox
            ? { allowed_extensions: [firefoxId] }
            : { allowed_origins: [chromeOrigin] }),
        },
        null,
        2,
      ) + '\n',
    );
    count += 1;
  } else {
    await rm(manifest, { force: true });
  }
}
if (action === 'uninstall') {
  if (mac) {
    await rm(agentFile, { force: true });
    await rm(socket, { force: true });
    await rm(join(data, 'opencode-runtime'), { force: true, recursive: true });
  }
  await rm(launcher, { force: true });
  await rm(opencodeTmp, { force: true, recursive: true });
  await rm(runtime, { force: true, recursive: true });
  console.log('MyNeuroTranslate bridge uninstalled.');
} else {
  await access(launcher, constants.X_OK);
  console.log(
    'MyNeuroTranslate bridge installed for ' + count + ' browser profiles.',
  );
}
