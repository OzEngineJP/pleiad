// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { t } from '../../web/i18n.mjs';
import { botConsent } from './remote-bot-enablement';
import { createBotEnablement, createHostBotEnablements } from '../../web/bot-enablement.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createComposerNotices, createThreadComposer } from '../../web/ui/channels/ChannelComposer';
import { mountCommentTray } from '../../web/ui/preview/CommentTray';
import { threadDraftKey } from '../../web/channels/ch-attach-model.mjs';
import { commentAdd, commentsClear, commentsGet, commentsRemoveSent, commentsSnapshot, commentsWatch } from '../../web/ui/preview/comments';

// jsdom でも投稿エラーに理由が差し込まれるところまで確かめる。
vi.mock('../../web/i18n.mjs', async importOriginal => {
  const original = await importOriginal<Record<string, unknown>>();
  const { default: i18next } = await import('i18next');
  const { default: channels } = await import('../../web/locales/ja/channels.json');
  const { default: ui } = await import('../../web/locales/ja/ui.json');
  const translations = i18next.createInstance();
  await translations.init({ lng: 'ja', defaultNS: 'ui', resources: { ja: { channels, ui } } });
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
    HTMLDialogElement.prototype.close = function close(returnValue?: string) { this.returnValue = returnValue ?? ''; this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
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
  // holdDraft: 欄を空にして預かり、restore で打ち足しの前に戻す（本物は tests/browser/md-editor-hold.test.mjs）
  prompt.editor = { snapshotEditing: () => null, restoreDraft: (text: string) => { prompt.value = text; },
    holdDraft: () => {
      const held = prompt.value;
      prompt.value = '';
      return { restore: () => { prompt.value = [held, prompt.value].filter((part) => part.trim()).join('\n\n'); } };
    } };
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
    ...(overrides.hostExtra ?? {}),
  };

  const { hostExtra: _hostExtra, ...composerOptions } = overrides;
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
    ...composerOptions,
  });

  return {
    composer,
    drafts,
    host,
    form,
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

test('送信を押した時点で欄を空にして取り、待ちの間に打った字は次の下書きに残る', async () => {
  let release: ((value: boolean) => void) | null = null;
  const m = mountThreadComposer();
  Object.assign(m.host, { viewHostId: () => 'studio',
    botEnablementOn: () => createBotEnablement(() => new Promise((resolve) => { release = (value) => resolve({ value }); })) });
  m.prompt.value = '次は東京です';
  const pending = m.submit();
  await vi.waitFor(() => expect(release).not.toBeNull());
  expect(m.prompt.value).toBe('');
  m.prompt.value = '次は大阪です';
  release!(true);
  await pending;
  expect(m.sentPosts.map((p) => p.text)).toEqual(['次は東京です']);
  expect(m.prompt.value).toBe('次は大阪です');
  m.composer.destroy();
});

test('bot の許可を取りやめたら、取った分を打ち足しの前に戻す', async () => {
  let release: (() => void) | null = null;
  const m = mountThreadComposer();
  Object.assign(m.host, { viewHostId: () => 'studio', botEnablementOn: () => ({
    request: () => new Promise<boolean>((resolve) => { release = () => resolve(false); }),
  }) });
  const cancel = async (typed: string) => {
    release = null;
    m.prompt.value = '@Fox 送る文';
    const pending = m.submit();
    await vi.waitFor(() => expect(release).not.toBeNull());
    m.prompt.value = typed;
    release!();
    await pending;
    return m.prompt.value;
  };
  expect(await cancel('')).toBe('@Fox 送る文');
  expect(await cancel('打ち足し')).toBe('@Fox 送る文\n\n打ち足し');
  expect(m.sentPosts).toEqual([]);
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

test('pagehide でページを保持した後も、接続を閉じる前に最新の下書きを送る', () => {
  const server = fakeDraftServer();
  const key = 'th:c1:p1';
  let atClose: string | undefined;
  const close = (event: PageTransitionEvent) => {
    if (!event.persisted) atClose = server.store.get(key);
  };
  window.addEventListener('pagehide', close);
  try {
    const m = mountThreadComposer({ invoke: server.invoke });
    m.composer.setDraftKey(key);
    fireEvent.input(m.prompt, { target: { value: '途中' } });
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    expect(server.store.get(key)).toBe('途中');
    fireEvent.input(m.prompt, { target: { value: '途中からの続き' } });
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    expect(atClose).toBe('途中からの続き');
    expect(m.drafts.get(key)?.text).toBe(atClose);
    expect(saves(server.invoke)).toHaveLength(2);
  } finally {
    window.removeEventListener('pagehide', close);
  }
});

test.each([true, false])('許可待ちの再読み込みでも端末とホストに下書きが残る（許可 %s）', async allowed => {
  const server = fakeDraftServer();
  const m = mountThreadComposer({ invoke: server.invoke });
  const key = 'th:c1:p1';
  m.composer.setDraftKey(key);
  const file = { path: 'note.txt' };
  const att = m.composer.attach;
  att.items = [file];
  att.clear = () => { att.items = []; };
  att.restore = (items: Loose[]) => { att.items = items; };
  const text = '送る文\n[添付] note.txt';
  m.prompt.value = text;
  let release!: (ok: boolean) => void;
  Object.assign(m.host, { viewHostId: () => 'studio', botEnablementOn: () => ({
    request: () => new Promise<boolean>(resolve => { release = resolve; }),
  }) });
  const pending = m.submit();
  await vi.waitFor(() => expect(release).toBeDefined());
  expect(m.prompt.value).toBe('');
  window.dispatchEvent(new Event('pagehide'));
  expect(m.drafts.get(key)).toMatchObject({ text, attached: [file] });
  expect(server.store.get(key)).toBe(text);
  m.prompt.value = '続き';
  window.dispatchEvent(new Event('pagehide'));
  expect(m.drafts.get(key)?.text).toBe(text + '\n\n続き');
  expect(server.store.get(key)).toBe(text + '\n\n続き');
  m.prompt.value = '';
  release(allowed);
  await pending;
  window.dispatchEvent(new Event('pagehide'));
  expect(m.drafts.get(key)?.text).toBe(allowed ? undefined : text);
  expect(m.drafts.get(key)?.attached).toEqual(allowed ? undefined : [file]);
  expect(server.store.get(key)).toBe(allowed ? undefined : text);
  m.composer.destroy();
});

test('許可待ちでスレッドを替えたら、元のスレッドだけに下書きを戻す', async () => {
  const m = mountThreadComposer();
  m.composer.setDraftKey('th:c1:p1');
  Object.assign(m.host, { viewHostId: () => 'studio', botEnablementOn: () => ({
    request: async () => {
      m.prompt.value = '打ち足し';
      m.composer.setDraftKey('th:c1:p2');
      m.prompt.value = '別の下書き';
      return true;
    },
  }) });
  m.prompt.value = '元の文';
  await m.submit();
  expect(m.sentPosts).toEqual([]);
  expect(m.prompt.value).toBe('別の下書き');
  m.composer.setDraftKey('th:c1:p1');
  expect(m.prompt.value).toBe('元の文\n\n打ち足し');
  m.composer.destroy();
});

test('添付を宛先へ渡せなければ、送る前に取った添付と本文を戻す', async () => {
  const m = mountThreadComposer();
  const file = { path: 'note.txt', uploadHost: 'other' };
  const att = m.composer.attach;
  att.items = [file];
  att.compose = (text: string) => ({ text, attachments: [{ path: file.path }] });
  att.clear = () => { att.items = []; };
  att.forHost = vi.fn(async () => { throw new Error('転送失敗'); });
  m.prompt.value = '添付つき';
  await m.submit();
  expect(att.forHost.mock.calls[0][3]).toEqual([file]);
  expect(att.restore.mock.calls.at(-1)[0]).toEqual([file]);
  expect(m.sentPosts).toEqual([]);
  expect(m.prompt.value).toBe('添付つき');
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

test('channel-not-found posting errors are written for people with the host name', async () => {
  const raw = 'チャンネル「c_missing」が見つかりません。channels.list で探してください。';
  const error = Object.assign(new Error(raw), { code: 'CHANNEL_NOT_FOUND' });
  const m = mountThreadComposer({
    onSend: async () => { throw error; },
    hostExtra: { viewHostId: () => 'studio', hostName: (id: string) => (id === 'studio' ? 'クラウド' : id) },
  });
  m.prompt.value = 'hello';
  await m.submit();
  expect(m.settingsError.textContent).toContain('クラウドがこのチャンネルをまだ読み込めていません');
  expect(m.settingsError.textContent).not.toContain('c_missing');
  expect(m.settingsError.textContent).not.toContain('channels.list');
  m.composer.destroy();
});

test('channel-not-found falls back without a host name, and says deleted on this PC', async () => {
  const error = Object.assign(new Error('raw channels.list'), { code: 'CHANNEL_NOT_FOUND' });
  for (const [hostExtra, expected] of [
    [{ viewHostId: () => 'studio', hostName: () => null }, '選んだホストがこのチャンネルをまだ読み込めていません'],
    [{ viewHostId: () => null }, 'このチャンネルは見つかりません。削除された可能性があります。'],
  ] as const) {
    const m = mountThreadComposer({ onSend: async () => { throw error; }, hostExtra });
    m.prompt.value = 'hello';
    await m.submit();
    expect(m.settingsError.textContent).toContain(expected);
    expect(m.settingsError.textContent).not.toContain('channels.list');
    m.composer.destroy();
  }
});

test('bot enable dialog names the remote host in its visible title', async () => {
  const dialog = document.createElement('dialog'); dialog.id = 'botEnableDialog';
  const cancel = document.createElement('button'); cancel.id = 'botEnableCancel';
  const title = document.createElement('h2'); title.id = 'botEnableTitle';
  const feedback = document.createElement('p'); feedback.id = 'botEnableError';
  const enable = document.createElement('button'); enable.id = 'botEnableConfirm';
  dialog.append(cancel, title, feedback, enable);
  document.body.append(dialog);

  const writes: boolean[] = [];
  let cloudName: string | null = null;
  const invoke = async (_host: string, op: string, args: Loose = {}) => {
    if (op === 'bots.enabled') return { value: false };
    if (op === 'settings.set') { writes.push(args.value); return { value: args.value }; }
    throw new Error(op);
  };
  const enablementOn = createHostBotEnablements({ request: async () => 'on' } as any, invoke, { ownHostId: () => 'local', hostName: () => cloudName });
  const enablement = enablementOn('cloud')!;
  cloudName = 'クラウド';
  const requested = enablement.request();
  await vi.waitFor(() => expect(dialog.open).toBe(true));
  expect(title.textContent).toBe('クラウドで bot をオンにしますか？');
  fireEvent.click(enable);
  await expect(requested).resolves.toBe('enabled');
  expect(writes).toEqual([true]);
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

// ほかのホストのスレッドは画面の状態が古くなる。確かめを開いた時にそのホストの今の印を読み直し、読めなければ止めずに、もう一度押すように出す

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

test('thread (remote): when the mark cannot be read, 中断する does not stop (a markless stop would also stop the next response), says so, and the next press reads again', async () => {
  const onStop = vi.fn();
  const marks: Record<string, number> = { 'b-owl': 111 };
  const readStopMark = vi.fn(async (): Promise<Record<string, number>> => { throw new Error('host unreachable'); });
  const m = mountThreadComposer({ onStop, stopMark: () => marks, readStopMark });
  m.composer.setStop({ show: true, disabled: false });
  fireEvent.click(m.abort);
  await flush();
  m.composer.setStop({ show: true, disabled: false });
  expect(abortDialog()).toBeTruthy();   // 印が無いので「替わった」と見なして閉じない
  fireEvent.click(abortYes());
  await flush();
  expect(onStop).not.toHaveBeenCalled();
  expect(m.composer.el.textContent).toContain(t('ui:interrupt.confirm.failed'));
  readStopMark.mockImplementation(async () => ({ ...marks }));
  fireEvent.click(m.abort);
  await flush();
  fireEvent.click(abortYes());
  await flush();
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(onStop).toHaveBeenCalledWith({ 'b-owl': 111 });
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

test('draft: switching hosts saves to the original host with its existing server key', async () => {
  const invokeOn = vi.fn(async () => null);
  const m = mountThreadComposer({ hostExtra: { invokeOn } });
  const remote = 'bbbbbbbbbbbbbbbbbbbbbbbbbb';
  const key = threadDraftKey('c1', 'p1', remote);
  m.composer.setDraftKey(key);
  await vi.waitFor(() => expect(invokeOn).toHaveBeenCalledWith(remote, 'drafts.load', { key: 'th:c1:p1' }));
  m.prompt.value = '別のホストの下書き';
  m.composer.saveDraft();
  m.composer.setDraftKey(threadDraftKey('c1', 'p1'));
  expect(invokeOn).toHaveBeenCalledWith(remote, 'drafts.save', expect.objectContaining({ key: 'th:c1:p1', text: '別のホストの下書き' }));
  expect(m.prompt.value).toBe('');
  m.composer.destroy();
});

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

// ---------------------------------------------------------------- プレビューのコメントの束（スレッド）

const mountTray = (host: HTMLElement, ports: any) => mountCommentTray(createRoot, host, ports);

const previewComments = {
  get: (scope: string) => commentsGet(scope),
  snapshot: (scope: string) => ({ comments: commentsSnapshot(scope), ink: null }),
  clearSent: (scope: string, sent: { comments: ReturnType<typeof commentsSnapshot> }) => commentsRemoveSent(scope, sent.comments),
  watch: (listener: () => void) => commentsWatch(listener),
};

const comment = (patch: Loose) => ({
  id: 'c1', file: '/w/a.png', path: '/w/a.png', name: 'a.png', fileKind: 'image', view: 'image',
  kind: 'point', x: 0.5, y: 0.5, w: 0, h: 0, text: 'ここを直す', ...patch,
});

test('thread: the comment tray shows only this thread scope, not the main conversation, and opens the item', async () => {
  const scopes = ['main-scope', 'thread:c1/p1', 'thread:c1/p2'];
  for (const s of scopes) commentsClear(s);
  try {
    let scope: string | null = 'thread:c1/p1';
    const fileOpen = vi.fn();
    const m = mountThreadComposer({
      commentScope: () => scope,
      hostExtra: { mountCommentTray: mountTray, previewComments, filePreview: { open: fileOpen } },
    });
    commentAdd('main-scope', comment({ id: 'c-main', file: '/w/main.png', path: '/w/main.png', name: 'main.png', text: 'メインの指摘' }));
    commentAdd('thread:c1/p1', comment({ id: 'c-thread', file: '/w/thread.png', path: '/w/thread.png', name: 'thread.png', text: 'スレッドの指摘その一' }));
    const tray = document.getElementById('thCommentTray')!;
    expect(tray.className).toContain('pv-c-tray');
    expect(m.prompt.previousElementSibling).toBe(tray);
    await vi.waitFor(() => expect(tray.textContent).toContain('スレッドの指摘その一'));
    expect(tray.textContent).not.toContain('メインの指摘');

    // 行を押すと、パスのあるものはファイルのプレビューで開く。右パネルの基準はスレッドの中の束（メインの会話の右パネルへ開かない）
    fireEvent.click(tray.querySelector('.pv-c-row')!);
    expect(fileOpen).toHaveBeenCalledWith({ path: '/w/thread.png', line: null }, tray);

    // 別のスレッドへ移ると、そのスレッドの束に替わる
    commentAdd('thread:c1/p2', comment({ id: 'c-p2', file: '/w/p2.png', path: '/w/p2.png', name: 'p2.png', text: '別スレッドの指摘' }));
    scope = 'thread:c1/p2';
    m.composer.setDraftKey('th:c1/p2');
    await vi.waitFor(() => expect(tray.textContent).toContain('別スレッドの指摘'));
    expect(tray.textContent).not.toContain('スレッドの指摘その一');
    m.composer.destroy();
  } finally {
    for (const s of scopes) commentsClear(s);
  }
});

test('thread: a comment without a path reopens the original element in the conversation', async () => {
  const scope = 'thread:c1/p1';
  commentsClear(scope);
  const seen: string[] = [];
  const onReopen = (e: Event) => seen.push((e as CustomEvent).detail.id);
  document.addEventListener('pleiad-chat-reopen', onReopen);
  try {
    const m = mountThreadComposer({
      commentScope: () => scope,
      hostExtra: { mountCommentTray: mountTray, previewComments, filePreview: { open: vi.fn() } },
    });
    commentAdd(scope, comment({ id: 'c-ref', file: 'chat:post:p1:image:1', path: '', name: '14:05 の回答の画像 1', ref: { time: '14:05', what: 'image', n: 1 }, text: '図を直す' }));
    const tray = document.getElementById('thCommentTray')!;
    await vi.waitFor(() => expect(tray.querySelector('.pv-c-row')).toBeTruthy());
    fireEvent.click(tray.querySelector('.pv-c-row')!);
    expect(seen).toEqual(['chat:post:p1:image:1']);
    m.composer.destroy();
  } finally {
    document.removeEventListener('pleiad-chat-reopen', onReopen);
    commentsClear(scope);
  }
});

test('thread: sending appends the thread comments to the end of the text and clears them, keeping the main ones', async () => {
  const scope = 'thread:c1/p1';
  commentsClear(scope);
  commentsClear('main-scope');
  try {
    const m = mountThreadComposer({
      commentScope: () => scope,
      hostExtra: { mountCommentTray: mountTray, previewComments },
    });
    const c = comment({ id: 'c-send', text: 'ここを直す' });
    commentAdd('main-scope', comment({ id: 'c-main', text: 'メインの指摘' }));
    commentAdd(scope, c);
    m.prompt.value = '見てください';
    await m.submit();
    const sent = m.sentPosts[0].text as string;
    expect(sent.startsWith('見てください')).toBe(true);
    expect(sent).toContain('ここを直す');
    expect(sent).toMatch(/\[コメント \d+ 件\]/);
    expect(commentsGet(scope)).toHaveLength(0);
    expect(commentsGet('main-scope').map((x: Loose) => x.id)).toEqual(['c-main']);
    m.composer.destroy();
  } finally {
    commentsClear(scope);
    commentsClear('main-scope');
  }
});

test('thread: retries reuse the post id only while the final text including comments is unchanged', async () => {
  const scope = 'thread:retry';
  const posts: Loose[] = [];
  const m = mountThreadComposer({
    commentScope: () => scope,
    hostExtra: { mountCommentTray: mountTray, previewComments },
    onSend: async (post: Loose) => { posts.push(post); if (posts.length < 3) throw new Error('lost reply'); },
  });
  try {
    m.prompt.value = '同じ本文';
    await m.submit();
    await m.submit();
    commentAdd(scope, comment({ text: '追記' }));
    await m.submit();
    expect(posts).toHaveLength(3);
    expect(posts[1].clientId).toBe(posts[0].clientId);
    expect(posts[2].text).toContain('追記');
    expect(posts[2].clientId).not.toBe(posts[0].clientId);
  } finally {
    m.composer.destroy();
    commentsClear(scope);
  }
});

test('thread: comments alone can be sent, and stay when sending fails', async () => {
  const scope = 'thread:c1/p1';
  commentsClear(scope);
  try {
    const m = mountThreadComposer({
      commentScope: () => scope,
      hostExtra: { mountCommentTray: mountTray, previewComments },
    });
    commentAdd(scope, comment({ id: 'c-only', text: 'ここだけ直す' }));
    await m.submit();
    expect(m.sentPosts).toHaveLength(1);
    expect(m.sentPosts[0].text).toMatch(/\[コメント \d+ 件\]/);
    expect(m.sentPosts[0].text).toContain('ここだけ直す');
    expect(commentsGet(scope)).toHaveLength(0);

    const failing = mountThreadComposer({
      commentScope: () => scope,
      onSend: async () => { throw new Error('offline'); },
      hostExtra: { mountCommentTray: mountTray, previewComments },
    });
    commentAdd(scope, comment({ id: 'c-fail', text: '残す指摘' }));
    failing.prompt.value = '送れない';
    await failing.submit();
    expect(commentsGet(scope).map((x: Loose) => x.id)).toEqual(['c-fail']);
    failing.composer.destroy();
    m.composer.destroy();
  } finally {
    commentsClear(scope);
  }
});

test('thread: after destroy the tray root is unmounted and no longer repaints when comments change', async () => {
  const scope = 'thread:c1/p1';
  commentsClear(scope);
  try {
    const m = mountThreadComposer({
      commentScope: () => scope,
      hostExtra: { mountCommentTray: mountTray, previewComments },
    });
    const tray = document.getElementById('thCommentTray')!;
    commentAdd(scope, comment({ id: 'c-live', text: '生きている間の指摘' }));
    await vi.waitFor(() => expect(tray.textContent).toContain('生きている間の指摘'));
    m.composer.destroy();
    // 畳んだ後に残った束が描き直しを予約し続けると、試験の環境を片付けた後に React の scheduler が動いて落ちる
    expect(tray.textContent).toBe('');
    commentAdd(scope, comment({ id: 'c-after', text: '畳んだ後の指摘' }));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(tray.textContent).toBe('');
  } finally {
    commentsClear(scope);
  }
});

test('thread: without a comment scope (feed) no tray is mounted and no comment is appended', async () => {
  const mount = vi.fn();
  const m = mountThreadComposer({ hostExtra: { mountCommentTray: mount, previewComments } });
  expect(document.getElementById('thCommentTray')).toBeNull();
  expect(mount).not.toHaveBeenCalled();
  m.prompt.value = 'そのまま';
  await m.submit();
  expect(m.sentPosts.map(p => p.text)).toEqual(['そのまま']);
  m.composer.destroy();
});
