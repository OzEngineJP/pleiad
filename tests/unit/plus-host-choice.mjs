// Plus のブラウザーがつなぐホストの選び方（web/plus-host-choice.mjs）と、ホストの切り替えの入口の見せ方（web/plus-host-switch.mjs）。
// クラウドのホストが止まっているとき、一覧の先頭の起動中の PC（このブラウザーを許可していない古い PC）を選んでいた不具合の試験。
//   - 選ぶ順: 最後に使ったホスト → 許可済みの起動中の PC → クラウド（止まっていても起動できるなら）→ 許可していない PC → 版が古い PC
//   - つながった PC を覚え、断られた PC を忘れる。選び直しは 1 回だけ。ログアウトで忘れる。保存できなくても開いている間は覚える
//   - 入口: いまのホストの名前（PC の名前かクラウド）と、つながっていない間だけ状態。メニューはクラウド → PC、組織の古い版の PC は選べない行
import fs from 'node:fs';
import { chooseHost, createHostMemory } from '../../web/plus-host-choice.mjs';
import { hostNote, hostSwitchView } from '../../web/plus-host-switch.mjs';

export const name = 'plus-host-choice';
export const title = 'Plus のブラウザーのホストの選び方（最後に使った・許可済み・クラウド・許可前・版が古い）と切り替えの入口';

const cloud = { id: 'cloud', name: 'Cloud', kind: 'cloud', status: 'ready' };
const cloudOff = { ...cloud, status: 'offline' };
const oldPc = { id: 'old', name: 'Old PC', kind: 'pc', status: 'ready' };
const homePc = { id: 'home', name: 'Home PC', kind: 'pc', status: 'ready' };
const sleepingPc = { id: 'sleep', name: 'Sleeping PC', kind: 'pc', status: 'offline' };
const stalePc = { id: 'stale', name: 'Stale PC', kind: 'pc', status: 'ready', updateRequired: true };

function fakeStorage() {
  const data = new Map();
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

export default async function (t) {
  // ---- 選ぶ順
  {
    const id = (hosts, memory) => chooseHost(hosts, memory)?.id;
    // 今回の不具合: クラウドが止まっていて、先頭に許可していない古い PC がある。許可済みの PC を先に選ぶ
    t.ok('許可済みの起動中の PC を、一覧の先頭の許可していない PC より先に選ぶ',
      id([oldPc, homePc, cloudOff], { approved: ['home'], cloudEnabled: true }) === 'home');
    t.ok('最後に使ったホストがまだ使えれば、それを最初に選ぶ（許可済みの PC より先）',
      id([homePc, cloud], { last: 'cloud', approved: ['home'] }) === 'cloud');
    t.ok('最後に使った PC が眠っている → 次の順（許可済みの PC）へ',
      id([sleepingPc, homePc, cloud], { last: 'sleep', approved: ['home'] }) === 'home');
    t.ok('最後に使った PC が古い版になった → 選ばない',
      id([stalePc, cloud], { last: 'stale' }) === 'cloud');
    t.ok('許可済みの PC が無い → 自分のクラウド（起動中）',
      id([oldPc, cloud], {}) === 'cloud');
    t.ok('許可済みの PC が無い → 止まっているクラウドでも、起動できるアカウントならクラウド（起こして待つ）',
      id([oldPc, cloudOff], { cloudEnabled: true }) === 'cloud');
    t.ok('止まっているクラウドを起動できないアカウント → 許可していない PC（許可を頼む案内）',
      id([oldPc, cloudOff], { cloudEnabled: false }) === 'old');
    t.ok('クラウドを持たない → 許可していない PC', id([sleepingPc, oldPc], {}) === 'old');
    t.ok('許可済みでも、眠っている PC は選ばない', id([sleepingPc, oldPc], { approved: ['sleep'] }) === 'old');
    t.ok('起動中の PC が古い版のものだけ → その PC（更新の案内）', id([sleepingPc, stalePc], {}) === 'stale');
    t.ok('起動中のものが無い → クラウド → 先頭', id([sleepingPc, cloudOff], {}) === 'cloud' && id([sleepingPc], {}) === 'sleep');
    t.ok('クラウドの確認から戻った（preferred）は最優先', id([homePc, cloud], { preferred: 'cloud', last: 'home', approved: ['home'] }) === 'cloud');
    t.ok('ホストが無い → undefined', chooseHost([], {}) === undefined);
  }

  // ---- 覚えること
  {
    const storage = fakeStorage();
    const memory = createHostMemory({ storage });
    t.ok('はじめは何も覚えていない', JSON.stringify(memory.read('a', 'w')) === JSON.stringify({ approved: [] }));
    memory.used('a', 'w', homePc);
    memory.used('a', 'w', cloud);
    let read = memory.read('a', 'w');
    t.ok('つながったホストを最後に使ったホストにし、PC だけ許可済みに足す', read.last === 'cloud' && read.approved.join() === 'home');
    t.ok('別のワークスペース・アカウントとは混ぜない', memory.read('a', 'other').approved.length === 0 && memory.read('b', 'w').approved.length === 0);
    t.ok('保存は 1 つの鍵（読み直しても同じ）', createHostMemory({ storage }).read('a', 'w').approved.join() === 'home');
    memory.used('a', 'w', homePc);
    memory.forget('a', 'w', 'home');
    read = memory.read('a', 'w');
    t.ok('断られた PC は許可済みから外し、最後に使ったホストなら、それも忘れる', read.approved.length === 0 && read.last === undefined);
    memory.choose('a', 'w', 'old');
    t.ok('選び直しは 1 回だけ使う', memory.take('a', 'w') === 'old' && memory.take('a', 'w') === undefined);
    for (let i = 0; i < 25; i++) memory.used('a', 'w', { id: `pc${i}`, kind: 'pc' });
    read = memory.read('a', 'w');
    t.ok('許可済みは新しい 20 台まで', read.approved.length === 20 && read.approved[19] === 'pc24' && read.approved[0] === 'pc5');
    memory.clear();
    t.ok('ログアウトで、すべて忘れる', !storage.data.size && memory.read('a', 'w').approved.length === 0);
    storage.data.set('pleiad.plusHosts.v1', '{broken');
    t.ok('壊れた保存は空として読む', memory.read('a', 'w').approved.length === 0);
    const failing = createHostMemory({ storage: { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); }, removeItem() {} } });
    failing.used('a', 'w', homePc);
    t.ok('保存できない（プライベートの窓・容量）→ 例外を出さない', failing.read('a', 'w').approved.length === 0);
    const inMemory = createHostMemory({ storage: null });
    inMemory.used('a', 'w', homePc);
    t.ok('保存先が無い → 開いている間だけ覚える', inMemory.read('a', 'w').last === 'home');
  }

  // ---- 切り替えの入口
  {
    const tt = (key, params) => (params ? `${key}(${Object.values(params).join(',')})` : key);
    const n = host => hostNote(host, tt).replace('app.hostSwitch.', '');
    t.ok('行の状態: クラウド起動中・止まっている / PC 許可済み・起動中・オフライン・更新',
      [n(cloud), n(cloudOff), n({ ...homePc, approved: true }), n(oldPc), n(sleepingPc), n(stalePc)].join()
        === 'ready,stopped,readyApproved,ready,offline,update');
    const hosts = [oldPc, { ...homePc, approved: true }, cloud];
    const view = hostSwitchView({ state: 'ready', host: { ...homePc }, hosts, updatesRequired: ['Team Old PC'] }, tt);
    t.ok('つながっている → PC の名前だけ（状態を添えない）', view.name === 'Home PC' && view.suffix === '');
    t.ok('メニューはクラウド → PC の順、いまのホストに印',
      view.rows.map(row => `${row.label}:${row.checked ? 1 : 0}`).join() === 'app.hostSwitch.cloud:0,Old PC:0,Home PC:1,Team Old PC:0');
    t.ok('組織の古い版の PC は、選べない行で「更新が要ります」', view.rows.at(-1).disabled === true && view.rows.at(-1).note === 'app.hostSwitch.update');
    const onCloud = hostSwitchView({ state: 'cloud-stopped', host: cloudOff, hosts: [cloudOff] }, tt);
    t.ok('クラウドにつないでいて止まっている → 「クラウド · 止まっています」', onCloud.name === 'app.hostSwitch.cloud' && onCloud.suffix === 'app.hostSwitch.stopped');
    const stale = hostSwitchView({ state: 'update-required', host: { id: 'stale', name: 'Stale PC', kind: 'pc', status: 'ready', updateRequired: true }, hosts: [stalePc] }, tt);
    t.ok('古い版の PC → 「Stale PC · 更新が要ります」', stale.name === 'Stale PC' && stale.suffix === 'app.hostSwitch.update');
    const asking = hostSwitchView({ state: 'approval-required', host: oldPc, hosts: [oldPc] }, tt);
    t.ok('起動中の PC に許可が要る → 状態を添えない（訳は入口の案内）', asking.name === 'Old PC' && asking.suffix === '');
    const connecting = hostSwitchView({ state: 'connecting', host: oldPc, hosts: [oldPc] }, tt);
    t.ok('つなぐ途中は状態を添えない', connecting.suffix === '');
    const none = hostSwitchView({ state: 'no-host', hosts: [] }, tt);
    t.ok('ホストが無い → 「未選択」、行は無い', none.name === 'app.hostSwitch.none' && none.rows.length === 0);
  }

  // 入口の無い窓（埋め込みの会話画面など）では setupPlusHostSwitch が null。ページを離れるときに落ちない（e2e で pageerror になった）
  {
    const startup = fs.readFileSync(new URL('../../web/client-wire/startup.mjs', import.meta.url), 'utf8');
    t.ok('入口の片付けは、入口の無い窓では何もしない',
      /app\.plusSwitch\?\.dispose\(\)/.test(startup) && !/app\.plusSwitch\.dispose\(\)/.test(startup));
  }
}
