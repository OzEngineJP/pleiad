// 更新の前の保存を、最小の DOM と偽の保存で流す。下書きは端末が正で、サーバーへの保存は短く試すだけ。
//   - 前に失敗した設定・モードの保存（拒否のまま残った約束）があっても、更新の保存は止まらない（0.42.5-beta.7）
//   - 走っている設定・モードの保存は終わるまで待つ（ただし上限まで）
//   - 下書きのサーバーへの保存が失敗・間に合わなくても更新は進み、下書きは端末に残り、開き直した後に送り直される
//   - 会話の読み込み中・会話に結び付いていない入力欄の下書きでも更新は止めない
//   - 断るのは、端末に書けたことを確かめられないときだけ
import { createConversationDrafts } from '../../web/ui/data/conversation-drafts.mjs';
import { createMainUpdateFlush } from '../../web/ui/data/conversation-writes.mjs';

export const name = 'update-flush';
export const title = '更新の前の保存: サーバーへの保存の失敗・遅れで止まらない・下書きは端末に残り送り直される・端末に書けないときだけ断る';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
const gate = () => { const g = {}; g.promise = new Promise((res, rej) => { g.resolve = res; g.reject = rej; }); return g; };
// 拒否のまま残った保存の約束（client.mjs の設定とモードの保存と同じ。失敗は別の受け手が知らせ済み）
const rejected = (message) => { const p = Promise.reject(new Error(message)); p.catch(() => {}); return p; };
const throws = async (promise) => { try { await promise; return null; } catch (e) { return e.message; } };
const LIMIT = 40;

export default async function (t) {
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const hostId = 'a'.repeat(26);
  const saved = [];
  const makeDrafts = ({ storage: where = storage, request } = {}) => createConversationDrafts({
    storage: where, randomId: () => 'r', generation: () => 0, changed: () => {}, notConnected: () => 'not connected',
    sessionExists: async () => true,
    request: request ?? (({ sessionId, ...value }) => {
      const g = gate();
      saved.push({ id: sessionId, value, ...g });
      return g.promise;
    }),
  });
  const drafts = makeDrafts();
  const context = {
    translate: (k) => k, creatingSession: null, limit: LIMIT,
    saveDraft: () => Promise.resolve(),
    settingsWrites: new Map(), modeWrites: new Map(), drafts,
  };
  const flush = createMainUpdateFlush(context);
  const stored = () => new Map(JSON.parse(store.get('pleiad-drafts-v1') ?? '[]'));

  // ---- 会話の読み込み中・会話に結び付いていない入力欄の下書きでも断らない
  // （読み込みは読むだけ。会話に結び付かない下書き '' は端末に残り、再起動の後に戻る）
  drafts.replace('', { text: 'かきかけ', attached: [], dirty: true });
  t.ok('会話に結び付いていない入力欄の下書きでも更新は進む', (await throws(flush())) === null);
  t.ok('その下書きは端末に書かれる', stored().get('')?.text === 'かきかけ');
  t.ok('開き直した画面にもそのまま読める', makeDrafts().get('')?.text === 'かきかけ');
  drafts.discard('');

  // ---- 会話を作っている間は、数秒だけ終わるのを待つ。終わらなくても進む
  const creating = gate();
  context.creatingSession = creating.promise;
  let done = false;
  const waitingCreate = flush().then(() => { done = true; });
  await settle();
  t.ok('会話の作成中は、終わるのを待つ', !done);
  creating.resolve();
  await waitingCreate;
  t.ok('作成が終われば進む', done);
  context.creatingSession = new Promise(() => {});
  t.ok('作成が終わらなくても、上限で進む', (await throws(flush())) === null);
  context.creatingSession = null;

  // ---- 前に失敗した設定・モードの保存は止めない（「選択したモデルは使用できません」で止まった 0.42.5-beta.2 の不具合）
  context.settingsWrites.set('s1', rejected('選択したモデルは使用できません'));
  context.modeWrites.set('s2', rejected('モードを保存できませんでした'));
  t.ok('前に失敗した設定・モードの保存が残っていても、更新の保存は進む', (await throws(flush())) === null);
  context.settingsWrites.clear(); context.modeWrites.clear();

  // ---- 走っている設定・モードの保存は終わるまで待つ（上限まで）
  const pendingSettings = gate(), pendingMode = gate();
  context.settingsWrites.set('s1', pendingSettings.promise);
  context.modeWrites.set('s2', pendingMode.promise);
  let finished = false;
  const waiting = flush().then(() => { finished = true; });
  await settle();
  t.ok('走っている設定の保存が終わるまでは戻らない', !finished);
  pendingSettings.resolve({}); await settle();
  t.ok('モードの保存も待つ', !finished);
  pendingMode.resolve({}); await waiting;
  t.ok('両方が終われば進む', finished);
  context.settingsWrites.set('s1', new Promise(() => {}));
  t.ok('終わらない設定の保存があっても、上限で進む', (await throws(flush())) === null);
  context.settingsWrites.clear();

  // ---- 汚れた下書きだけを保存し直す。成功すれば保存済みになる
  drafts.replace('d1', { hostId, text: 'かきかけ', attached: [], dirty: true });
  drafts.replace('d2', { hostId, text: '保存済み', attached: [], dirty: false });
  const savingDraft = flush();
  await settle();
  t.ok('会話の汚れた下書きだけを保存し直す', saved.length === 1 && saved[0].id === 'd1', JSON.stringify(saved.map(d => d.id)));
  saved[0].resolve({});
  t.ok('下書きが保存できれば進む', (await throws(savingDraft)) === null);
  t.ok('保存できた下書きは保存済みになる', drafts.get('d1')?.dirty === false);
  saved.length = 0;

  // ---- サーバーへの保存が失敗しても、更新は進み、下書きは端末に残り、再起動の後に送り直される
  drafts.replace('d1', { hostId, text: '失敗する書きかけ', attached: [], dirty: true });
  const failing = flush();
  await settle();
  saved[0].reject(new Error('disk'));
  t.ok('サーバーへの保存が失敗しても更新は進む', (await throws(failing)) === null);
  t.ok('失敗した下書きは端末に dirty のまま書かれる', stored().get('d1')?.text === '失敗する書きかけ' && stored().get('d1')?.dirty === true);
  saved.length = 0;
  const restarted = makeDrafts();
  t.ok('再起動の後も、端末の下書きがそのまま読める', restarted.get('d1')?.text === '失敗する書きかけ' && restarted.get('d1')?.dirty === true);
  const resending = restarted.flush();
  await settle();
  t.ok('再起動の後に、サーバーへ送り直す', saved.length === 1 && saved[0].id === 'd1' && saved[0].value.text === '失敗する書きかけ', JSON.stringify(saved.map(d => d.id)));
  saved[0].resolve({});
  await resending;
  t.ok('送り直せたら保存済みになる', restarted.get('d1')?.dirty === false && stored().get('d1')?.dirty === false);
  saved.length = 0;

  // ---- サーバーが返事をしなくても、上限で更新は進む（端末に残したまま）
  drafts.replace('d1', { hostId, text: '返事が来ない書きかけ', attached: [], dirty: true });
  const startedAt = Date.now();
  t.ok('サーバーの返事が来なくても更新は進む', (await throws(flush())) === null);
  t.ok('待つのは上限まで', Date.now() - startedAt < 1000);
  t.ok('返事が来ない下書きも端末に残る', stored().get('d1')?.text === '返事が来ない書きかけ' && stored().get('d1')?.dirty === true);
  saved.length = 0;

  // ---- 保存先が無い会話の下書きも止めない。そのホストが「無い」と答えたときだけ捨てる（draft-host-routing）
  drafts.replace('gone', { hostId, text: '消えた会話の下書き', attached: [], dirty: true });
  const missingDraft = flush();
  await settle();
  const gone = saved.find(entry => entry.id === 'gone');
  gone.reject(new Error('セッションが見つかりません'));
  t.ok('会話が無ければ保存の失敗で更新を止めない', (await throws(missingDraft)) === null);
  t.ok('保存できない下書きは端末に残す（別のワークスペースの会話かもしれない）', drafts.get('gone')?.text === '消えた会話の下書き' && drafts.get('gone')?.dirty === true);
  drafts.discard('gone'); drafts.discard('d1');
  saved.length = 0;

  drafts.replace('unknown', { text: '送り先の分からない下書き', attached: [], dirty: true });
  t.ok('ホストの印がない下書きは送らず、更新を止めない', (await throws(flush())) === null && saved.length === 0);
  t.ok('送れない下書きは端末に残す', stored().get('unknown')?.dirty === true);
  drafts.discard('unknown');

  // ---- 画面の下書き（saveDraft）の失敗でも止めない
  const failingScreen = createMainUpdateFlush({
    ...context,
    saveDraft: async () => { drafts.replace('d3', { hostId, text: '画面の下書き', attached: [], dirty: true }); throw new Error('セッションが見つかりません'); },
  });
  t.ok('画面の下書きの保存が失敗しても更新は進む', (await throws(failingScreen())) === null);
  t.ok('その下書きは端末に書かれる', stored().get('d3')?.text === '画面の下書き');
  drafts.discard('d3');

  // ---- 断るのは、端末に書けたことを確かめられないときだけ（理由をはっきり出す）
  const full = makeDrafts({ storage: { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } } });
  const fullFlush = createMainUpdateFlush({ ...context, drafts: full, saveDraft: () => Promise.resolve() });
  t.ok('残す下書きが無ければ、端末に書けなくても進む', (await throws(fullFlush())) === null);
  full.replace('', { text: '会話作成前', attached: [], dirty: true });
  t.ok('会話作成前の下書きだけでも端末に書けなければ更新を断る', (await throws(fullFlush())) === 'app.update.draftNotKept');
  full.discard('');
  full.replace('d1', { hostId, text: '書けない書きかけ', attached: [], dirty: true });
  const refused = fullFlush();
  await settle();
  saved.length = 0;
  t.ok('端末に書けないときは理由を出して断る', (await throws(refused)) === 'app.update.draftNotKept');
}
