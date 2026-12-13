import '../lib/source-read-guard.cjs';
import fs from 'node:fs';
import path from 'node:path';
import { makeRoot, openMain } from '../lib/child-modal-rig.mjs';
import { open } from '../lib/ws-client.mjs';
import { runBrowserCase } from '../lib/run-browser-case.mjs';

let helper;
try {
  await runBrowserCase('tools-background.cjs', {
    evaluate: true,
    async beforeOpen(rig) {
      helper = await open({ ...rig.server, autoAllow: true });
      const script = path.join(rig.work, 'output.cjs');
      fs.writeFileSync(script, 'let n=0; setInterval(() => console.log("checked item", ++n), 20);');
      return makeRoot(rig, 'shell:' + JSON.stringify({ name: 'start', arguments: { command: 'node "' + script + '"' } }));
    },
    async afterOpen(rig, parent) {
      await openMain(rig, parent);
      await rig.page.locator('#workEntryButton').click();
      await rig.page.locator('#workDialog .bg-row').filter({ hasText: 'output.cjs' }).first().click();
      await rig.page.locator('#workBody .tc-term').filter({ hasText: 'checked item 60' }).waitFor();
    },
  });
} finally {
  helper?.close();
}
