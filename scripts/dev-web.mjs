import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scrubInheritedEnv } from '../tests/lib/inherited-env.mjs';
import { ROOT, startServer } from '../tests/lib/server.mjs';

scrubInheritedEnv();
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-react-dev-'));
const host = await startServer({
  dataDir,
  env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_WEB_DIR: path.join(ROOT, 'temporary/react-web/web') },
});
console.log(`http://127.0.0.1:${host.port}/?token=${host.token}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void host.stop());
