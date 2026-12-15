// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { t } from '../../web/i18n.mjs';
import { botConsent } from './remote-bot-enablement';
import { createBotEnablement } from '../../web/bot-enablement.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createComposerNotices, createThreadComposer } from '../../web/ui/channels/ChannelComposer';

// jsdom でも投稿エラーに理由が差し込まれるところまで確かめる。
vi.mock('../../web/i18n.mjs', async importOriginal => {
  const original = await importOriginal<Record<string, unknown>>();
  const { default: i18next } = await import('i18next');
  const { default: channels } = await import('../../web/locales/ja/channels.json');
  const translations = i18next.createInstance();
  await translations.init({ lng: 'ja', resources: { ja: { channels } } });
  return { ...original, t: translations.t.bind(translations) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

type Loose = Record<string, any>;

const owl = { id: 'b-owl', name: 'Owl', backend: 'claude' };
const fox = { id: 'b-fox', name: 'Fox', backend: 'codex' };
const plain = { id: 'b-plain', name: 'Plain', plain: true, backend: 'claude' };

beforeAll(() => {
  // jsdom には <dialog> の showModal が無い（ConfirmDialog の試験と同じ代用）
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mountThreadComposer(overrides: Loose = {}) {
  let slashConfig: Loose | null = null;
  let shellConfig: Loose | null = null;
  let onSubmit: (() => Promise<void> | void) | null = null;
  let shellActive = false;
  const fit = vi.fn();
  const shellExit = vi.fn(() => { shellActive = false; });
  const shellEnter = vi.fn(() => { shellActive = true; });
  const drafts = new Map<string, Loose>();
  const sentPosts: Loose[] = [];
  const compacted: string[] = [];
  const shellRuns: Loose[] = [];
  const loadSkills = vi.fn(async (cwd: string) => [{ name: `default:${cwd}` }]);

  const form = document.createElement('form');
  const cbox = document.createElement('div');
  const prompt = document.createElement('textarea') as HTMLTextAreaElement & Loose;
  prompt.editor = { snapshotEditing: () => null, restoreDraft: (text: string) => { prompt.value = text; } };
  const settingsError = document.createElement('span');
  const send = document.createElement('button');
  const attach = document.createElement('button');
  const fileIn = document.createElement('input');
  fileIn.type = 'file';
  const abort = document.createElement('button');
  const outbox = document.createElement('div');
  cbox.append(prompt, settingsError, send, attach, fileIn, abort, outbox);
  form.append(cbox);
  document.body.append(form);

  const kit = {
    buildComposer: () => form,
    composerEls: () => ({ prompt, cbox, settingsError, send, attach, fileIn, abort, outbox }),
    createComposer: (opts: Loose) => {
      onSubmit = opts.onSubmit;
      return {
        editor: { inCode: () => false },
        attach: {
          items: [] as Loose[],
          compose: (text: string) => ({ text, attachments: [] }),
          blockReason: () => null,
          clear: vi.fn(),
          flash: vi.fn(),
          rememberAt: vi.fn(),
          attachFiles: vi.fn(),
          bindDropZone: vi.fn(),
          ordered: () => [],
          restore: vi.fn(),
          placeTail: vi.fn(),
        },
        useSchedule: vi.fn(),
        useEdit: () => ({ active: false, snapshot: () => null, reset: vi.fn(), send: vi.fn() }),
        useSlash: (cfg: Loose) => { slashConfig = cfg; },
        useShell: (cfg: Loose) => { shellConfig = cfg; },
        shell: {
          get active() { return shellActive; },
          blocked: false,
          exit: shellExit,
          enter: shellEnter,
        },
        slash: { close: vi.fn(), keydown: () => false },
        fit,
        destroy: vi.fn(),
      };
    },
    draftStore: () => drafts,
    persistDrafts: vi.fn(),
  };

  const sessions: Record<string, { sessionId: string | null; cwd: string; backend?: string }> = {
    'b-owl': { sessionId: 's-owl', cwd: '/work/owl', backend: 'claude' },
    'b-fox': { sessionId: 's-fox', cwd: '/work/fox', backend: 'codex' },
  };
  const skillsLoad = vi.fn(async (key: string) => [{ name: `loaded:${key}` }]);
  const skills = {
    key: vi.fn((text: string) => (text.includes('@Fox')
      ? JSON.stringify({ from: 'mention', groups: [{ cwd: '/work/fox', backend: 'codex', botIds: ['b-fox'] }] })
      : text.includes('EMPTY')
        ? JSON.stringify({ from: 'members', groups: [] })
        : JSON.stringify({ from: 'members', groups: [{ cwd: '/work/owl', backend: 'claude', botIds: ['b-owl'] }] }))),
    load: skillsLoad,
    headLabel: vi.fn(() => null),
    badge: vi.fn(() => null),
  };

  const host: Loose = {
    invoke: overrides.invoke ?? vi.fn(async () => ({})),
    loadSkills,
    runShell: vi.fn(async (args: Loose) => { shellRuns.push(args); }),
    createComposerNotices: (t: any, actions: any) => createComposerNotices(createRoot, t, actions),
  };

  const composer = createThreadComposer(createRoot, {
    host,
    kit,
    candidates: () => [owl, fox],
    blockBots: () => [owl, fox, plain],
    receiver: () => owl,
    session: () => sessions['b-owl'],
    sessionOf: (bot: Loose) => sessions[bot.id] ?? null,
    skills,
    onSend: async (post: Loose) => { sentPosts.push(post); },
    compact: async (sessionId: string) => { compacted.push(sessionId); },
    ...overrides,
  });

  return {
    composer,
    host,
    prompt,
    settingsError,
    abort,
    fit,
    sentPosts,
    compacted,
    shellRuns,
    loadSkills,
    skills,
    skillsLoad,
    getSlashConfig: () => slashConfig!,
    getShellConfig: () => shellConfig!,
    setShellActive: (on: boolean) => { shellActive = on; },
    submit: async () => { await onSubmit?.(); },
  };
}

test('slash candidates and canCompact follow the @-mentioned bot and fall back to default scan when plan is empty', async () => {
  const m = mountThreadComposer();
  const slash = m.getSlashConfig();

  m.prompt.value = '/';
  expect(slash.cwd()).toContain('/work/owl');
  expect(slash.canCompact()).toBe(true);

  m.prompt.value = '@Fox /';
  expect(slash.cwd()).toContain('/work/fox');
  await slash.load(slash.cwd());
  expect(m.skillsLoad).toHaveBeenCalledTimes(1);

  m.prompt.value = 'EMPTY /';
  const emptyKey = slash.cwd();
  const fallback = await slash.load(emptyKey);
  expect(m.loadSkills).toHaveBeenCalledWith('');
  expect(fallback).toEqual([{ name: 'default:' }]);

  // @Mentioning a bot without a session disables canCompact
  const mNoFoxSession = mountThreadComposer({
    sessionOf: (bot: Loose) => (bot.id === 'b-fox' ? { sessionId: null, cwd: '/work/fox' } : { sessionId: 's-owl', cwd: '/work/owl' }),
  });
  mNoFoxSession.prompt.value = '@Fox /';
  expect(mNoFoxSession.getSlashConfig().canCompact()).toBe(false);
  mNoFoxSession.composer.destroy();
  m.composer.destroy();
});

test('@Bot /compact compacts the mentioned bot session, keeps non-bot/extra text as posts, and preserves edited input', async () => {
  let resolveCompact: (() => void) | null = null;
  const compactCalls: string[] = [];
  const m = mountThreadComposer({
    compact: (sid: string) => new Promise<void>((resolve) => {
      compactCalls.push(sid);
      resolveCompact = resolve;
    }),
  });

  // @Fox /compact -> compacts Fox's session, clears if input unchanged
  m.prompt.value = '@Fox /compact';
  const p1 = m.submit();
  expect(compactCalls).toEqual(['s-fox']);
  expect(m.sentPosts).toHaveLength(0);
  resolveCompact!();
  await p1;
  expect(m.prompt.value).toBe('');
  expect(m.fit).toHaveBeenCalled();

  // If the user edits while compact is in flight, input is not cleared
  m.prompt.value = '@Fox /compact';
  const p2 = m.submit();
  m.prompt.value = 'typed something else';
  resolveCompact!();
  await p2;
  expect(m.prompt.value).toBe('typed something else');

  // Plain /compact -> compacts receiver (Owl)
  m.prompt.value = '/compact';
  const p3 = m.submit();
  expect(compactCalls).toEqual(['s-fox', 's-fox', 's-owl']);
  resolveCompact!();
  await p3;

  // Non-bot @ or extra text is posted normally, not compacted
  m.prompt.value = '@Unknown /compact';
  await m.submit();
  m.prompt.value = '@Fox /compact extra';
  await m.submit();
  expect(compactCalls).toHaveLength(3);
  expect(m.sentPosts.map((p) => p.text)).toEqual(['@Unknown /compact', '@Fox /compact extra']);

  m.composer.destroy();
});

test('posting wakes the channel cloud and waits for its connection before reading bot settings', async () => {
  const events: string[] = [];
  const connection = {
    cloud: true, state: 'cloud-stopped',
    async wake() {
      events.push('wake');
      connection.state = 'connecting';
      return true;
    },
    onState(ready: () => void) {
      queueMicrotask(() => { connection.state = 'ready'; ready(); });
    },
  };
  const m = mountThreadComposer({ onSend: async () => { events.push('post'); } });
  Object.assign(m.host, {
    viewHostId: () => 'studio',
    hostConnections: { hostConnection: (id: string) => id === 'studio' ? connection : null },
    botEnablementOn: (id: string) => createBotEnablement(async (op: string) => {
      events.push([id, op, connection.state].join('/'));
      if (connection.state !== 'ready') throw new Error('offline');
      return { value: true };
    }),
  });
  m.prompt.value = '@Fox hello';
  await m.submit();
  expect(events).toEqual(['wake', 'studio/bots.enabled/ready', 'post']);
  expect(m.prompt.value).toBe('');
  m.composer.destroy();
});

test('switching hosts during wake leaves the original draft unsent', async () => {
  const m = mountThreadComposer();
  let view = 'studio';
  const connection = {
    cloud: true, state: 'cloud-stopped',
    async wake() {
      view = 'other';
      connection.state = 'ready';
      return true;
    },
  };
  Object.assign(m.host, {
    viewHostId: () => view,
    hostConnections: { hostConnection: () => connection },
    botEnablementOn: () => createBotEnablement(async () => ({ value: true })),
  });
  m.prompt.value = '@Fox hello';
  await m.submit();
  expect(view).toBe('other');
  expect(m.sentPosts).toEqual([]);
  expect(m.prompt.value).toBe('@Fox hello');
  m.composer.destroy();
});

test.each(['@everyone', '@here'])('%s wakes before preview and posts only after confirmation through the router', async mention => {
  const events: string[] = [];
  const connection = {
    cloud: true, state: 'cloud-stopped',
    async wake() {
      events.push('wake');
      connection.state = 'ready';
      return true;
    },
    async command(_command: string, { op, args }: Loose) {
      events.push(op);
      if (op === 'channels.wakePreview') return { required: true, botIds: [fox.id] };
      if (op === 'channels.post') return args;
      return { value: true };
    },
  };
  const hostConnections = { hostConnection: () => connection };
  const hostId = 'b'.repeat(26);
  const router = createHostRouter({ localHostId: () => 'a'.repeat(26), hostConnections });
  const invoke = (op: string, args: Loose) => router.requestHost('invoke', { hostId, op, args });
  const post = vi.fn((body: Loose) => invoke('channels.post', body));
  const m = mountThreadComposer({ wakePreview: (text: string) => invoke('channels.wakePreview', { text }), onSend: post });
  Object.assign(m.host, { hostConnections, viewHostId: () => hostId, botEnablementOn: () => createBotEnablement(invoke) });
  m.prompt.value = mention;
  await m.submit();
  expect(events).toEqual(['wake', 'channels.wakePreview']);
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: t('channels:feed.wakeConfirm.wake') }));
  await vi.waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ text: mention, confirmedWake: [fox.id] })));
  expect(events).toEqual(['wake', 'channels.wakePreview', 'bots.enabled', 'channels.post']);
  m.composer.destroy();
});

test('failed bot settings lookup shows the reason and keeps the mention and message', async () => {
  const m = mountThreadComposer();
  const read = vi.fn(async () => { throw new Error('offline'); });
  Object.assign(m.host, { viewHostId: () => 'studio', botEnablementOn: () => createBotEnablement(read) });
  m.prompt.value = '@Fox hello';
  await m.submit();
  expect(read).toHaveBeenCalledTimes(2);
  expect(m.sentPosts).toEqual([]);
  expect(m.prompt.value).toBe('@Fox hello');
  expect(m.settingsError.textContent).toContain('offline');
  m.composer.destroy();
});

test('posting to a remote channel enables bots only on its host', async () => {
  const m = mountThreadComposer();
  const consent = botConsent();
  Object.assign(m.host, consent, { viewHostId: () => 'studio' });
  m.prompt.value = 'hello';
  await m.submit();
  expect(m.sentPosts.map(p => p.text)).toEqual(['hello']);
  expect([...consent.enabled]).toEqual(['studio']);
  m.composer.destroy();
});

test('! shell mode stays on the receiving bot even when the command mentions another bot', async () => {
  const m = mountThreadComposer();
  const shell = m.getShellConfig();

  m.prompt.value = 'echo @Fox hello';
  expect(shell.availability()).toEqual({ ok: true });
  expect(shell.where()).toEqual({ cwd: '/work/owl' });

  m.setShellActive(true);
  await m.submit();
  expect(m.shellRuns).toHaveLength(1);
  expect(m.shellRuns[0]).toMatchObject({ sessionId: 's-owl', cwd: '/work/owl', command: 'echo @Fox hello' });
  expect(m.sentPosts).toHaveLength(0);

  m.composer.destroy();
});

// ---------------------------------------------------------------- 「中断」は確かめてから止める

const abortDialog = () => screen.queryByRole('dialog', { name: t('interrupt.confirm.title') });
const abortYes = () => screen.getByRole('button', { name: t('interrupt.confirm.yes') });

test('thread: pressing 中断 shows the dialog and does not stop yet', () => {
  const onStop = vi.fn();
  const m = mountThreadComposer({ onStop });
  m.composer.setStop({ show: true, disabled: false });
  expect(m.abort.hidden).toBe(false);
  fireEvent.click(m.abort);
  expect(abortDialog()).toBeTruthy();
  expect(onStop).not.toHaveBeenCalled();
  m.composer.destroy();
});

test('thread: 続ける (✖) does not stop', () => {
  const onStop = vi.fn();
  const m = mountThreadComposer({ onStop });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  fireEvent.click(screen.getByRole('button', { name: t('dialog.close') }));
  expect(abortDialog()).toBeNull();
  expect(onStop).not.toHaveBeenCalled();
  m.composer.destroy();
});

test('thread: 中断する stops once', () => {
  const onStop = vi.fn();
  const m = mountThreadComposer({ onStop });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  fireEvent.click(abortYes());
  expect(abortDialog()).toBeNull();
  expect(onStop).toHaveBeenCalledTimes(1);
  m.composer.destroy();
});

test('thread: the dialog closes without stopping when the response ends while it is open', () => {
  const onStop = vi.fn();
  const m = mountThreadComposer({ onStop });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  expect(abortDialog()).toBeTruthy();
  m.composer.setStop({ show: false, disabled: false });
  expect(m.abort.hidden).toBe(true);
  expect(abortDialog()).toBeNull();
  expect(onStop).not.toHaveBeenCalled();
  m.composer.destroy();
});

test('thread: the body counts the live delegated children, and says nothing when there are none', () => {
  let children = 2;
  const m = mountThreadComposer({ onStop: vi.fn(), liveChildren: () => children });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  expect(abortDialog()?.textContent).toContain(t('interrupt.confirm.children', { count: 2 }));
  fireEvent.click(screen.getByRole('button', { name: t('dialog.close') }));
  children = 0;
  fireEvent.click(m.abort);
  expect(abortDialog()?.textContent).toContain(t('interrupt.confirm.body'));
  expect(abortDialog()?.textContent).not.toMatch(/\d/);
  m.composer.destroy();
});

// 確かめている間に、止める相手の応答が替わる／子の数が変わる

test('thread: 中断する stops with the mark taken when the dialog opened, not the one at the click', () => {
  const onStop = vi.fn();
  let marks: Record<string, number> = { 'b-owl': 111 };
  const m = mountThreadComposer({ onStop, stopMark: () => marks });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  marks = { 'b-owl': 222 };
  fireEvent.click(abortYes());
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(onStop).toHaveBeenCalledWith({ 'b-owl': 111 });
  m.composer.destroy();
});

test('thread: the dialog closes without stopping when the answer being stopped is replaced by a new one', () => {
  const onStop = vi.fn();
  let marks: Record<string, number> = { 'b-owl': 111 };
  const m = mountThreadComposer({ onStop, stopMark: () => marks });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  // the same response is still running: the dialog stays
  m.composer.setStop({ show: true, disabled: false });
  expect(abortDialog()).toBeTruthy();
  // the owl's next response started (another start time): the dialog closes and nothing is stopped
  marks = { 'b-owl': 222 };
  m.composer.setStop({ show: true, disabled: false });
  expect(abortDialog()).toBeNull();
  expect(onStop).not.toHaveBeenCalled();
  m.composer.destroy();
});

test('thread: another bot starting does not close the dialog while the asked response still runs', () => {
  const onStop = vi.fn();
  let marks: Record<string, number> = { 'b-owl': 111 };
  const m = mountThreadComposer({ onStop, stopMark: () => marks });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  marks = { 'b-owl': 111, 'b-fox': 333 };
  m.composer.setStop({ show: true, disabled: false });
  expect(abortDialog()).toBeTruthy();
  fireEvent.click(abortYes());
  expect(onStop).toHaveBeenCalledWith({ 'b-owl': 111 });
  m.composer.destroy();
});

test('thread: with nothing running at open (only a delegated child), a response starting while it is open closes it', () => {
  const onStop = vi.fn();
  let marks: Record<string, number> = {};
  const m = mountThreadComposer({ onStop, stopMark: () => marks, liveChildren: () => 1 });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  m.composer.setStop({ show: true, disabled: false });
  expect(abortDialog()).toBeTruthy();
  marks = { 'b-owl': 444 };
  m.composer.setStop({ show: true, disabled: false });
  expect(abortDialog()).toBeNull();
  expect(onStop).not.toHaveBeenCalled();
  m.composer.destroy();
});

test('thread: the child count in the open dialog follows the background state (0 → N → 0), in the same dialog', () => {
  let children = 0;
  const listeners = new Set<() => void>();
  const watchChildren = vi.fn((changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; });
  const notify = () => { for (const fn of [...listeners]) fn(); };
  const m = mountThreadComposer({ onStop: vi.fn(), liveChildren: () => children, watchChildren });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  const dialog = abortDialog();
  expect(dialog?.textContent).not.toMatch(/\d/);
  expect(watchChildren).toHaveBeenCalledTimes(1);

  children = 3;
  notify();
  expect(abortDialog()).toBe(dialog);
  expect(abortDialog()?.textContent).toContain(t('interrupt.confirm.children', { count: 3 }));

  children = 0;
  notify();
  expect(abortDialog()).toBe(dialog);
  expect(abortDialog()?.textContent).toContain(t('interrupt.confirm.body'));
  expect(abortDialog()?.textContent).not.toMatch(/\d/);
  m.composer.destroy();
});

test('thread: the child watch is released when the dialog closes, and a late signal does nothing', () => {
  let children = 1;
  const listeners = new Set<() => void>();
  const watchChildren = vi.fn((changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; });
  const m = mountThreadComposer({ onStop: vi.fn(), liveChildren: () => children, watchChildren });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  const late = [...listeners][0];
  expect(listeners.size).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: t('dialog.close') }));
  expect(listeners.size).toBe(0);
  children = 4;
  late();
  expect(abortDialog()).toBeNull();
  m.composer.destroy();
});

// ほかのホストのスレッドは画面の状態が古くなる。確かめを開いた時にそのホストの今の印を読み直し、読めなければ印なしで止める（何も止めずに閉じない）

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('thread (remote): 中断する stops with the mark re-read from the host when the dialog opened, not the stale one on screen', async () => {
  const onStop = vi.fn();
  let marks: Record<string, number> = { 'b-owl': 111 };   // 開いたときの古い印（画面の状態）
  const readStopMark = vi.fn(async () => { marks = { 'b-owl': 222 }; return { ...marks }; });   // ホストでは次の応答に替わっている
  const m = mountThreadComposer({ onStop, stopMark: () => marks, readStopMark });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  expect(readStopMark).toHaveBeenCalledTimes(1);
  await flush();
  expect(abortDialog()).toBeTruthy();
  fireEvent.click(abortYes());
  await flush();
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(onStop).toHaveBeenCalledWith({ 'b-owl': 222 });
  m.composer.destroy();
});

test('thread (remote): pressing 中断する while the mark is still being read waits for it, then stops with the fresh mark', async () => {
  const onStop = vi.fn();
  let marks: Record<string, number> = { 'b-owl': 111 };
  let settle!: (mark: Record<string, number>) => void;
  const readStopMark = vi.fn(() => new Promise<Record<string, number>>((resolve) => { settle = (mark) => { marks = mark; resolve(mark); }; }));
  const m = mountThreadComposer({ onStop, stopMark: () => marks, readStopMark });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  fireEvent.click(abortYes());
  await flush();
  expect(onStop).not.toHaveBeenCalled();   // 読み直しの結果を待つ（古い印で止めない）
  settle({ 'b-owl': 333 });
  await flush();
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(onStop).toHaveBeenCalledWith({ 'b-owl': 333 });
  m.composer.destroy();
});

test('thread (remote): when the mark cannot be read, the dialog stays and 中断する stops without a mark (the old behavior), not silently nothing', async () => {
  const onStop = vi.fn();
  const marks: Record<string, number> = { 'b-owl': 111 };
  const readStopMark = vi.fn(async () => { throw new Error('host unreachable'); });
  const m = mountThreadComposer({ onStop, stopMark: () => marks, readStopMark });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  await flush();
  m.composer.setStop({ show: true, disabled: false });
  expect(abortDialog()).toBeTruthy();   // 印が無いので「替わった」と見なして閉じない
  fireEvent.click(abortYes());
  await flush();
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(onStop).toHaveBeenCalledWith(undefined);
  m.composer.destroy();
});

test('thread (remote): a late read from a closed dialog does not change the mark of the next one', async () => {
  const onStop = vi.fn();
  let marks: Record<string, number> = { 'b-owl': 111 };
  const settles: Array<(mark: Record<string, number>) => void> = [];
  const readStopMark = vi.fn(() => new Promise<Record<string, number>>((resolve) => { settles.push((mark) => { marks = mark; resolve(mark); }); }));
  const m = mountThreadComposer({ onStop, stopMark: () => marks, readStopMark });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  fireEvent.click(screen.getByRole('button', { name: t('dialog.close') }));   // 続ける
  fireEvent.click(m.abort);
  settles[1]({ 'b-owl': 222 });
  await flush();
  settles[0]({ 'b-owl': 999 });   // 前の確かめの読み直しが遅れて届く
  await flush();
  fireEvent.click(abortYes());
  await flush();
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(onStop).toHaveBeenCalledWith({ 'b-owl': 222 });
  m.composer.destroy();
});

// ---------------------------------------------------------------- 下書きのサーバーの写し（消した下書きが戻らない）

// drafts.save / drafts.load の代わり。hold を立てると save は gates を開けるまで終わらない（遅いサーバー）
function fakeDraftServer(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  const gates: Array<() => void> = [];
  let hold = false;
  const invoke = vi.fn(async (op: string, args: Loose) => {
    if (op === 'drafts.save') {
      if (hold) await new Promise<void>((resolve) => { gates.push(resolve); });
      if (String(args.text ?? '').trim()) store.set(args.key, args.text); else store.delete(args.key);
      return { saved: true };
    }
    if (op === 'drafts.load') return store.has(args.key) ? { text: store.get(args.key) } : null;
    return {};
  });
  return { store, invoke, hold: (on: boolean) => { hold = on; }, release: () => { for (const open of gates.splice(0)) open(); } };
}

const saves = (invoke: ReturnType<typeof vi.fn>) => invoke.mock.calls.filter(([op]) => op === 'drafts.save').map(([, args]) => args);

test('draft: typed text is written to the server after a pause, not on every key', async () => {
  vi.useFakeTimers();
  try {
    const server = fakeDraftServer();
    const m = mountThreadComposer({ invoke: server.invoke });
    m.composer.setDraftKey('th:c1:p1');
    m.prompt.value = '書きかけ';
    m.composer.saveDraft();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saves(server.invoke)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(saves(server.invoke).map((s) => s.text)).toEqual(['書きかけ']);
    m.composer.destroy();
  } finally { vi.useRealTimers(); }
});

test('draft: emptying the box is written to the server at once, without the pause', async () => {
  vi.useFakeTimers();
  try {
    const server = fakeDraftServer({ 'th:c1:p1': '古い下書き' });
    const m = mountThreadComposer({ invoke: server.invoke });
    m.composer.setDraftKey('th:c1:p1');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.prompt.value).toBe('古い下書き');
    m.prompt.value = '';
    m.composer.saveDraft();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.store.has('th:c1:p1')).toBe(false);
    m.composer.destroy();
  } finally { vi.useRealTimers(); }
});

test('draft: leaving the thread writes the pending text at once, and it survives typing in the next thread', async () => {
  vi.useFakeTimers();
  try {
    const server = fakeDraftServer();
    const m = mountThreadComposer({ invoke: server.invoke });
    m.composer.setDraftKey('th:c1:p1');
    m.prompt.value = '途中まで';
    m.composer.saveDraft();
    m.composer.setDraftKey('th:c1:p2');
    await vi.advanceTimersByTimeAsync(0);
    expect(server.store.get('th:c1:p1')).toBe('途中まで');
    m.prompt.value = '別のスレッド';
    m.composer.saveDraft();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.store.get('th:c1:p1')).toBe('途中まで');
    expect(server.store.get('th:c1:p2')).toBe('別のスレッド');
    m.composer.destroy();
  } finally { vi.useRealTimers(); }
});

test('draft: a draft emptied just before moving to another thread does not come back when you return', async () => {
  vi.useFakeTimers();
  try {
    const server = fakeDraftServer({ 'th:c1:p1': '古い下書き' });
    const m = mountThreadComposer({ invoke: server.invoke });
    m.composer.setDraftKey('th:c1:p1');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.prompt.value).toBe('古い下書き');
    m.prompt.value = '';
    m.composer.saveDraft();
    m.composer.setDraftKey('th:c1:p2');
    m.composer.setDraftKey('th:c1:p1');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.prompt.value).toBe('');
    m.composer.destroy();
  } finally { vi.useRealTimers(); }
});

test('draft: returning while the write of the emptied draft is still in flight waits for it instead of reading the old copy', async () => {
  vi.useFakeTimers();
  try {
    const server = fakeDraftServer({ 'th:c1:p1': '古い下書き' });
    const m = mountThreadComposer({ invoke: server.invoke });
    m.composer.setDraftKey('th:c1:p1');
    await vi.advanceTimersByTimeAsync(0);
    server.hold(true);
    m.prompt.value = '';
    m.composer.saveDraft();
    m.composer.setDraftKey('th:c1:p2');
    m.composer.setDraftKey('th:c1:p1');
    await vi.advanceTimersByTimeAsync(0);
    server.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.prompt.value).toBe('');
    m.composer.destroy();
  } finally { vi.useRealTimers(); }
});

test('draft: closing the thread writes the pending text at once', async () => {
  vi.useFakeTimers();
  try {
    const server = fakeDraftServer();
    const m = mountThreadComposer({ invoke: server.invoke });
    m.composer.setDraftKey('th:c1:p1');
    m.prompt.value = '閉じる前の下書き';
    m.composer.saveDraft();
    m.composer.destroy();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.store.get('th:c1:p1')).toBe('閉じる前の下書き');
  } finally { vi.useRealTimers(); }
});

test('thread (local): without readStopMark the stop is immediate with the mark at open (nothing is awaited)', () => {
  const onStop = vi.fn();
  const m = mountThreadComposer({ onStop, stopMark: () => ({ 'b-owl': 111 }) });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  fireEvent.click(abortYes());
  expect(onStop).toHaveBeenCalledWith({ 'b-owl': 111 });
  m.composer.destroy();
});
