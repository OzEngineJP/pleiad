// Redirect only the server's watcher import to one with short limits (tests/unit/ws-backlog.mjs).
export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL?.endsWith('/core/server.mjs') && specifier === './ws-backlog.mjs') {
    return { url: new URL('./ws-backlog-short.mjs', import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
