// 組織のクラウドのホストの形（止まっている → 起きている途中 → つながった）を持つ、画面試験の土台。
// 土台は tests/lib/multi-host-screen.mjs（手元のサーバー 1 台・ほかのホスト・画面 1 つ）。ここでは次を足す。
//   - 手元のサーバーを偽の Plus にログインさせる（stopped-read は手元のサーバー経由で Plus を読む。PC 版の形）
//   - ほかのホストの 1 台を、本番のクラウドと同じ構成（PLEIAD_KIND=cloud・TZ=UTC・同じ生成物）で立て、画面からは止まっている状態で始める
//   - 偽の Plus の stopped-read の口（tests/lib/fake-plus-stopped-read.mjs）は、このクラウドのホストの今のデータから答える
// 起こす・起きた・起こせなかったは、画面の橋（multiHostInitScript の window.__cloudHosts）を page.evaluate で動かす（cloudControl）。
import crypto from 'node:crypto';
import path from 'node:path';
import { startMultiHostScreenFixture, multiHostInitScript } from './multi-host-screen.mjs';
import { startPlusHost } from './plus-host.mjs';
import { installFakePlusWorkspace } from './fake-plus-workspace.mjs';
import { installFakePlusStoppedRead } from './fake-plus-stopped-read.mjs';

/**
 * @param {object} [options]
 * @param {string} [options.root] 一時の置き場
 * @param {'stopped'|'ready'} [options.state] クラウドのはじめの状態（既定は止まっている）
 * @param {boolean} [options.mine] false なら他人（組織のほかの人）が持つ共有のクラウド
 * @param {string} [options.uid] クラウドの持ち主の uid
 * @param {{ id: string, title: string, text: string }[]} [options.conversations] クラウドのホストだけにある会話
 * @param {object} [options.remoteEnv] クラウドのホストへ足す環境変数
 */
export async function startCloudScreenFixture({ root, state = 'stopped', mine = true, uid, orgName = 'Acme', conversations = [], remoteEnv = {} } = {}) {
  const personalTenantId = crypto.randomUUID();
  let workspace = null;
  let org = null;
  const fixture = await startMultiHostScreenFixture({
    root,
    localOptions: {
      start: async config => {
        const host = await startPlusHost(config);
        workspace = installFakePlusWorkspace(host.plus, { dir: path.join(config.dataDir, 'fake-plus-workspace'), tenantId: personalTenantId });
        // 組織のクラウドは、この組織のワークスペースに属する（画面は組織を選ぶと、そのクラウドを止まっている行として出す）
        org = workspace.addWorkspace({ name: orgName, kind: 'organization', role: mine ? 'owner' : 'member' });
        return host;
      },
    },
    remoteOptions: [{ conversations, env: remoteEnv, cloud: { get tenantId() { return org.tenantId; }, startAs: state, mine, ...(uid ? { uid } : {}), plusApi: local => local.server.plus.url } }],
  });
  // 手元の PC にも会話があるので、画面は Plus への移行を聞く。ここで確かめるのはクラウドの操作なので、［この PC のまま使う］を選んだ後から始める
  await fixture.local.client.cmd('invoke', { op: 'place.decline', args: {} });
  const plus = fixture.local.server.plus;
  const stoppedRead = installFakePlusStoppedRead(plus, { cloud: () => fixture.remote.client, dataDir: () => fixture.remote.dataDir });
  const cloud = fixture.remote;
  const tenantId = org.tenantId;
  // 組織のホスト一覧（Plus の host-catalog）へ、このクラウドを載せる。止まっているなら Plus は offline と答える（ホストが stopped にして画面へ渡す）
  workspace.state.cloudHosts.push({ tenantId, id: cloud.hostId, name: `${orgName} Cloud`, status: state === 'ready' ? 'ready' : 'offline',
    ...(mine ? {} : { mine: false, ownerName: 'Taro Suzuki' }) });
  const close = fixture.close?.bind(fixture);
  return {
    ...fixture, tenantId, personalTenantId, orgName, plus, workspace, stoppedRead, cloud,
    initScript: () => multiHostInitScript(fixture),
    close,
  };
}

/** 左のアイコンの列のワークスペースのメニューから、組織を選ぶ（PC 版）。Playwright の Page */
export async function chooseOrganization(page, name) {
  await page.locator('.side-rail > .workspace-trigger').click();
  const menu = page.getByRole('menu', { name: 'ワークスペース' });
  await menu.waitFor();
  await menu.getByRole('menuitemradio', { name: new RegExp(name) }).click();
  await menu.waitFor({ state: 'hidden' });
}

/** 画面の橋のクラウドの状態を動かす（window.__cloudHosts）。page は Playwright の Page */
export function cloudControl(page, hostId) {
  return {
    state: () => page.evaluate(id => window.__cloudHosts.state(id), hostId),
    wakes: () => page.evaluate(id => window.__cloudHosts.wakes(id), hostId),
    opens: () => page.evaluate(id => window.__cloudHosts.opens(id), hostId),
    ready: () => page.evaluate(id => window.__cloudHosts.ready(id), hostId),
    fail: reason => page.evaluate(([id, why]) => window.__cloudHosts.fail(id, why), [hostId, reason]),
    stop: () => page.evaluate(id => window.__cloudHosts.stop(id), hostId),
  };
}
