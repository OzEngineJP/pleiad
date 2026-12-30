// 宛先の要否の表（web/host-destinations.mjs）が、命令と画面の op の全部を 1 回ずつ載せているか。
// 落ちたら: 新しい命令・op を、host（ほかのホストの会話・画面からも呼ぶ）・screen・id のどれかに足す。消した名前は表から外す。
import { COMMANDS } from '../../core/protocol.mjs';
import { registry } from '../../core/ops/index.mjs';
import { probeOps } from '../../core/ops/probe.mjs';
import { HOST_TARGET } from '../../core/ops/policy.mjs';
import { destinationNames, destinationOf } from '../../web/host-destinations.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { NO_HOST } from '../../web/host-ref.mjs';
import { pendingNames } from '../lib/pending-destinations.mjs';

export const name = 'host-destinations';
// 命令・op を足した PR でも必ず流す（表を写しとして突き合わせる。tests/lib/runner-plan.mjs の TRAITS）
export const traits = ['snapshot'];
export const title = '画面が送る命令と op は、宛先（ホスト）の要否を 1 つずつ宣言している';

export default async function run(t) {
  const testOnly = new Set(probeOps.map((op) => op.id));
  const all = {
    command: [...COMMANDS],
    op: registry.ops.filter((op) => op.surfaces.ui === true && !testOnly.has(op.id)).map((op) => op.id),
  };
  for (const [type, expected] of Object.entries(all)) {
    const groups = destinationNames(type);
    const listed = [...groups.host, ...groups.screen, ...groups.id];
    const missing = expected.filter((name) => !listed.includes(name));
    t.ok(`${type}: 宛先の要否を書き忘れた名前が無い`, missing.length === 0, missing.length ? `web/host-destinations.mjs に足す: ${missing.join(' ')}` : '');
    const unknown = listed.filter((name) => !expected.includes(name));
    t.ok(`${type}: 表に、もう無い名前が残っていない`, unknown.length === 0, unknown.join(' '));
    const twice = listed.filter((name, i) => listed.indexOf(name) !== i);
    t.ok(`${type}: どの名前も 1 つの組だけに載る`, twice.length === 0, twice.join(' '));
    // 食い違うと、画面が宛先を落としてサーバーに断られるか、サーバーが確かめないまま受ける。画面の REQUIRED・NARROWING と HOST_TARGET の両方を直す
    const addressed = expected.filter((name) => destinationOf(type, name).addressed);
    const same = (names, target) => names.toSorted().join(' ') === target[`${type}s`].toSorted().join(' ');
    t.ok(`${type}: 受けた PC が宛先を確かめる共有・許可の操作は、画面とサーバーの表で同じ`,
      same(addressed.filter((name) => destinationOf(type, name).required), HOST_TARGET.widening)
        && same(addressed.filter((name) => !destinationOf(type, name).required), HOST_TARGET.narrowing), addressed.join(' '));
  }
  const stale = pendingNames.filter(key => !destinationNames('command').host.includes(key) && !destinationNames('op').host.includes(key));
  t.ok('未対応の一覧はホストごとに扱う操作だけ', !stale.length, stale.join(' '));
  const sent = [];
  const own = 'a'.repeat(26);
  const other = 'b'.repeat(26);
  const warnings = [];
  const options = {
    localHostId: () => own, localRequestHost: async command => sent.push(command),
    reportMissingDestination: key => warnings.push(key),
  };
  const strict = createHostRouter({ ...options, pendingDestinations: new Set(pendingNames) });
  for (const command of ['gitStatus', 'worktreeCheck', 'listDirs', 'slashSkills', 'nativeInstructions', 'agentMcp', 'markRead', 'invoke']) {
    const error = await strict.requestHost(command, { op: 'files.listDirs', args: {} }).catch(e => e);
    t.ok(`${command}: 宛先のない要求は送らない`, error?.code === NO_HOST && !sent.length);
  }
  // PC を使える相手・端末を広げる操作は、試験の外（宛先なしを記録だけで許す所）でも手元へ倒さない
  const loose = createHostRouter(options);
  const widening = [['sharedHostPolicySet'], ['setRemoteSettings'], ['remotePairingStart'], ['remotePairingApprove'], ['remotePcWorkspaces', { pcHostId: other }],
    ['remotePlusRequestsResume'], ['plusHostRebind'],
    ...['plus.syncSetEnabled', 'plus.syncApprove', 'plus.syncAcceptRestart', 'plus.syncRecoveryStop', 'plus.hostReregister'].map(op => ['invoke', { op, args: { hostId: other } }])];
  for (const [command, args = {}] of widening) {
    const error = await loose.requestHost(command, args).catch(e => e);
    t.ok(`${args.op ?? command}: 宛先のない共有・許可の変更は送らない`, error?.code === NO_HOST && !sent.length);
    t.ok(`${args.op ?? command}: 宛先があればそのホストへ送る`, loose.hostForRequest(command, { ...args, hostId: own }) === own);
  }
  t.ok('宛先があればそのホストへ送る', strict.hostForRequest('gitStatus', { hostId: other }) === other);
  const pending = createHostRouter({ ...options, pendingDestinations: new Set(['prefs']) });
  t.ok('画面自身の操作と未対応の操作は従来どおり', strict.hostForRequest('remoteStatus') === own && pending.hostForRequest('prefs') === own);
  const normal = createHostRouter(options);
  for (let i = 0; i < 2; i++) normal.hostForRequest('gitStatus');
  t.ok('通常は引数を含めず名前だけ一度記録する', warnings.join() === 'gitStatus');
}
