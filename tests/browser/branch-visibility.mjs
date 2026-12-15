import '../lib/source-read-guard.cjs';
import { runBrowserCase } from '../lib/run-browser-case.mjs';

await runBrowserCase('branch-visibility.cjs', {
  async beforeOpen({ client, work }) {
    let sessionId;
    for (let i = 0; i < 12; i++) {
      ({ sessionId } = await client.runTurn({
        backend: 'fake', cwd: work, sessionId, prompt: 'echo:' + ('paragraph ' + i + '\n\n').repeat(5),
      }));
    }
  },
});
