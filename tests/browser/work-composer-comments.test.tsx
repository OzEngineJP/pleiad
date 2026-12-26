// @vitest-environment jsdom
// 子の会話のモーダルの入力欄（web/composer/work-composer.mjs）: コメントの束はその子の scope だけを出し、
// 送ると末尾に足して消す。メインの会話の束とは混ざらない。
import { fireEvent, cleanup } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { commentMessage } from '../../web/comment-text.mjs';
import { mountCommentTray } from '../../web/ui/preview/CommentTray';
import { commentAdd, commentUpdate, commentsClear, commentsGet, commentsRemoveSent, commentsSnapshot, commentsWatch } from '../../web/ui/preview/comments';
import { inkClear, inkClearSent, inkEntries, inkGet, inkMetaSet, inkMetaSnapshot, inkSet, inkSnapshot } from '../../web/ui/preview/ink';

type Loose = Record<string, any>;

const st = vi.hoisted(() => ({
  els: null as Loose | null,
  onSubmit: null as (() => Promise<void> | void) | null,
  n: 0,
  form: null as HTMLFormElement | null,
}));

vi.mock('../../web/i18n.mjs', () => ({ t: (k: string) => k, lang: 'ja' }));

vi.mock('../../web/composer/composer.mjs', () => ({
  buildComposer: () => {
    st.form = document.createElement('form');
    return st.form;
  },
  composerEls: () => {
    const mk = (tag = 'div') => document.createElement(tag) as Loose;
    const els: Loose = {};
    const parts = ['contextStrip', 'contextMeterWrap', 'contextMeter', 'contextMeterPop', 'usageChip', 'contextStripStatus',
      'settingsError', 'skillList', 'composerNote', 'composerBusy', 'composerBusyText', 'slashHint', 'attach', 'cwdChip',
      'modelChip', 'abort', 'resume', 'resumeLabel', 'resumeNote', 'send', 'sendMore', 'cwdPop', 'modelPop', 'sendPop',
      'outbox', 'armedChip', 'armedNote', 'draftSaved', 'draftFail', 'connNoteHost', 'connNote', 'workEntry', 'nextSettings', 'sendVeil'];
    for (const part of parts) els[part] = mk();
    els.prompt = mk('textarea');
    els.cbox = mk();
    els.fileIn = mk('input');
    for (const el of Object.values(els)) st.form!.append(el as HTMLElement);
    st.els = els;
    return els;
  },
  createComposer: (opts: Loose) => {
    st.onSubmit = opts.onSubmit;
    return {
      attach: {
        items: [] as Loose[], blockReason: () => null, ordered: () => [], restore: () => {}, placeTail: () => {},
        dropFailed: () => {}, attachHost: () => {}, flash: () => {}, byPath: () => false, editorOptions: {},
      },
      wait: { accepts: () => true, held: false, point: () => {}, blocksSend: () => false },
      editor: {
        snapshotEditing: () => null,
        restoreDraft: (text: string) => { st.els!.prompt.value = text; },
        attachmentKeys: () => new Set<string>(),
        inCode: () => false,
      },
      slash: { close: () => {}, keydown: () => false },
      sendMenu: { open: () => {}, close: () => {} },
      controls: { close: () => {}, paint: () => {}, fit: () => {} },
      useControls: () => {}, useSchedule: () => {}, useSlash: () => {},
      fit: () => {}, destroy: () => {},
    };
  },
}));

vi.mock('../../web/generated/react.mjs', () => ({
  mountContextStripMeter: () => () => {},
  mountContextStripStatus: () => () => {},
  renderOutbox: () => {},
}));

vi.mock('../../web/attach-menu.mjs', () => ({
  setupAttachMenu: () => ({ reset: () => {}, destroy: () => {} }),
}));

vi.mock('../../web/motion.mjs', () => ({
  show: () => {}, hide: () => {},
}));

vi.mock('../../web/ui/shown-state.mjs', () => ({
  setShownOnChange: (el: HTMLElement, on: boolean) => { el.hidden = !on; return Promise.resolve(); },
}));

vi.mock('../../web/composer/sender.mjs', () => ({
  sendAttachments: (ordered: Loose[]) => ordered.map(a => ({ path: a.path, name: a.name, mime: a.mime ?? '' })),
  createSender: (d: Loose) => ({
    capture: (input: Loose) => ({ ...input, messageId: `m${++st.n}` }),
    sendCaptured: async (_key: string, captured: Loose) => { await d.accept?.(captured); return captured; },
    send: async (input: Loose) => { await d.accept?.(input); },
  }),
}));

const { createWorkComposer } = await import('../../web/composer/work-composer.mjs');

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  (globalThis as Loose).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const previewComments = {
  get: (scope: string) => commentsGet(scope),
  snapshot: (scope: string) => ({ comments: commentsSnapshot(scope), ink: inkSnapshot(scope), inkMeta: inkMetaSnapshot(scope) }),
  clearSent: (scope: string, sent: { comments: ReturnType<typeof commentsSnapshot>; ink: ReturnType<typeof inkSnapshot> }) => {
    commentsRemoveSent(scope, sent.comments);
    inkClearSent(scope, sent.ink);
  },
  watch: (listener: () => void) => commentsWatch(listener),
  inkEntries: (scope: string) => inkEntries(scope),
};

const mountTray = (host: HTMLElement, ports: Loose) => mountCommentTray(createRoot, host, ports);

const comment = (patch: Loose) => ({
  id: 'c1', file: '/w/a.png', path: '/w/a.png', name: 'a.png', fileKind: 'image', view: 'image',
  kind: 'point', x: 0.5, y: 0.5, w: 0, h: 0, text: 'ここを直す', ...patch,
});

function mountWorkComposer(overrides: Loose = {}) {
  const slot = document.createElement('div');
  document.body.append(slot);
  const drafts = new Map<string, Loose>();
  const sent: Loose[] = [];
  const fileOpen = vi.fn();
  const accept = overrides.accept ?? vi.fn(async (captured: Loose) => { sent.push(captured); });
  const h: Loose = {
    slot,
    mountContextMeterMenu: () => () => {},
    mountCommentTray: mountTray,
    previewComments,
    slashSkills: async function* () {},
    editQueued: vi.fn(),
    drafts: {
      get: (id: string) => drafts.get(id),
      set: async (id: string, value: Loose) => { drafts.set(id, value); },
    },
    attachHost: { operations: { editDraft: vi.fn(), listFiles: vi.fn() }, whenOnline: vi.fn(), openImage: vi.fn() },
    filePreview: { open: fileOpen },
    adopt: vi.fn(),
    notify: vi.fn(),
    agentLang: () => 'ja',
    format: { attachedKey: (p: string) => p, attachmentLine: (_l: string, p: string) => p },
    send: {
      accept,
      limitOp: vi.fn(),
      randomId: () => `r${++st.n}`,
      receipts: new Map(),
      saveReceipts: vi.fn(),
      refreshOutbox: vi.fn(async () => {}),
      sending: new Set(),
      local: new Map(),
      shown: () => false,
      paintRow: vi.fn(),
      settle: vi.fn(),
      cancelReceipt: vi.fn(),
    },
    submitting: new Set(),
    settled: async () => {},
    sendOptions: () => ({ cwd: '/w' }),
    captureSettings: () => ({ backend: 'claude' }),
    controls: { get: () => ({}), on: {} },
    mountAgentCard: vi.fn(),
    mountWorkspacePlace: vi.fn(),
    outbox: { schedules: () => [], cancelSchedule: vi.fn(), sendScheduledNow: vi.fn() },
    environment: async () => ({}),
    cwdOf: () => '/w',
    backendOf: () => 'claude',
    hostName: () => 'host',
    compactNote: () => '',
    onStop: vi.fn(),
    onStripLevel: vi.fn(),
    onResume: vi.fn(),
    compact: vi.fn(),
    compactionSettings: vi.fn(),
    onSync: vi.fn(),
    ...overrides.h,
  };
  const composer = createWorkComposer(h);
  return {
    composer,
    h,
    slot,
    sent,
    fileOpen,
    els: st.els!,
    show: (id: string) => composer.show({ source: 'task', childId: id }),
    submit: async () => { await st.onSubmit?.(); },
  };
}

test('child: expired login blocks send, the menu and submit until signed back in', async () => {
  const connStatus = { sendBlocked: true };
  const mountSendNotice = vi.fn();
  const m = mountWorkComposer({ h: { connStatus, mountSendNotice } });
  expect(mountSendNotice).toHaveBeenCalledWith(m.els.connNoteHost);
  m.show('child-expired');
  m.els.prompt.value = 'draft';
  m.composer.sync();
  expect(m.els.send.disabled).toBe(true);
  expect(m.els.sendMore.disabled).toBe(true);
  await m.submit();
  expect(m.sent).toHaveLength(0);
  expect(m.els.prompt.value).toBe('draft');
  connStatus.sendBlocked = false;
  m.composer.sync();
  expect(m.els.send.disabled).toBe(false);
});

test('child: the tray shows only this child scope, not the main conversation, and opens the item', async () => {
  const scopes = ['main-scope', 'child-1'];
  for (const s of scopes) commentsClear(s);
  try {
    const m = mountWorkComposer();
    m.show('child-1');
    commentAdd('main-scope', comment({ id: 'c-main', file: '/w/main.png', path: '/w/main.png', name: 'main.png', text: 'メインの指摘' }));
    commentAdd('child-1', comment({ id: 'c-child', file: '/w/child.png', path: '/w/child.png', name: 'child.png', text: '子の指摘' }));
    const tray = document.getElementById('wkCommentTray')!;
    expect(tray.className).toContain('pv-c-tray');
    expect(m.els.prompt.previousElementSibling).toBe(tray);
    await vi.waitFor(() => expect(tray.textContent).toContain('子の指摘'));
    expect(tray.textContent).not.toContain('メインの指摘');
    // コメントだけでも送れる（▾ が押せる）
    expect(m.els.sendMore.disabled).toBe(false);

    fireEvent.click(tray.querySelector('.pv-c-row')!);
    expect(m.fileOpen).toHaveBeenCalledWith({ path: '/w/child.png', line: null }, null);
    m.composer.destroy();
  } finally {
    for (const s of scopes) commentsClear(s);
  }
});

test('child: a comment without a path reopens the original element in the conversation', async () => {
  const scope = 'child-1';
  commentsClear(scope);
  const seen: string[] = [];
  const onReopen = (e: Event) => seen.push((e as CustomEvent).detail.id);
  document.addEventListener('pleiad-chat-reopen', onReopen);
  try {
    const m = mountWorkComposer();
    m.show(scope);
    commentAdd(scope, comment({ id: 'c-ref', file: 'chat:at-1:image:1', path: '', name: '14:05 の回答の画像 1', ref: { time: '14:05', what: 'image', n: 1 }, text: '図を直す' }));
    const tray = document.getElementById('wkCommentTray')!;
    await vi.waitFor(() => expect(tray.querySelector('.pv-c-row')).toBeTruthy());
    fireEvent.click(tray.querySelector('.pv-c-row')!);
    expect(seen).toEqual(['chat:at-1:image:1']);
    m.composer.destroy();
  } finally {
    document.removeEventListener('pleiad-chat-reopen', onReopen);
    commentsClear(scope);
  }
});

test('child: sending appends the child comments to the end of the text and clears them, keeping the main ones', async () => {
  const scopes = ['main-scope', 'child-1'];
  for (const s of scopes) commentsClear(s);
  try {
    const m = mountWorkComposer();
    m.show('child-1');
    const c = comment({ id: 'c-send', text: 'ここを直す' });
    commentAdd('main-scope', comment({ id: 'c-main', text: 'メインの指摘' }));
    commentAdd('child-1', c);
    m.els.prompt.value = '見てください';
    await m.submit();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0].text).toBe(commentMessage('見てください', [c], 'ja'));
    expect(commentsGet('child-1')).toHaveLength(0);
    expect(commentsGet('main-scope').map((x: Loose) => x.id)).toEqual(['c-main']);
    expect(m.els.prompt.value).toBe('');
    m.composer.destroy();
  } finally {
    for (const s of scopes) commentsClear(s);
  }
});

test('child: keep a comment edited during delivery, clearing only the unchanged comment', async () => {
  const scope = 'child-1';
  const m = mountWorkComposer({ accept: async () => { commentUpdate(scope, 'edited', { text: '送信中の修正' }); } });
  try {
    m.show(scope);
    commentAdd(scope, comment({ id: 'edited' }));
    commentAdd(scope, comment({ id: 'unchanged' }));
    await m.submit();
    expect(commentsGet(scope).map(c => c.text)).toEqual(['送信中の修正']);
  } finally {
    m.composer.destroy();
    commentsClear(scope);
  }
});

test('child: clear a sent comment when only its thumbnail arrives during delivery', async () => {
  const scope = 'child-1';
  const m = mountWorkComposer({ accept: async () => { commentUpdate(scope, 'point', { thumb: 'data:image/png;base64,AA==' }); } });
  try {
    m.show(scope);
    commentAdd(scope, comment({ id: 'point' }));
    await m.submit();
    expect(commentsGet(scope)).toHaveLength(0);
  } finally {
    m.composer.destroy();
    commentsClear(scope);
  }
});

test('a delayed edit in the preview window survives the send notification from the composer', async () => {
  // 2 つの窓の通知を手で届け、本文の編集だけが本体に届く前に送信を完了させる。
  const windows: Port[] = [];
  class Port extends EventTarget {
    messages: unknown[] = [];
    constructor() { super(); windows.push(this); }
    postMessage(data: unknown) { this.messages.push(data); }
    deliverTo(peer: Port) {
      for (const data of this.messages.splice(0)) peer.dispatchEvent(new MessageEvent('message', { data }));
    }
  }
  vi.stubGlobal('BroadcastChannel', Port);
  try {
    vi.resetModules();
    const main = await import('../../web/ui/preview/comments');
    vi.resetModules();
    const panel = await import('../../web/ui/preview/comments');
    const [fromMain, fromPanel] = windows;
    const scope = 'child-1';
    fromMain.deliverTo(fromPanel);
    fromPanel.deliverTo(fromMain);
    panel.commentAdd(scope, comment({ id: 'point' }));
    fromPanel.deliverTo(fromMain);
    const sent = main.commentsSnapshot(scope);
    panel.commentUpdate(scope, 'point', { thumb: 'data:image/png;base64,AA==' });
    fromPanel.deliverTo(fromMain);
    panel.commentUpdate(scope, 'point', { text: '右側を直す' });
    main.commentsRemoveSent(scope, sent);
    fromMain.deliverTo(fromPanel);
    expect(panel.commentsGet(scope).map(c => c.text)).toEqual(['右側を直す']);
    fromPanel.deliverTo(fromMain);
    expect(main.commentsGet(scope)).toEqual(panel.commentsGet(scope));
    main.commentsRemoveSent(scope, main.commentsSnapshot(scope));
    fromMain.deliverTo(fromPanel);
    expect(panel.commentsGet(scope)).toHaveLength(0);
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

test('child: comments alone can be sent, and stay when sending fails', async () => {
  const scope = 'child-1';
  commentsClear(scope);
  try {
    const m = mountWorkComposer();
    m.show(scope);
    commentAdd(scope, comment({ id: 'c-only', text: 'ここだけ直す' }));
    await m.submit();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0].text).toMatch(/\[コメント \d+ 件\]/);
    expect(m.sent[0].text).toContain('ここだけ直す');
    expect(commentsGet(scope)).toHaveLength(0);

    const failing = mountWorkComposer({ accept: async () => { throw new Error('offline'); } });
    failing.show(scope);
    commentAdd(scope, comment({ id: 'c-fail', text: '残す指摘' }));
    failing.els.prompt.value = '送れない';
    await failing.submit();
    expect(commentsGet(scope).map((x: Loose) => x.id)).toEqual(['c-fail']);
    failing.composer.destroy();
    m.composer.destroy();
  } finally {
    commentsClear(scope);
  }
});

test('child: switching to another child shows that child scope, not the previous one', async () => {
  const scopes = ['child-1', 'child-2'];
  for (const s of scopes) commentsClear(s);
  try {
    const m = mountWorkComposer();
    m.show('child-1');
    commentAdd('child-1', comment({ id: 'c1', file: '/w/c1.png', path: '/w/c1.png', name: 'c1.png', text: '子一の指摘' }));
    commentAdd('child-2', comment({ id: 'c2', file: '/w/c2.png', path: '/w/c2.png', name: 'c2.png', text: '子二の指摘' }));
    const tray = document.getElementById('wkCommentTray')!;
    await vi.waitFor(() => expect(tray.textContent).toContain('子一の指摘'));
    m.show('child-2');
    await vi.waitFor(() => expect(tray.textContent).toContain('子二の指摘'));
    expect(tray.textContent).not.toContain('子一の指摘');
    m.composer.destroy();
  } finally {
    for (const s of scopes) commentsClear(s);
  }
});

test('child: ink lines and rectangles enter the tray, can be removed, and are sent and cleared', async () => {
  const scope = 'child-1';
  commentsClear(scope);
  inkClear(scope);
  try {
    const m = mountWorkComposer();
    m.show(scope);
    const file = '/w/a.png';
    inkMetaSet(scope, file, 'render', { path: file, name: 'a.png', fileKind: 'image', dw: 1000, dh: 500 });
    const line = { t: 'line', c: 'red', pts: [[100, 100], [500, 100]] };
    const rect = { t: 'rect', c: 'blue', x: 100, y: 300, w: 200, h: 100 };
    inkSet(scope, file, 'render', [line, rect]);
    const tray = document.getElementById('wkCommentTray')!;
    await vi.waitFor(() => expect(tray.querySelectorAll('.pv-c-row.ink')).toHaveLength(2));
    expect(tray.textContent).toContain('a.png');
    const rows = tray.querySelectorAll('.pv-c-row.ink');
    // 一覧と同じく、種類（線・四角）が出る。場所の言葉と割合は人に見せない（AI へ送る文には残る）
    expect(rows[0].textContent).toContain('preview.edit.line');
    expect(rows[1].textContent).toContain('preview.tool.rect');
    expect(tray.textContent).not.toContain('左上');
    expect(tray.textContent).not.toContain('左下');
    expect(tray.querySelector('.pv-wh')).toBeNull();
    // 行を押すと、そのファイルをプレビューで開く
    fireEvent.click(rows[0].querySelector('.pv-c-open')!);
    expect(m.fileOpen).toHaveBeenCalledWith({ path: file, line: null }, null);
    // 行のごみ箱で、その書き込みだけを束から外せる
    fireEvent.click(rows[0].querySelector('.pv-c-del')!);
    await vi.waitFor(() => expect(tray.querySelectorAll('.pv-c-row.ink')).toHaveLength(1));
    expect(inkGet(scope, file, 'render')).toHaveLength(1);
    // 残った四角だけでも送れる（書き込みの行が文に入り、送れたら消える）
    await m.submit();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0].text).toContain('[書き込み 1 件]');
    expect(m.sent[0].text).toContain('- 書き込み 1（/w/a.png・四角・左下（x 10%・y 60%・幅 20%・高さ 20%））');
    expect(inkEntries(scope)).toHaveLength(0);
    m.composer.destroy();
  } finally {
    commentsClear(scope);
    inkClear(scope);
  }
});

test('child: the file × in the tray removes both comments and ink of that file', async () => {
  const scope = 'child-1';
  commentsClear(scope);
  inkClear(scope);
  try {
    const m = mountWorkComposer();
    m.show(scope);
    const file = '/w/a.png';
    commentAdd(scope, comment({ id: 'c-x', file, path: file, name: 'a.png', text: '直す' }));
    inkMetaSet(scope, file, 'render', { path: file, name: 'a.png', fileKind: 'image', dw: 1000, dh: 500 });
    inkSet(scope, file, 'render', [{ t: 'rect', c: 'red', x: 10, y: 20, w: 100, h: 80 }]);
    const tray = document.getElementById('wkCommentTray')!;
    await vi.waitFor(() => expect(tray.querySelector('.pv-c-row.ink')).toBeTruthy());
    expect(tray.querySelector('.pv-x')).toBeTruthy();
    fireEvent.click(tray.querySelector('.pv-x')!);
    await vi.waitFor(() => expect(tray.querySelector('.pv-c-row')).toBeNull());
    expect(commentsGet(scope)).toHaveLength(0);
    expect(inkEntries(scope)).toHaveLength(0);
    m.composer.destroy();
  } finally {
    commentsClear(scope);
    inkClear(scope);
  }
});
