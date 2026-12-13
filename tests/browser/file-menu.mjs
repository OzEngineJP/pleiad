import '../lib/source-read-guard.cjs';
import { browserExpression, runBrowserCase } from '../lib/run-browser-case.mjs';

await runBrowserCase('file-menu.cjs', {
  evaluate: true,
  async afterOpen({ page }) {
    const prepare = browserExpression('browser-unify-nochrome.cjs');
    await prepare(page);
  },
});
