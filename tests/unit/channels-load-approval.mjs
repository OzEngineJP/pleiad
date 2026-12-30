// 読み込みの失敗の欄の、PC の許可の案内（web/channels/retry-load.mjs）。接続と画面は偽物で、本物の許可は使わない。
// 頼むのはボタンを押したときだけ。PC 版の窓（reapprove）と時間切れはブラウザーの試験（tests/browser/host-approval-thread.mjs）で
// 通らないので、ここで確かめる。
import { t as tr } from '../../web/i18n.mjs';
import { failedLoad } from '../../web/channels/retry-load.mjs';
import { createFeed } from '../../web/channels/feed.mjs';
import { withPage } from '../lib/channels-page.mjs';

export const name = 'channels-load-approval';
export const title = '読み込みの失敗の欄: PC の許可の案内・依頼・断られた後・読み直し';

const PC = 'Fixture PC';

function setup(initial, { onlyApproval = false } = {}) {
  const calls = { approve: 0, retry: 0, read: 0 };
  const listeners = new Set();
  const shown = [];
  const connection = {
    kind: 'peer', state: 'approval-required', approvalCode: null, reason: null, wakeReason: null, ...initial,
    onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    retry() { calls.retry += 1; },
    approve() { calls.approve += 1; },
  };
  const move = next => { Object.assign(connection, next); for (const fn of [...listeners]) fn(); };
  const state = { seq: 1 };
  const loader = failedLoad({
    host: { hostConnections: { hostConnection: () => connection }, hostName: () => PC },
    state, error: { hostId: 'h_pc' }, pane: { show: view => shown.push(view) }, onlyApproval,
    loading: { loading: 'loading' }, message: () => 'generic failure', read: () => { calls.read += 1; },
  });
  return { calls, shown, connection, move, state, loader, last: () => shown.at(-1)?.error };
}

export default async function (t) {
  const need = tr('app.hostNotice.approve.title', { host: PC });
  const action = tr('app.hostNotice.approve.action');

  {
    const s = setup({});
    t.ok('許可前は、許可が要る文と頼むボタンを出し、開いただけでは頼まない',
      s.last()?.message === need && s.last()?.retryLabel === action && s.calls.approve === 0, JSON.stringify(s.shown));
    s.last().retry();
    t.ok('押すと 1 回だけ頼む', s.calls.approve === 1 && s.calls.retry === 0, JSON.stringify(s.calls));
    s.move({ approvalCode: '1234' });
    t.ok('返事を待つ間は確認コードを出し、ボタンを出さない',
      s.last()?.message === tr('composer.place.pending.approval', { host: PC, code: '1234' }) && !s.last()?.retry, JSON.stringify(s.last()));
    s.move({ state: 'connecting', approvalCode: null });
    s.move({ state: 'ready' });
    s.move({ state: 'ready' });
    t.ok('許可されたら、押し直さずに 1 回だけ読み直す', s.calls.read === 1 && s.calls.approve === 1, JSON.stringify(s.calls));
  }
  {
    const s = setup({ state: 'error', wakeReason: 'rejected' });
    t.ok('断られたら、その旨と頼むボタンを出す（自分からは頼み直さない）',
      s.last()?.message === tr('channels:feed.approvalDeclined', { host: PC }) && s.last()?.retryLabel === action
      && s.calls.retry === 0 && s.calls.approve === 0, JSON.stringify(s.shown));
    s.last().retry();
    s.move({ state: 'connecting', wakeReason: null });
    s.move({ state: 'approval-required' });
    s.move({ state: 'approval-required' });
    t.ok('断られた後に押すと、つなぎ直してから 1 回だけ頼む', s.calls.retry === 1 && s.calls.approve === 1, JSON.stringify(s.calls));
  }
  {
    const s = setup({ state: 'error', wakeReason: 'expired' });
    t.ok('時間切れは、別の文で出す', s.last()?.message === tr('channels:feed.approvalExpired', { host: PC }), JSON.stringify(s.last()));
  }
  {
    const s = setup({ state: 'offline' });
    t.ok('許可と関係ない失敗は、今の失敗の表示のまま',
      s.last()?.message === 'generic failure' && s.last()?.retryLabel === tr('channels:feed.retry'), JSON.stringify(s.last()));
  }
  {
    const s = setup({ state: 'ready' }, { onlyApproval: true });
    t.ok('出すものが無いだけの面は、許可が足りなければ案内を出し、足りていれば何もしない',
      s.shown.length === 0 && !s.loader.approving() && s.calls.read === 0, JSON.stringify(s.shown));
  }

  // 保存先の定義だけで開くチャンネルは投稿を読みに行かないので失敗にならない。「投稿がありません」で終わらせない
  await withPage(async ui => {
    let approve = 0, allowed = false;
    const listeners = new Set();
    const connection = { kind: 'peer', get state() { return allowed ? 'ready' : 'approval-required'; }, approvalCode: null,
      onState(fn) { listeners.add(fn); return () => listeners.delete(fn); }, retry() {}, approve() { approve += 1; } };
    const host = {
      state: { sessions: [], backends: [] }, watchSession: async () => ({}), loadModes: async () => ({}), loadSkills: async () => [],
      createChannelPosts: ui.createChannelPosts, createComposerNotices: ui.createComposerNotices,
      createThreadComposer: ui.createThreadComposer, createTocRowsPresentation: ui.createTocRowsPresentation,
      renderAssistantMarkdown: text => text,
      hostConnections: { hostConnection: () => connection }, hostName: () => PC,
      channelHost: () => 'hostpcrzzzzzzzzzzzzl56od73', readsStored: () => !allowed,
      async invoke(op, args) {
        if (op === 'channels.get') return { id: args.channelId, kind: 'channel', name: 'daily', members: [], ...(allowed ? {} : { fromPlace: true }) };
        if (op === 'bots.list') return { bots: [] };
        if (op === 'channels.read') return { posts: [{ id: 'P', channelId: 'c1', at: Date.now(), author: { kind: 'human' }, text: 'HELLO FROM THE PC' }], summaries: {}, derived: [], threads: [] };
        return {};
      },
      invokeOn: (_hostId, op, args) => host.invoke(op, args),
    };
    const feed = createFeed(host);
    const settle = () => new Promise(resolve => setTimeout(resolve, 50)); // wait: 偽の読み込みと描画が済むまで
    try {
      await feed.show({ kind: 'channel', id: 'c1', hostId: 'hostpcrzzzzzzzzzzzzl56od73' });
      await settle();
      const failed = () => document.querySelector('.ch-failed');
      t.ok('保存先の定義で開いて出すものが無ければ、許可の案内とボタンを出し、開いただけでは頼まない',
        failed()?.textContent.includes(need) && failed()?.textContent.includes(action) && approve === 0, failed()?.textContent);
      failed()?.querySelector('button')?.click();
      t.ok('保存先の定義の面でも、押すと 1 回だけ頼む', approve === 1, String(approve));
      allowed = true;
      for (const fn of [...listeners]) fn();
      await settle();
      t.ok('許可されたら投稿を読み込んで、案内を消す',
        !failed() && document.body.textContent.includes('HELLO FROM THE PC'), document.body.textContent.slice(0, 400));
    } finally {
      feed.unwatchRemovals();
      feed.hide();
    }
  });

  // PC 版: main の admit は接続の状態を変えないので、頼んでいる段は画面が持つ
  const before = Object.getOwnPropertyDescriptor(globalThis, 'pleiadDesktop');
  try {
    let asked = 0, answer, onCode;
    globalThis.pleiadDesktop = { hosts: {
      admit: () => { asked += 1; return new Promise(resolve => { answer = resolve; }); },
      onCode: fn => { onCode = fn; return () => { onCode = null; }; },
    } };
    const s = setup({ kind: 'desktop', state: 'no-access', reason: 'reapprove' });
    t.ok('PC 版も、開いただけでは頼まずに案内とボタンを出す',
      s.last()?.message === tr('settingsHost.denied', { name: PC }) && s.last()?.retryLabel === tr('settingsHost.approve') && asked === 0,
      JSON.stringify(s.shown));
    const press = s.last().retry;
    press();
    press();
    onCode('5678');
    t.ok('PC 版: 押すと 1 回だけ頼み、確認コードを出して待つ',
      asked === 1 && s.last()?.message === tr('composer.place.pending.approval', { host: PC, code: '5678' }) && !s.last()?.retry,
      JSON.stringify(s.last()));
    answer({ ok: false, code: 'denied', message: 'x' });
    await new Promise(resolve => setImmediate(resolve));
    t.ok('PC 版: 断られたら、その旨と頼むボタンを出す',
      s.last()?.message === tr('channels:feed.approvalDeclined', { host: PC }) && Boolean(s.last()?.retry), JSON.stringify(s.last()));
    s.last().retry();
    answer({ ok: true });
    await new Promise(resolve => setImmediate(resolve));
    s.move({ state: 'ready', reason: null });
    t.ok('PC 版: 許可されたら、つなぎ直して 1 回だけ読み直す', asked === 2 && s.calls.retry === 1 && s.calls.read === 1, JSON.stringify(s.calls));
  } finally {
    if (before) Object.defineProperty(globalThis, 'pleiadDesktop', before);
    else delete globalThis.pleiadDesktop;
  }
}
