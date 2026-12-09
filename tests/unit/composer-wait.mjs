import { createChatAttachments } from '../../web/composer/chat-attachments.mjs';
// 入力欄の待ち（web/composer-wait.mjs、docs/design-system.md「入力欄の待ち」）。
//   - 書けない待ち（会話を開く・初めて接続するまで）は readonly + aria-busy。disabled にしない。150ms を越えてから見せる
//   - 読み込みの失敗で欄を書けるように戻し、欄の上に理由と「もう一度読む」。送信は押せない（理由を title に）
//   - 送った発言の「送信中」・送信待ち・送れなかったは、入力欄ではなく会話の中の吹き出しへ出す（待たせる部品は持たない）
// client.mjs の流れ（作っている間に書いた字が残る・失敗で欄が戻る）はブラウザーで tests/browser/composer-loading.cjs。
// ここではその配線がコードに載っているかも見る。
import { readFileSync } from 'node:fs';
import { N } from '../lib/dom-stub.mjs';
import { createComposerWait } from '../../web/composer-wait.mjs';
import { readClient } from '../lib/cut-source.mjs';

export const name = 'composer-wait';
export const title = '入力欄の待ち（書けない待ち・読み込みの失敗・保留）';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

function setup() {
  const box = new N('div'), prompt = new N('textarea'), send = new N('button'), note = new N('div'), busyLine = new N('div'), busyText = new N('span');
  busyText.id = 'composerBusyText';
  busyLine.append(busyText);
  busyLine.hidden = true; note.hidden = true;
  send.title = 'send';
  const icon = new N('svg');
  send.append(icon);
  prompt.value = '';
  let timers = [];
  const setTimer = (fn) => { const h = { fn }; timers.push(h); return h; };
  const clearTimer = (h) => { timers = timers.filter(x => x !== h); };
  const flush = () => { const run = timers; timers = []; for (const h of run) h.fn(); };
  let changes = 0;
  const w = createComposerWait({ box, prompt, send, note, busyLine, busyText, t: (k) => `[${k}]`,
    runMark: () => { const s = new N('span'); s.className = 'run'; return s; }, onChange: () => changes++, setTimer, clearTimer });
  return { w, box, prompt, send, note, busyLine, busyText, icon, flush, pending: () => timers.length, changes: () => changes };
}

export default function (t) {
  {
    const s = setup();
    s.w.busy('connect');
    t.ok('書けない待ちは readonly（disabled ではない。キーボードを閉じず IME を切らない）', s.prompt.readOnly === true && !s.prompt.disabled);
    t.ok('箱に aria-busy、欄の説明に待機文言', s.box.getAttribute('aria-busy') === 'true' && s.prompt.getAttribute('aria-describedby') === 'composerBusyText'
      && s.busyText.textContent === '[chat.composer.connecting]');
    t.ok('150ms までは見た目を変えない（ちらつかせない）', s.busyLine.hidden === true && !s.box.hasAttribute('data-wait') && s.pending() === 1);
    t.ok('送信は押せない', s.w.blocksSend() && !s.w.accepts());
    s.flush();
    t.ok('150ms を越えたら弧・流れる棒・data-wait', s.busyLine.hidden === false && s.box.getAttribute('data-wait') === 'connect'
      && s.busyLine.querySelector('.run') && s.busyLine.querySelector('.composer-busy-bar'));
    s.w.idle();
    t.ok('解くと書ける・aria-busy と弧を外す', s.prompt.readOnly === false && !s.box.hasAttribute('aria-busy') && !s.box.hasAttribute('data-wait')
      && s.busyLine.hidden && !s.busyLine.querySelector('.run') && s.busyLine.children.length === 1 && !s.w.blocksSend());
  }
  {
    const s = setup();
    s.w.busy('connect');
    t.ok('初めての接続は「接続しています…」', s.busyText.textContent === '[chat.composer.connecting]');
    s.w.idle();
    t.ok('150ms より前に終われば何も出さない', s.pending() === 0 && s.busyLine.hidden);
  }
  {
    const s = setup();
    s.w.busy('starting');
    t.ok('起動待ちは readonly・送信も封鎖・文言は起動しています', s.prompt.readOnly && s.w.blocksSend() && !s.w.accepts()
      && s.busyText.textContent === '[chat.composer.starting]');
    s.flush();
    t.ok('150ms を過ぎたら起動待ちの行を出す', s.busyLine.hidden === false && s.box.getAttribute('data-wait') === 'starting');
    s.w.idle();
    t.ok('起動が終われば書けるに戻る', s.prompt.readOnly === false && !s.box.hasAttribute('aria-busy') && !s.box.hasAttribute('data-wait') && s.w.accepts());
  }
  {
    const s = setup();
    s.w.busy('access');
    t.ok('アクセス確認では履歴の待ち表示を重ねず、入力と送信を保留する', s.pending() === 0 && s.prompt.readOnly && !s.w.accepts());
    s.w.failed(() => {}, true);
    t.ok('アクセスを確認できない場合は再試行まで入力を保留する', s.prompt.readOnly && s.w.blocksSend() && !s.w.accepts());
    s.w.idle();
    let retried = 0;
    s.w.failed(() => retried++);
    t.ok('読み込みに失敗したら欄を書けるように戻す', s.prompt.readOnly === false && !s.prompt.disabled && !s.box.hasAttribute('aria-busy') && s.w.accepts());
    t.ok('送信は押せないまま、理由を title に', s.w.blocksSend() && s.send.getAttribute('title') === '[chat.composer.historyNotLoaded]');
    const button = s.note.querySelector('button');
    t.ok('欄の上に理由と「もう一度読む」', !s.note.hidden && s.note.shown.includes('[chat.composer.historyNotLoaded]') && button?.textContent === '[chat.composer.historyRetry]');
    button.onclick();
    t.ok('「もう一度読む」で読み直す', retried === 1);
    s.w.busy('access');
    t.ok('読み直し始めたら理由を消し、title を戻す', s.note.hidden && s.send.getAttribute('title') === 'send');
    s.w.idle();
    t.ok('読めたら送信できる', !s.w.blocksSend());
  }
  {
    const s = setup();
    t.ok('送信を待たせる部品（queue・unqueue・cancel・queued）は持たない', !('queue' in s.w) && !('unqueue' in s.w) && !('cancel' in s.w) && !('queued' in s.w));
    s.prompt.value = 'hello';
    s.w.busy('connect'); s.flush(); s.w.idle();
    t.ok('待ちを解くと欄は書ける・字は保つ・送信ボタンは弧に差し替えない', s.prompt.readOnly === false && s.prompt.value === 'hello'
      && s.send.children[0] === s.icon && !s.send.classList.contains('wait'));
  }
  {
    // 設定（作業ディレクトリ）を保存できなかった: 欄は書ける、欄の上に強い字の理由と操作、送信は押せない見た目（disabled にしない）
    const s = setup();
    let retried = 0;
    s.w.hold('✕ reason', [{ label: 'retry', onClick: () => retried++ }, { label: 'cancel', onClick: () => {} }]);
    t.ok('保留: 欄は書ける・送信は disabled にせず aria-disabled と理由の title', s.w.held && s.w.accepts() && !s.prompt.readOnly && !s.send.disabled
      && s.send.getAttribute('aria-disabled') === 'true' && s.send.classList.contains('blocked') && s.send.getAttribute('title') === '✕ reason');
    t.ok('保留: 欄の上に理由（強い字）と操作', !s.note.hidden && s.note.dataset.kind === 'held' && s.note.querySelector('b')?.textContent === '✕ reason'
      && s.note.querySelectorAll('button').length === 2);
    s.note.querySelector('button').onclick();
    t.ok('保留: 操作のボタンを押せる', retried === 1);
    s.w.busy('access'); s.w.failed(() => {});
    t.ok('読み込みの失敗の一行が優先する', s.note.dataset.kind === 'failed');
    s.w.busy('access'); s.w.idle();
    t.ok('失敗が解けたら保留の一行を出し直す', !s.note.hidden && s.note.dataset.kind === 'held');
    const first = s.note.querySelector('button');
    let focused = null;
    first.focus = () => { focused = first; };
    t.ok('保留: focusAction で一行の先頭の操作（再試行）へ', s.w.focusAction() === true && focused === first);
    s.w.release();
    t.ok('保留が無ければ focusAction は何もしない', s.w.focusAction() === false);
    t.ok('解くと一行を消し、送信を元に戻す', !s.w.held && s.note.hidden && !s.send.hasAttribute('aria-disabled') && !s.send.classList.contains('blocked') && s.send.getAttribute('title') === 'send');
  }

  // ---------------------------------------------------------------- 配線（client.mjs・index.html・style.css・辞書）
  const client = readClient();
  const writes = read('web/ui/data/conversation-writes.mjs');
  const settings = read('web/ui/data/session-settings.mjs');
  const delivery = read('web/composer/chat-delivery.mjs');
  const startNew = writes.slice(writes.indexOf('async function startNew('), writes.indexOf('function branchIsFresh('));
  t.ok('新しい会話: 作成後に欄を写しで上書きしない（refresh の間に書いた字が消えていた）', !/draftText/.test(startNew) && !/\$\('prompt'\)\.value = draft/.test(startNew));
  t.ok('新しい会話: select は fresh（欄に触らない）で開き、欄の字をこの会話の下書きにする', /select\(result\.sessionId, \{ fresh: true(, hostId: creationHost)?(, after: listing)? \}\)/.test(startNew) && /saveDraft\(\)/.test(startNew) && /dropBlankDraft\(\)/.test(startNew));
  t.ok('新しい会話: 別の会話から移ったときだけ欄を空にする', /if \(source\) \{\s*ports\.draftRevision = randomId\(\);\s*\$\('prompt'\)\.value = ''/.test(startNew));
  const select = writes.slice(writes.indexOf('async function select('), writes.indexOf('async function paintSession('));
  t.ok('会話を開く: アクセスが確定した会話は下書き入力を解く', /if \(editable\) \{\s*\$\("prompt"\)\.disabled = false;\s*if \(composerWait\.mode !== null\) composerWait\.idle\(\)/.test(select) && /composerWait\.busy\('access'\)/.test(select));
  t.ok('会話を開く: fresh では下書きを読み直さない', /if \(!fresh\) ports\.loadDraft\(\)/.test(select));
  t.ok('読み込みの失敗: 欄を戻して「もう一度読む」（composerWait.failed → select retry）', /composerWait\.failed\(\(\) => select\(id, \{ retry: true \}\),/.test(select));
  t.ok('初めての接続まで「接続しています…」', /composerWait\.busy\("connect"\);/.test(client)
    && /reason.*update-restart/.test(client) && /composerWait\.busy\("connect"\);[\s\S]*?connect\(\);/.test(client));
  t.ok('作成中の送信は入力欄で待たせず、吹き出しを出して作る（composerWait.queue は無い）', !/composerWait\.queue\(/.test(delivery) && /ports\.creatingSession \?\? ports\.startNew\(\)/.test(delivery));
  t.ok('設定を保存できなかった会話は送らず、理由の一行へフォーカス（composerWait.hold・point）', /composerWait\.hold\(/.test(settings) && /if \(ports\.composerWait\.held\) \{ ports\.composerWait\.point\(\); return; \}/.test(delivery));
  const hold = settings.slice(settings.indexOf('function syncSettingsHold('), settings.indexOf('function paintSettingsNotice('));
  t.ok('「再試行」: また失敗したら出し直した一行の先頭のボタンへ、通ったら入力欄へ（押したボタンが消えて body に落ちていた）',
    /const retry = \(\) => \{\s*drop\(\);/.test(hold) && /Promise\.resolve\(work\)\.then\(\(\) => \{ if \(state.current === id && lost\(\)\) \$\("prompt"\)\.focus\(\); \}, \(\) => \{ if \(state.current === id && lost\(\) && !composerWait\.focusAction\(\)\) \$\("prompt"\)\.focus\(\); \}\)/.test(hold)
      && /onClick: retry/.test(hold));
  const saved = Promise.resolve();
  let patch;
  const attachments = createChatAttachments({ current: 'chat', reserveSettings: value => { patch = value; return saved; } });
  t.ok('applyCwd は保存の結果（reserveSettings の約束）を返す', attachments.applyCwd('D:/work') === saved && patch?.cwd === 'D:/work');
  const html = read('web/index.html');
  t.ok('index.html に欄の上の一行と欄の中の待機表示', /id="composerNote"[^>]*role="status"/.test(html) && /id="composerBusy"/.test(html) && /id="composerBusyText"/.test(html));
  const css = read('web/style.css');
  t.ok('style.css: 待ちは 150ms 後の data-wait で字を隠し、流れる棒は reduced-motion で止める', /\.cbox\[data-wait\] :is\(#prompt,#thPrompt,#chFeedPrompt,#wkPrompt\)/.test(css) && /\.composer-busy-bar\{animation:none\}/.test(css));
  const keys = ['connecting', 'historyNotLoaded', 'historyRetry'];
  const missing = ['ja', 'en'].flatMap(lang => { const c = JSON.parse(read(`web/locales/${lang}/ui.json`)).chat.composer; return keys.filter(k => !c[k]).map(k => `${lang}:${k}`); });
  t.ok('文言は ja・en の辞書にある', missing.length === 0, missing.join(' '));

  // 止まったクラウド: 開いただけでは起こさず、送れるように欄を解く（Plus の状態を見張る）
  {
    const s = setup();
    const listeners = new Set();
    const plus = {
      status: { state: 'connecting' },
      subscribeStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
    s.w.busy('connect');
    s.w.watchConnect(plus);
    t.ok('クラウドの状態がまだ分からない間は、接続待ちのまま（書けない）', s.w.mode === 'connect' && s.prompt.readOnly === true);
    plus.status = { state: 'cloud-stopped' };
    for (const fn of [...listeners]) fn(plus.status);
    t.ok('クラウドが止まっていて PC も無いと分かったら、送れば起こすので欄を書けるようにする',
      s.w.mode === null && s.prompt.readOnly === false && s.w.accepts());
    s.w.watchConnect(plus);
    t.ok('見張りは 1 つだけ（二重に購読しない）', listeners.size === 1);
    s.w.unwatchConnect();
    t.ok('外すと購読をやめる', listeners.size === 0);
  }
  {
    const s = setup();
    s.w.busy('connect');
    s.w.watchConnect({ status: { state: 'cloud-stopped' }, subscribeStatus: () => () => {} });
    t.ok('開いた時点で既に止まっていても、同じように欄を書けるようにする', s.w.mode === null && s.prompt.readOnly === false);
  }

}
