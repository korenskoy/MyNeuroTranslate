export function providerFetch(
  fetcher: typeof fetch = globalThis.fetch,
): typeof fetch {
  return (url, init) => {
    const headers = new Headers(init?.headers);
    for (const name of Array.from(headers.keys())) {
      if (name.startsWith('x-stainless-') || name === 'user-agent')
        headers.delete(name);
    }
    return fetcher(url, {
      ...init,
      headers,
      credentials: 'omit',
      redirect: 'error',
    });
  };
}
