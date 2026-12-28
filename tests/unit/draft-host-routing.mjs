// 下書きの宛先。端末の下書き（pleiad-drafts-v1）はホストで分かれていないので、下書きにその会話のホストを持たせる。
//   - 保存も「会話があるか」の確かめも、下書きのホストへ送る（画面を開き直して会話のホストをルーターが忘れても、手元へ送らない）
//   - 捨てるのは、そのホスト自身が「会話が無い」と答えたときだけ（本当に消した会話）
//   - ホストの口が使えない（止まったクラウド・切れている）ときは、起こさず・待たず・捨てず、更新は止めない
//   - 止まっているだけのクラウドへは送らず、保存の失敗にもしない（切れている PC などの失敗はそのまま知らせる）
//   - ホストを持たない下書き（前の版が残したもの）は、どこへも送らず、捨てない。その会話を開いて書けば、ホストを持つ
//   - 手元のホストだけを使う人の動きは変えない（手元の会話は手元へ送り、手元が「無い」と答えれば捨てる）
import { createHostRouter } from '../../web/host-router.mjs';
import { createConversationDrafts, createDraftSessionExists } from '../../web/ui/data/conversation-drafts.mjs';

export const name = 'draft-host-routing';
export const title = '下書きの宛先: 保存も確かめも下書きのホストへ・そのホストが「無い」と答えたときだけ捨てる・使えないホストは待たずに残す';

const OWN = 'ownhostownhostownhoqgp5zic';
// 組織のホストの ID（中継の ID と同じ形 /^[a-z2-7]{26}$/）
const HOST_ORG = 'hostorgzzzzzzzzzzzzzzzzzzz';
const throws = async (promise) => { try { await promise; return null; } catch (e) { return e.message; } };
const notFound = () => Object.assign(new Error('session not found'), { code: 'SESSION_NOT_FOUND' });
const stopped = () => Object.assign(new Error('cloud-stopped'), { hostId: HOST_ORG, state: 'cloud-stopped' });

function rig() {
  const log = { local: [], org: [] };
  // ホストごとの返事。保存と「会話があるか」の返事を差し替える
  const reply = {
    local: { save: () => ({}), exists: () => ({}) },
    org: { save: () => ({}), exists: () => ({}) },
  };
  const answer = (host) => async (command, args) => {
    log[host].push({ command, args });
    if (command === 'saveDraft') return reply[host].save(args);
    if (command === 'invoke' && args.op === 'sessions.get') return reply[host].exists(args);
    return {};
  };
  const newRouter = () => createHostRouter({
    localHostId: () => OWN,
    localRequestHost: answer('local'),
    hostConnections: {
      hostConnection: id => ({ hostId: id, kind: 'desktop', state: 'ready', generation: 1, command: answer('org') }),
    },
  });
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  let n = 0;
  // 画面を開き直すたびに、ルーターも下書きも作り直す（端末の下書きだけが残る）
  const open = ({ ready = () => true } = {}) => {
    const router = newRouter();
    const request = (command, args) => router.requestHost(command, args);
    const drafts = createConversationDrafts({
      storage, randomId: () => `r${++n}`, changed: () => {}, generation: () => 0, notConnected: () => 'not connected',
      request: args => request('saveDraft', args),
      sessionExists: createDraftSessionExists((op, args, hostId) => request('invoke', { op, args, ...(hostId ? { hostId } : {}) })),
      hostOf: id => router.knownHostOfSession(id),
      hostReady: ready,
    });
    return { router, drafts };
  };
  const clear = () => { log.local.length = 0; log.org.length = 0; };
  return { log, reply, open, clear, store };
}

export default async function (t) {
  // ---- 組織のホストの会話に書く。止まったクラウドへは送れず、端末にだけ残る
  {
    const { log, reply, open, clear, store } = rig();
    reply.org.save = () => { throw stopped(); };
    const first = open();
    first.router.setCurrent(HOST_ORG, 's-org');
    await throws(first.drafts.edit('s-org', { text: '組織の書きかけ', attached: [] }, { debounce: false }));
    const kept = first.drafts.get('s-org');
    t.ok('下書きにその会話のホストを持たせる', kept?.hostId === HOST_ORG && kept.dirty === true, JSON.stringify(kept));
    t.ok('普段の保存は会話のホストへ送る（手元へは送らない）', log.org.length === 1 && log.org[0].args.sessionId === 's-org' && log.local.length === 0, JSON.stringify(log));
    t.ok('端末に残る下書きもホストを持つ', JSON.parse(store.get('pleiad-drafts-v1'))[0][1].hostId === HOST_ORG);

    // ---- 画面を開き直す。ルーターは会話のホストを忘れているが、下書きが覚えている
    clear();
    reply.org.save = () => ({});
    const second = open();
    t.ok('開き直すとルーターは会話のホストを知らない', second.router.knownHostOfSession('s-org') === null);
    await second.drafts.flush();
    t.ok('開き直した後の保存も、下書きのホストへ送る（手元へ送らない）', log.org.length === 1 && log.org[0].args.sessionId === 's-org' && log.local.length === 0, JSON.stringify(log));
    t.ok('ホストへ送る宛先の印は、ホストへは渡さない', !('hostId' in log.org[0].args));
    t.ok('保存できた下書きは、保存済みになる', second.drafts.get('s-org')?.dirty === false && second.drafts.get('s-org')?.hostId === HOST_ORG);
  }

  // ---- 止まっているだけのクラウドへは送らない。失敗にせず端末に持ち、起きたら最新の分だけを送る
  {
    const sent = [], seen = [];
    let stoppedNow = true;
    let fail = null;
    const store = new Map();
    let full = false, writes = 0;
    const drafts = createConversationDrafts({
      storage: {
        getItem: key => store.get(key) ?? null,
        setItem: (key, value) => { writes++; if (full) throw new Error('QuotaExceededError'); store.set(key, value); },
      },
      randomId: (() => { let n = 0; return () => `h${++n}`; })(),
      changed: (id, status) => seen.push(status), generation: () => 0, notConnected: () => 'x',
      request: async args => { if (fail) throw fail(); sent.push(args.text); },
      hostOf: () => HOST_ORG, hostReady: () => !stoppedNow, hostStopped: () => stoppedNow,
    });
    const first = await throws(drafts.edit('s-org', { text: '古い書きかけ', attached: [] }, { debounce: false }));
    await drafts.edit('s-org', { text: '新しい書きかけ', attached: [] }, { debounce: false });
    t.ok('止まっているクラウドへは送らない', sent.length === 0, JSON.stringify(sent));
    t.ok('止まっているクラウドへの保存は失敗にしない', first === null && !seen.includes('failed') && seen.includes('held'), JSON.stringify({ first, seen }));
    t.ok('端末には保存前の印つきで残る', drafts.get('s-org')?.dirty === true && JSON.parse(store.get('pleiad-drafts-v1'))[0][1].text === '新しい書きかけ');
    stoppedNow = false;
    await drafts.flush();
    t.ok('起きたら最新の分だけを送る', sent.join() === '新しい書きかけ' && drafts.get('s-org')?.dirty === false, JSON.stringify(sent));

    // 送る間に止まった
    seen.length = 0;
    let atSend = 0;
    fail = () => { stoppedNow = true; atSend = writes; return stopped(); };
    const during = await throws(drafts.edit('s-org', { text: '送る間に止まる', attached: [] }, { debounce: false }));
    t.ok('送る間に止まったクラウドも失敗にしない', during === null && !seen.includes('failed') && drafts.get('s-org')?.dirty === true, JSON.stringify({ during, seen }));
    t.ok('送る間に止まったときは端末を書き直さない（別のタブの分を消さない）', atSend > 0 && writes === atSend, JSON.stringify({ atSend, writes }));

    // 端末にも書けなければ、文はどこにも残らないので失敗を知らせる
    full = true;
    seen.length = 0;
    fail = null;
    const before = sent.length;
    const unkept = await throws(drafts.edit('s-org', { text: '止まっていて端末にも書けない', attached: [] }, { debounce: false }));
    t.ok('止まっていて端末に書けなければ失敗を知らせる（送らない）', unkept !== null && seen.includes('failed') && !seen.includes('held') && sent.length === before, JSON.stringify({ unkept, seen, sent }));
    stoppedNow = false;
    seen.length = 0;
    fail = () => { stoppedNow = true; return stopped(); };
    const cut = await throws(drafts.edit('s-org', { text: '送る間に止まり端末にも書けない', attached: [] }, { debounce: false }));
    t.ok('送る間に止まって端末に書けなければ失敗を知らせる', cut !== null && seen.includes('failed') && !seen.includes('held'), JSON.stringify({ cut, seen }));
    full = false;

    // 止まったクラウドでない失敗（切れた PC・断られた）は、知らせる
    stoppedNow = false;
    for (const [what, error] of [['切れた PC', Object.assign(new Error('offline'), { state: 'offline' })], ['断られた', new Error('disk')]]) {
      seen.length = 0;
      fail = () => error;
      const failed = await throws(drafts.edit('s-org', { text: what, attached: [] }, { debounce: false }));
      t.ok(`${what}ときの保存の失敗は知らせる`, failed !== null && seen.includes('failed'), JSON.stringify({ failed, seen }));
    }
  }

  // ---- ホストの口が使えないときは、起こさず・待たず・捨てず、更新は止めない
  {
    const { log, open } = rig();
    const away = open({ ready: id => id !== HOST_ORG });
    away.drafts.replace('s-org', { text: '組織の書きかけ', attached: [], dirty: true, hostId: HOST_ORG });
    const run = await throws(away.drafts.flush());
    t.ok('使えないホストの下書きは保存も確かめも試さない', log.org.length === 0 && log.local.length === 0, JSON.stringify(log));
    t.ok('使えないホストがあっても更新は止めない', run === null);
    t.ok('使えないホストの下書きは端末に残る', away.drafts.get('s-org')?.text === '組織の書きかけ' && away.drafts.get('s-org')?.dirty === true);
  }

  // ---- 試す途中でホストが止まった・切れたときも、残して更新は止めない（会話があるかも分からない）
  {
    const { reply, open } = rig();
    reply.org.save = () => { throw stopped(); };
    reply.org.exists = () => { throw stopped(); };
    const app = open();
    app.drafts.replace('s-org', { text: '組織の書きかけ', attached: [], dirty: true, hostId: HOST_ORG });
    t.ok('保存の途中で止まったクラウドは、更新を止めない', (await throws(app.drafts.flush())) === null);
    t.ok('止まったクラウドの下書きは残る', app.drafts.get('s-org')?.text === '組織の書きかけ');
  }

  // ---- そのホスト自身が「会話が無い」と答えたら、本当に消した会話。下書きを捨てる（確かめは下書きのホストへ）
  {
    const { log, reply, open, clear } = rig();
    reply.org.save = () => { throw new Error('セッションが見つかりません'); };
    reply.org.exists = () => { throw notFound(); };
    const app = open();
    app.drafts.replace('s-gone', { text: '消した会話の下書き', attached: [], dirty: true, hostId: HOST_ORG });
    t.ok('ホストが「無い」と答えても更新は止めない', (await throws(app.drafts.flush())) === null);
    t.ok('「無い」と確かめたのは、下書きのホスト（手元ではない）', log.org.some(e => e.command === 'invoke' && e.args.op === 'sessions.get') && log.local.length === 0, JSON.stringify(log));
    t.ok('そのホストが「無い」と答えた下書きは捨てる', app.drafts.get('s-gone') === undefined);
    clear();
    await app.drafts.flush();
    t.ok('捨てた下書きは、次の更新で試さない', log.org.length === 0 && log.local.length === 0);
  }

  // ---- ホストが「ある」のに保存できない（ディスクなど）でも、更新は止めない。端末に残し、開き直した後に送り直す
  {
    const { log, reply, open, clear, store } = rig();
    reply.org.save = () => { throw new Error('disk'); };
    const app = open();
    app.drafts.replace('s-org', { text: '組織の書きかけ', attached: [], dirty: true, hostId: HOST_ORG });
    t.ok('会話があるのに保存できなくても更新は止めない', (await throws(app.drafts.flush())) === null);
    t.ok('保存できなかった下書きは端末に書かれ、dirty のまま残る', app.drafts.keep() && JSON.parse(store.get('pleiad-drafts-v1'))[0][1].dirty === true);
    clear();
    reply.org.save = () => ({});
    const reopened = open();
    t.ok('開き直した後も、端末の下書きがそのまま読める', reopened.drafts.get('s-org')?.text === '組織の書きかけ' && reopened.drafts.get('s-org')?.dirty === true);
    await reopened.drafts.flush();
    t.ok('開き直した後に、下書きのホストへ送り直す', log.org.length === 1 && log.org[0].args.text === '組織の書きかけ' && reopened.drafts.get('s-org')?.dirty === false, JSON.stringify(log));
  }

  // ---- 端末に書けたことを確かめられないときだけ、残せない（keep が false）
  {
    const { open } = rig();
    const full = open();
    full.drafts.replace('s-full', { text: '書きかけ', attached: [], dirty: true });
    t.ok('端末に書けた下書きは残せる', full.drafts.keep() === true);
    const broken = createConversationDrafts({
      storage: { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } },
      randomId: () => 'r', changed: () => {}, generation: () => 0, notConnected: () => 'x', request: async () => ({}),
    });
    t.ok('保存するものが無ければ、書けなくても残せる', broken.keep() === true);
    broken.replace('s-full', { text: '書きかけ', attached: [], dirty: true });
    t.ok('端末がいっぱいで書けないときは残せない', broken.keep() === false);
    broken.replace('s-full', { text: '書きかけ', attached: [], dirty: false });
    t.ok('保存済みになれば、書けなくても残せる', broken.keep() === true);
  }

  // ---- ホストを持たない下書き（前の版が残したもの）: 「無い」と返っても捨てない。会話を開いて書けばホストを持つ
  {
    const { log, reply, open, clear } = rig();
    reply.local.save = () => { throw new Error('セッションが見つかりません'); };
    reply.local.exists = () => { throw notFound(); };
    const app = open();
    app.drafts.replace('s-old', { text: '前の版の下書き', attached: [], dirty: true });
    const failed = await throws(app.drafts.flush());
    t.ok('ホストを持たない下書きは、どこへも送らず更新を止めない', failed === null && log.local.length === 0 && log.org.length === 0, JSON.stringify({ failed, log }));
    t.ok('ホストを持たない下書きは捨てない（別のホストの会話かもしれない）', app.drafts.get('s-old')?.text === '前の版の下書き');
    clear();
    reply.org.save = () => ({});
    app.router.setCurrent(HOST_ORG, 's-old');
    await app.drafts.edit('s-old', { text: '前の版の下書き', attached: [], dirty: false }, { debounce: false });
    t.ok('会話を開いて保存すれば、その会話のホストへ送る', log.org.length === 1 && log.local.length === 0, JSON.stringify(log));
    t.ok('保存するとホストを持つ', app.drafts.get('s-old')?.hostId === HOST_ORG && app.drafts.get('s-old')?.dirty === false);
  }

  // ---- 手元のホストだけを使う人: 手元の会話は手元へ送り、手元が「無い」と答えたら捨てる。保存できれば何も変わらない
  {
    const { log, reply, open, clear } = rig();
    const app = open();
    app.router.setCurrent(OWN, 's1');
    await app.drafts.edit('s1', { text: '手元の書きかけ', attached: [] }, { debounce: false });
    t.ok('手元の会話は手元へ送る', log.local.length === 1 && log.org.length === 0 && app.drafts.get('s1')?.hostId === OWN && app.drafts.get('s1')?.dirty === false, JSON.stringify(log));
    clear();
    app.drafts.replace('s-del', { text: '消した手元の会話', attached: [], dirty: true, hostId: OWN });
    reply.local.save = () => { throw new Error('セッションが見つかりません'); };
    reply.local.exists = () => { throw notFound(); };
    t.ok('手元が「無い」と答えても更新は止めない', (await throws(app.drafts.flush())) === null);
    t.ok('手元が「無い」と答えた下書きは捨てる（たまらない）', app.drafts.get('s-del') === undefined && log.org.length === 0);
  }
}
