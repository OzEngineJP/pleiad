import '../lib/source-read-guard.cjs';
import fs from 'node:fs';
import path from 'node:path';
import { makeRoot } from '../lib/child-modal-rig.mjs';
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
      const parent = await makeRoot(rig, 'shell:' + JSON.stringify({ name: 'start', arguments: { command: 'node "' + script + '"' } }));
      // 起動時の「新しい会話」の準備と競合しないよう、裏のコマンドを持つ会話を直接開く。
      rig.url += '#pleiad/chats/' + encodeURIComponent(parent);
      return parent;
    },
    async afterOpen(rig, parent) {
      await rig.page.locator(`#groups .row.sel[data-session="${parent}"]`).waitFor();
      await rig.page.locator('#workEntryButton').click();
      await rig.page.locator('#workDialog .bg-row').filter({ hasText: 'output.cjs' }).first().click();
      await rig.page.locator('#workBody .tc-term').filter({ hasText: 'checked item 60' }).waitFor();
    },
  });
} finally {
  helper?.close();
}
