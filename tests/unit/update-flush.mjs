// 更新の前の保存を、最小の DOM と偽の保存で流す。
//   - 前に失敗した設定・モードの保存（拒否のまま残った約束）があっても、更新の保存は止まらない:
//     失敗の知らせは入力欄の上や会話に出て送信を止める役目。ここで止めると「再起動して更新」がその理由で進まなかった（0.42.5-beta.7 で修正）
//   - 走っている設定・モードの保存は終わるまで待つ
//   - 下書きの保存が失敗したときは、書きかけを失うおそれがあるので更新を止める
import { createConversationDrafts } from '../../web/ui/data/conversation-drafts.mjs';
import { createMainUpdateFlush } from '../../web/ui/data/conversation-writes.mjs';

export const name = 'update-flush';
export const title = '更新の前の保存: 前に失敗した設定・モードの保存で止まらない・走っている保存は待つ・下書きの失敗は止める';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
const gate = () => { const g = {}; g.promise = new Promise((res, rej) => { g.resolve = res; g.reject = rej; }); return g; };
// 拒否のまま残った保存の約束（client.mjs の設定とモードの保存と同じ。失敗は別の受け手が知らせ済み）
const rejected = (message) => { const p = Promise.reject(new Error(message)); p.catch(() => {}); return p; };
const throws = async (promise) => { try { await promise; return null; } catch (e) { return e.message; } };

export default async function (t) {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, { value: '', textContent: '' }); return els.get(id); };
  const state = { current: 's1', loadingSession: null, attached: [] };
  const draftsSaved = [];
  const existingSessions = new Set(['s1', 'd1', 'd2']);
  const drafts = createConversationDrafts({
    generation: () => 0,
    changed: () => {},
    sessionExists: async id => existingSessions.has(id),
    request: ({ sessionId, ...value }) => {
      const g = gate();
      draftsSaved.push({ id: sessionId, value, ...g });
      return g.promise;
    },
  });
  const context = {
    state, $, translate: (k) => k, creatingSession: null,
    saveDraft: () => Promise.resolve(),
    settingsWrites: new Map(), modeWrites: new Map(), drafts,
  };
  const flush = createMainUpdateFlush(context);

  // ---- 断る条件はそのまま（会話を作っている・開いている途中・保存先の無い下書き）
  context.creatingSession = Promise.resolve();
  t.ok('会話を作っている間は断る', (await throws(flush())) === 'app.update.loading');
  context.creatingSession = null; state.loadingSession = 's1';
  t.ok('会話を開いている途中も断る', (await throws(flush())) === 'app.update.loading');
  state.loadingSession = null; state.current = null; $('prompt').value = 'かきかけ';
  t.ok('保存先の会話が無い欄の下書きも断る', (await throws(flush())) === 'app.update.draftNoSession');
  state.current = 's1'; $('prompt').value = '';

  // ---- 前に失敗した設定・モードの保存は止めない（「選択したモデルは使用できません」で止まった 0.42.5-beta.2 の不具合）
  context.settingsWrites.set('s1', rejected('選択したモデルは使用できません'));
  context.modeWrites.set('s2', rejected('モードを保存できませんでした'));
  t.ok('前に失敗した設定・モードの保存が残っていても、更新の保存は進む', (await throws(flush())) === null);
  context.settingsWrites.clear(); context.modeWrites.clear();

  // ---- 走っている設定・モードの保存は終わるまで待つ
  const pendingSettings = gate(), pendingMode = gate();
  context.settingsWrites.set('s1', pendingSettings.promise);
  context.modeWrites.set('s2', pendingMode.promise);
  let done = false;
  const waiting = flush().then(() => { done = true; });
  await settle();
  t.ok('走っている設定の保存が終わるまでは戻らない', !done);
  pendingSettings.resolve({}); await settle();
  t.ok('モードの保存も待つ', !done);
  pendingMode.resolve({}); await waiting;
  t.ok('両方が終われば進む', done);

  // ---- 汚れた下書きは保存し直し、失敗は止める（書きかけを失うおそれ）
  drafts.replace('d1', { text: 'かきかけ', attached: [], dirty: true });
  drafts.replace('d2', { text: '保存済み', attached: [], dirty: false });
  drafts.replace('', { text: '仮置き', dirty: true });   // 会話の無い下書きは保存しない
  const failingDraft = flush();
  await settle();
  t.ok('会話の汚れた下書きだけを保存し直す', draftsSaved.length === 1 && draftsSaved[0].id === 'd1', JSON.stringify(draftsSaved.map(d => d.id)));
  draftsSaved[0].reject(new Error('disk'));
  t.ok('下書きの保存に失敗したら更新を止める', (await throws(failingDraft)) === 'disk');
  draftsSaved.length = 0;
  const savingDraft = flush();
  await settle();
  draftsSaved[0].resolve({});
  t.ok('下書きが保存できれば進む', (await throws(savingDraft)) === null);
  draftsSaved.length = 0;

  // ---- サーバーに無い会話の下書きは保存できないので、更新を止めない（捨てずに端末に残す）
  drafts.replace('gone', { text: '消えた会話の下書き', attached: [], dirty: true });
  const missingDraft = flush();
  await settle();
  t.ok('消えた会話の下書きも保存を試す', draftsSaved.length === 1 && draftsSaved[0].id === 'gone', JSON.stringify(draftsSaved.map(d => d.id)));
  draftsSaved[0].reject(new Error('セッションが見つかりません'));
  t.ok('会話が無ければ保存の失敗で更新を止めない', (await throws(missingDraft)) === null);
  // 「いま繋がっているホストに無い」は、消した会話と、別のワークスペース（組織）の会話を区別できない。書きかけは端末に残す
  t.ok('保存できない下書きは端末に残す（別のワークスペースの会話かもしれない）', drafts.get('gone')?.text === '消えた会話の下書き' && drafts.get('gone')?.dirty === true);
  draftsSaved.length = 0;
  const again = flush();
  await settle();
  draftsSaved[0].reject(new Error('セッションが見つかりません'));
  t.ok('残した下書きがあっても次の更新も止まらない', (await throws(again)) === null);
  draftsSaved.length = 0;

  const missingCurrent = createMainUpdateFlush({
    ...context,
    state: { ...state, current: 'gone' },
    saveDraft: async () => {
      drafts.replace('gone', { text: '開いている消えた会話の下書き', attached: [], dirty: true });
      throw new Error('セッションが見つかりません');
    },
  });
  const missingCurrentRun = throws(missingCurrent());
  await settle();
  // 開いている会話の下書きは、残りの下書きの保存（flushDrafts）でも保存を試す。どちらもサーバーには無い
  while (draftsSaved.length) draftsSaved.shift().reject(new Error('セッションが見つかりません'));
  t.ok('開いている会話もサーバーに無ければ更新を止めない', (await missingCurrentRun) === null);
  t.ok('開いていた保存できない下書きも端末に残す', drafts.get('gone')?.text === '開いている消えた会話の下書き');
  drafts.discard('gone');   // 以降の場面に持ち込まない

  // ---- 先に始まった下書き保存は、書き直さずに結果を待つ
  const running = throws(drafts.write('d2', { text: '編集中', revision: 'revised', dirty: true }));
  const update = throws(flush());
  await settle();
  t.ok('走っている下書きの保存を重複させない', draftsSaved.length === 1);
  draftsSaved[0].reject(new Error('disk'));
  t.ok('走っている下書きの保存の失敗でも更新を止める', (await update) === 'disk' && (await running) === 'disk');
}
