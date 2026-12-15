import '../lib/source-read-guard.cjs';
import { makeRoot, delegateChild, waitChildDone, openMain } from '../lib/child-modal-rig.mjs';
import { runBrowserCase } from '../lib/run-browser-case.mjs';

await runBrowserCase('tools-delegation.cjs', {
  evaluate: true,
  async beforeOpen(rig) {
    const parent = await makeRoot(rig);
    const child = await delegateChild(rig, parent, { title: 'sample', task: 'echo:done' });
    await waitChildDone(rig, child.taskId);
    return parent;
  },
  async afterOpen(rig, parent) {
    await openMain(rig, parent);
    await rig.page.locator('.tc[data-tool$=pleiad_delegate] summary').first().click();
  },
});
