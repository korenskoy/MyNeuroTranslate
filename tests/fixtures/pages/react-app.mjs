import { createElement as h, useState } from 'react';
import { hydrateRoot } from 'react-dom/client';

function RoutePlanner() {
  const [next, setNext] = useState(false);
  const [pages, setPages] = useState(0);
  return [
    h('h1', { key: 'title' }, 'Route planner'),
    h(
      'p',
      { key: 'text' },
      next
        ? 'The next route crosses the creek.'
        : 'Choose a destination from the sidebar.',
    ),
    h(
      'button',
      {
        key: 'button',
        onClick: () => {
          history.pushState({}, '', next ? '/react' : '/react/next');
          setNext(!next);
        },
      },
      'Next route',
    ),
    h(
      'button',
      { key: 'more', onClick: () => setPages(pages + 1) },
      'Load more',
    ),
    h(
      'ul',
      { key: 'feed', id: 'route-feed' },
      Array.from({ length: pages }, (_, index) =>
        h('li', { key: index }, `Trail update ${index + 1} is ready.`),
      ),
    ),
  ];
}

hydrateRoot(document.querySelector('#react-root'), h(RoutePlanner));
