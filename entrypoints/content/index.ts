import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import type { ContentCommand } from '../../lib/messaging/protocol';
import { createPageSession } from './page-session.svelte';

const key = '__mntContentInitialized';

export default defineContentScript({
  registration: 'runtime',
  main() {
    const world = globalThis as typeof globalThis & { [key]?: boolean };
    if (
      world[key] ||
      window.top !== window ||
      document.contentType === 'application/pdf'
    )
      return;
    world[key] = true;
    let session: ReturnType<typeof createPageSession> | undefined;
    browser.runtime.onMessage.addListener(
      (message: ContentCommand, sender, reply) => {
        if (sender.id !== browser.runtime.id || sender.tab) return;
        if (
          message.type === 'start' &&
          (!session || session.getState().status === 'original')
        ) {
          session?.restore();
          session = createPageSession(message);
        }
        if (message.type === 'restore') {
          session?.restore();
          session = undefined;
        }
        if (message.type === 'setMode') session?.setMode(message.mode);
        if (['start', 'restore', 'getState', 'setMode'].includes(message.type))
          reply(session?.getState() ?? { status: 'original' });
      },
    );
    void browser.runtime
      .sendMessage({ type: 'autoPageReady' })
      .then((command: ContentCommand | null) => {
        if (!session && command?.type === 'start')
          session = createPageSession(command);
      })
      .catch(() => {});
  },
});
