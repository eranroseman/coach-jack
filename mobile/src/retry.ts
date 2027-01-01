/**
 * Convex stops its connection while it fetches a new sign-in token, and never
 * restarts it if that fetch fails. Keep trying, so a weak signal can't leave
 * logs waiting until the app is opened again.
 */
export function keepTrying<Args extends unknown[], Result>(
  fetch: (...args: Args) => Promise<Result>,
) {
  return async (...args: Args): Promise<Result> => {
    for (let wait = 1_000; ; wait = Math.min(wait * 2, 30_000)) {
      try {
        return await fetch(...args);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  };
}

/**
 * React Native's requests have no time limit. One that never ends would hold
 * up every later sign-in request, and the logs with them.
 */
export function withTimeLimit(send: typeof fetch, limit: number): typeof fetch {
  return (input, init) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), limit);
    return send(input, { ...init, signal: init?.signal ?? controller.signal });
  };
}
