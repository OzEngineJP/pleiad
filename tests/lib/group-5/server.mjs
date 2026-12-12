import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { startServer } from '../server.mjs';
import { open } from '../ws-client.mjs';

export async function withServer(check, { dataDir, backends = 'fake' } = {}) {
  const server = await startServer({ entry: fileURLToPath(new URL('./entry.mjs', import.meta.url)), ipc: true,
    dataDir, env: { PLEIAD_BACKENDS: backends } });
  let client;
  try {
    client = await open(server);
    await check(client, async (action, sessionId) => {
      const next = once(server.child, 'message', { signal: AbortSignal.timeout(10000) });
      server.child.send({ action, sessionId });
      const [reply] = await next;
      if (reply.error) throw new Error(reply.error);
      return reply.value;
    });
  } finally {
    client?.close();
    await server.stop();
  }
}
