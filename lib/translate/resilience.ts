export function tabConcurrency(maximum: number) {
  let limit = maximum;
  let successes = 0;
  let until = 0;
  return {
    get limit() {
      return limit;
    },
    get pause() {
      return Math.max(0, until - Date.now());
    },
    rateLimited(delay: number) {
      limit = Math.max(1, Math.floor(limit / 2));
      until = Math.max(until, Date.now() + delay);
      successes = 0;
    },
    succeeded() {
      if (limit < maximum && Date.now() >= until && ++successes === 3) {
        limit++;
        successes = 0;
      }
    },
  };
}

export function inactivityTimeout(ms = 60_000) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  function reset() {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), ms);
  }
  reset();
  return {
    signal: controller.signal,
    reset,
    dispose: () => clearTimeout(timer),
  };
}
