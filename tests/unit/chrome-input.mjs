import { inputCommands, createPageInput } from '../../core/chrome/input.mjs';
import { access, readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';

// 同じタブの隔離環境を再利用し、Chrome に渡す監視コードをそのまま動かす。
async function checkProbe(t) {
  const listeners = new Map(), observers = new Set(), frames = new Set();
  const messages = [], changes = [];
  class Observer {
    observe() { observers.add(this); }
    disconnect() { observers.delete(this); }
  }
  class HTMLSelectElement {
    tagName = 'SELECT';
    options = [{ label: 'A', parentElement: {} }];
    isConnected = true;
    getBoundingClientRect() { return { width: 1, height: 1 }; }
    dispatchEvent(event) { changes.push(event.type); }
  }
  const field = new HTMLSelectElement();
  const world = createContext({
    HTMLSelectElement, Event, MutationObserver: Observer, ResizeObserver: Observer,
    document: { querySelectorAll: () => [field] }, innerHeight: 100,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type).delete(fn); },
    requestAnimationFrame(fn) { frames.add(fn); return fn; },
    cancelAnimationFrame(fn) { frames.delete(fn); },
  });
  let source, current;
  const send = async (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top' } } };
    if (method === 'Page.createIsolatedWorld') {
      t.ok('既存タブと同じ隔離環境を使う', params.worldName === 'ply-input' && params.frameId === 'top');
      return { executionContextId: 41 };
    }
    if (method === 'Runtime.addBinding') {
      world[params.name] = payload => current.event('Runtime.bindingCalled', { name: params.name, executionContextId: 41, payload });
    }
    if (method === 'Page.addScriptToEvaluateOnNewDocument') {
      t.ok('次の文書も同じ隔離環境で監視する', params.worldName === 'ply-input');
      source = params.source;
      return { identifier: 'script' };
    }
    if (method === 'Runtime.evaluate') return { result: { value: runInContext(params.expression, world) } };
  };
  const connect = async () => {
    current = createPageInput({ send, emit: message => messages.push(message.type) });
    await current.start();
  };
  function check(label, active = 1) {
    t.ok(label + 'の監視数', ['scroll', 'resize', 'focusin'].every(type => listeners.get(type).size === active)
      && observers.size === 2 * active);
    t.ok(label + 'の初回通知数', messages.splice(0).join() === (active ? 'fields' : ''));
    for (const fn of listeners.get('scroll')) fn();
    for (const fn of frames) fn();
    frames.clear();
    t.ok(label + 'のスクロール通知数', messages.splice(0).join() === (active ? 'fields' : ''));
  }
  await connect();
  check('通常');
  runInContext(source, world);
  check('再登録');
  for (const fn of listeners.get('scroll')) fn();
  await current.dispose();
  check('解除', 0);

  // 旧版の切断時に監視解除が届かなかったタブ。旧監視は旧名で通知し続ける。
  let stale = 0, removed = 0;
  const refresh = () => stale++;
  world.addEventListener('scroll', refresh);
  world.__plyInput = { refresh, dispose() {
    removed++;
    world.removeEventListener('scroll', refresh);
    delete world.__plyInput;
  } };
  await connect();
  check('旧版から再接続');
  t.ok('旧監視を一度だけ解除し、旧通知は送らない', removed === 1 && stale === 0);
  await connect();
  check('新版から再接続');
  await current.input({ type: 'field', id: 1 });
  await current.input({ type: 'select', id: 1, selected: [0] });
  t.ok('選択肢の通知と選択の反映は各一回', messages.join() === 'select' && changes.join() === 'input,change');
  await current.dispose();
}

export const name = 'chrome-input';
export const title = '映像からの入力: IME・ドラッグ・隔離した入力欄・ダイアログ・ファイル選択';
export default async function (t) {
  await checkProbe(t);
  const composition = inputCommands({ type: 'composition', text: 'にほん' });
  t.ok('変換中は確定せず imeSetComposition に送る', composition[0][0] === 'Input.imeSetComposition' && composition[0][1].selectionEnd === 3);
  t.ok('空の変換は変換の取り消し、長すぎる変換は断る', inputCommands({ type: 'composition', text: '' }).length === 1 && !inputCommands({ type: 'composition', text: 'a'.repeat(2001) }).length);
  t.ok('右クリックとドラッグの押下・移動・解放', inputCommands({ type: 'context', x: 1, y: 2 })[0][1].button === 'right' && ['start', 'move', 'end'].map(phase => inputCommands({ type: 'drag', phase, x: 10, y: 20 })[0][1].type).join() === 'mousePressed,mouseMoved,mouseReleased');
  t.ok('不正なドラッグを送らない', !inputCommands({ type: 'drag', phase: 'move', x: NaN, y: 3 }).length);
  const calls = [], messages = [];
  const send = async (method, params) => {
    calls.push({ method, params });
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 41 };
    if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script' };
    return { result: { value: true } };
  };
  const input = createPageInput({ send, emit: message => messages.push(message) });
  try {
    await input.start();
    t.ok('ページの main world に入力用の binding を出さない', calls.find(call => call.method === 'Runtime.addBinding').params.executionContextName === 'ply-input');
    input.event('Runtime.bindingCalled', { name: 'pleiadInput', executionContextId: 9, payload: '{"type":"fields","fields":[]}' });
    input.event('Runtime.bindingCalled', { name: 'plyInput', executionContextId: 41, payload: '{"type":"fields"}' });
    input.event('Runtime.bindingCalled', { name: 'pleiadInput', executionContextId: 41, payload: '{"type":"dialog"}' });
    t.ok('旧名・対象外の種類・別の world からの出来事を受け取らない', messages.length === 0);
    input.event('Runtime.bindingCalled', { name: 'pleiadInput', executionContextId: 41, payload: '{"type":"fields","fields":[]}' });
    t.ok('隔離した world の入力欄の位置を受け取る', messages.at(-1).type === 'fields');
    t.ok('ページが出していないダイアログに応答しない', !await input.input({ type: 'dialog', accept: true }));
    input.event('Page.javascriptDialogOpening', { type: 'prompt', message: '<script>page</script>', defaultPrompt: 'initial' });
    t.ok('ページの prompt をシート用のデータにする', messages.at(-1).dialogType === 'prompt' && messages.at(-1).defaultPrompt === 'initial');
    await input.input({ type: 'dialog', accept: true, text: '日本語' });
    t.ok('prompt の確定を CDP に渡す', calls.at(-1).method === 'Page.handleJavaScriptDialog' && calls.at(-1).params.promptText === '日本語');
    t.ok('選択欄は番号だけ受け、不正な式を受けない', await input.input({ type: 'select', id: 2, selected: [0, 3] }) && !await input.input({ type: 'select', id: '2);bad()', selected: [1] }));
    t.ok('ファイルの要求が無ければ、ホストへのファイル作成をしない', !await input.input({ type: 'files', files: [{ name: 'note.txt', data: 'YQ==' }] }));
    input.event('Page.fileChooserOpened', { backendNodeId: 37, mode: 'selectMultiple' });
    t.ok('ファイルのシートにホストのパスを渡さない', messages.at(-1).type === 'file' && !('backendNodeId' in messages.at(-1)));
    const unsafe = await input.input({ type: 'files', files: [{ name: '../note.txt', data: 'YQ==' }] }).then(() => false, error => error.message === 'invalid-input');
    t.ok('端末から渡されたパスを断る', unsafe);
    await input.input({ type: 'files', files: [{ name: '日本語.txt', data: Buffer.from('選んだ内容').toString('base64') }] });
    const selected = calls.find(call => call.method === 'DOM.setFileInputFiles');
    t.ok('選んだ内容を一時ファイルにして要求元の要素へ渡す', selected.params.backendNodeId === 37 && await readFile(selected.params.files[0], 'utf8') === '選んだ内容');
    await input.dispose();
    t.ok('入力セッションを閉じるとアップロードを消す', await access(selected.params.files[0]).then(() => false, () => true));
  } finally { await input.dispose(); }
}
