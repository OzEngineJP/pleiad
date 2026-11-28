let claude;

// These adapters can read the transcript without a live backend connection.
export async function readSearchTranscript(backend, id, options) {
  if (backend === 'claude') {
    claude ??= (await import('./claude.mjs')).createClaudeSearchReader();
    return claude(id, options);
  }
  if (backend === 'antigravity') return (await import('./antigravity-store.mjs')).getMessages(id, options);
  throw new Error('Unknown transcript source');
}
