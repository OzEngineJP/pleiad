// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createComposerNotices, createThreadComposer } from '../../web/ui/channels/ChannelComposer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

type Loose = Record<string, any>;

const owl = { id: 'b-owl', name: 'Owl', backend: 'claude' };
const fox = { id: 'b-fox', name: 'Fox', backend: 'codex' };
const plain = { id: 'b-plain', name: 'Plain', plain: true, backend: 'claude' };

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
});

afterEach(() => {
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
  prompt.editor = { snapshotEditing: () => null, restoreDraft: () => {} };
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
    invoke: vi.fn(async () => ({})),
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
    prompt,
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
