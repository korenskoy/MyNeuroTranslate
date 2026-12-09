import { expect } from '@playwright/test';
import { launch } from './fixtures';
import {
  configure,
  openPage,
  openPopup,
  test,
  text,
  translate,
} from './page-fixtures';

test('keeps CSS terms in their Russian clauses when the provider bunches them at the end', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(
      context,
      {
        id: 'fixture',
        name: 'Local replay',
        kind: 'openai-compatible',
        preset: 'custom',
        baseUrl: fixtureOrigin + '/v1',
        model: 'fixture',
        params: {},
      },
      'border',
      'ru',
      'replace',
    );
    const site = await openPage(context, fixtureOrigin + '/article');
    const reference = 'telegram-air/telegram-t#7635';
    const terms = ['.custom-scroll:hover', 'scrollbar-color', 'Modal'];
    const english = [
      ' switches ',
      ' with a 300 ms transition, and the property is inherited. Every App slide and every ',
      ' content has the class, so moving the pointer into or out of a screen restyled its whole subtree, for each frame of the transition. Direct children now declare their own transparent value, so only the scroller and its children restyle. In telegram-t this cut style recalculation on opening the message context menu from 426 to 125 ms and stopped whole-document recalculations on hover; it was not measured here.',
    ];
    const russian = [
      ' переключает ',
      ' с переходом длительностью 300 мс, а свойство наследуется. У каждого слайда App и каждого содержимого ',
      ' есть этот класс, поэтому при наведении указателя на экран или уходе с него менялся стиль всего поддерева на каждом кадре перехода. Теперь для непосредственных дочерних элементов задано собственное прозрачное значение, поэтому стиль меняется только у прокрутчика и его дочерних элементов. В telegram-t это сократило пересчёт стилей при открытии контекстного меню сообщения с 426 до 125 мс и прекратило пересчёты всего документа при наведении; здесь это не измерялось.',
    ];
    await site.setContent(
      `<!doctype html><html lang="en"><p dir="auto" id="lead">Ports the <code class="notranslate">custom-scroll</code> fix of <a class="issue-link js-issue-link" href="https://github.com/telegram-air/telegram-t/pull/7635">${reference}</a>.</p><p dir="auto" id="body">${terms.map((term, i) => '<code class="notranslate">' + term + '</code>' + english[i]).join('')}</p>`,
    );
    const original = await site.locator('body').innerHTML();
    const nodes = await site.locator('code, a').elementHandles();

    // Replay the provider's SSE at the SDK boundary, using the normal content
    // script, service worker, parser, retry queue and replacement renderer.
    await worker.evaluate(
      ({ reference, english, russian, endpoint }) => {
        const fetch = globalThis.fetch.bind(globalThis);
        globalThis.fetch = async (input, init) => {
          if (String(input) !== endpoint) return fetch(input, init);
          const prompt: string = JSON.parse(String(init?.body)).messages[1]
            .content;
          performance.mark('inline-term-prompt', { detail: prompt });
          const batch = prompt.split('<segments>')[1]!;
          const answers = [
            ...batch.matchAll(/<s id="(\d+)">([\s\S]*?)<\/s>/g),
          ].map(([, id, src]) => {
            let reply: string;
            if (src!.startsWith('Ports the ')) {
              reply =
                'Переносит исправление <x1>custom-scroll</x1> из <g1>' +
                reference +
                '</g1>.';
            } else if (src!.startsWith('<x1>')) {
              reply =
                '<x1>.custom-scroll:hover</x1> ' +
                russian.join('').trim() +
                '<x2>scrollbar-color</x2><x3>Modal</x3>';
            } else {
              reply = russian[english.indexOf(src!)]?.trim() ?? '';
            }
            return '<s id="' + id + '">' + reply + '</s>';
          });
          const chunk = {
            choices: [
              {
                index: 0,
                delta: { content: answers.join('') },
                finish_reason: 'stop',
              },
            ],
          };
          return new Response(
            'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n',
            { headers: { 'Content-Type': 'text/event-stream' } },
          );
        };
      },
      {
        reference,
        english,
        russian,
        endpoint: fixtureOrigin + '/v1/chat/completions',
      },
    );

    const popup = await openPopup(context);
    await translate(popup);
    await expect(site.locator('#lead')).toHaveText(
      'Переносит исправление custom-scroll из ' + reference + '.',
    );
    await expect(site.locator('#body')).toHaveText(
      terms.map((term, i) => term + russian[i]).join(''),
    );
    const requests = await worker.evaluate(() =>
      performance
        .getEntriesByName('inline-term-prompt')
        .map((e) => (e as PerformanceMark).detail as string),
    );
    const retry = requests.filter((r) => r.includes('<original>'));
    expect(retry).toHaveLength(1);
    expect(retry[0]).toContain(
      '<x1>.custom-scroll:hover</x1><f id="3"> switches </f><x2>scrollbar-color</x2>',
    );
    expect(requests[0]).toContain(
      '<x1>custom-scroll</x1> fix of <g1>' + reference + '</g1>',
    );
    expect(await site.locator('a').getAttribute('href')).toBe(
      'https://github.com/telegram-air/telegram-t/pull/7635',
    );
    for (const node of nodes)
      expect(await node.evaluate((el) => el.isConnected)).toBe(true);
    await popup.getByRole('button', { name: text.restore }).click();
    await expect.poll(() => site.locator('body').innerHTML()).toBe(original);
  } finally {
    await context.close();
  }
});
