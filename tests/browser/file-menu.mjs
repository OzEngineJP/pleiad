import '../lib/source-read-guard.cjs';
import { makeRoot } from '../lib/child-modal-rig.mjs';
import { browserExpression, runBrowserCase } from '../lib/run-browser-case.mjs';

await runBrowserCase('file-menu.cjs', {
  evaluate: true,
  beforeOpen: rig => makeRoot(rig),
  async afterOpen({ page }) {
    const prepare = browserExpression('browser-unify-nochrome.cjs');
    await prepare(page);
  },
});
