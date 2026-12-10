// ワークスペースの切り替え中の帯（web/workspace-switch-gate.mjs）の安全弁: 受け手の読み直しが返らないまま止まっても、
// 切り替えを始めてから SWITCH_SETTLE_LIMIT_MS たったら残りを待たずに印を外して出す。古い切り替えの時間切れは新しい切り替えに効かない。
// 帯の見た目と途中のコマは tests/browser/workspace-switch-isolation.mjs（5b）。
import { mock } from 'node:test';
import {
  SWITCH_SETTLE_LIMIT_MS, beginWorkspaceSwitch, holdWorkspaceSwitch, resetWorkspaceSwitch, workspaceSwitchAnswered, workspaceSwitchSnapshot,
} from '../../web/workspace-switch-gate.mjs';

export const name = 'workspace-switch-gate';
export const title = 'ワークスペースの切り替え中の帯: hold が外れないまま止まっても、上限の時間で印を外して出す';

/** 印だけを見る偽の document（bot の面・チャットの面、設定は開いていない） */
function fakeDoc(face = 'chat') {
  return {
    body: { classList: { contains: name => name === 'channels' && face === 'channels' } },
    documentElement: { dataset: {} },
    getAnimations: () => [],
  };
}

export default async function (t) {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // 1. 受け手が hold したまま返らない: 上限の手前までは帯のまま、上限で印が外れる
    const doc = fakeDoc('channels');
    resetWorkspaceSwitch(doc);
    beginWorkspaceSwitch('personal');
    holdWorkspaceSwitch('channels', 'personal');   // 返された release を呼ばない（読み直しが止まった）
    workspaceSwitchAnswered();
    mock.timers.tick(1);
    t.ok('押した後は帯の印が付き、読み直しを待っている', doc.documentElement.dataset.wsVeil === 'channels' && workspaceSwitchSnapshot().phase === 'loading');
    mock.timers.tick(SWITCH_SETTLE_LIMIT_MS - 2);
    t.ok('上限の手前では、まだ帯のまま', doc.documentElement.dataset.wsVeil === 'channels');
    mock.timers.tick(1);
    t.ok('上限を越えたら、hold が残っていても印を外して出す', !('wsVeil' in doc.documentElement.dataset) && workspaceSwitchSnapshot().phase === 'closing');

    // 2. 前の切り替えの時間切れは、後から始めた切り替えを外さない（番号で捨てる）
    const doc2 = fakeDoc('chat');
    resetWorkspaceSwitch(doc2);
    beginWorkspaceSwitch('acme');
    holdWorkspaceSwitch('chat', 'acme');
    mock.timers.tick(SWITCH_SETTLE_LIMIT_MS / 2);
    beginWorkspaceSwitch('personal');
    holdWorkspaceSwitch('chat', 'personal');
    workspaceSwitchAnswered();
    mock.timers.tick(SWITCH_SETTLE_LIMIT_MS / 2 + 1);
    t.ok('前の切り替えの上限の時刻では、後の切り替えの帯は残る', doc2.documentElement.dataset.wsVeil === 'chat' && workspaceSwitchSnapshot().to === 'personal');
    mock.timers.tick(SWITCH_SETTLE_LIMIT_MS / 2);
    t.ok('後の切り替えの上限で印が外れる', !('wsVeil' in doc2.documentElement.dataset) && workspaceSwitchSnapshot().phase === 'closing');

    // 3. ふつうに揃ったときは、上限を待たずにすぐ出て、後から時間切れが来ても何も起きない
    const doc3 = fakeDoc('chat');
    resetWorkspaceSwitch(doc3);
    beginWorkspaceSwitch('acme');
    const release = holdWorkspaceSwitch('chat', 'acme');
    workspaceSwitchAnswered();
    release();
    mock.timers.tick(1);
    const settledSeq = workspaceSwitchSnapshot().seq;
    t.ok('hold が全部外れたら、次のコマで出す', !('wsVeil' in doc3.documentElement.dataset) && workspaceSwitchSnapshot().phase === 'closing');
    mock.timers.tick(SWITCH_SETTLE_LIMIT_MS);
    t.ok('揃った後の時間切れは何もしない', workspaceSwitchSnapshot().phase === 'closing' && workspaceSwitchSnapshot().seq === settledSeq);
  } finally {
    mock.timers.reset();
    resetWorkspaceSwitch();
  }
}
