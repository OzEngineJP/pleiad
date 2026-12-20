// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { FilePreviewContent } from '../../web/ui/side-tools/FilePreviewContent';
import { FilePreviewPane } from '../../web/ui/side-tools/FilePreviewPane';
import { GitDiffContent } from '../../web/ui/side-tools/GitDiffContent';
import { GitDiffView } from '../../web/ui/side-tools/GitDiffView';
import { GitChangeBox } from '../../web/ui/side-tools/GitChangeBox';
import { GitCommitGraph } from '../../web/ui/side-tools/GitCommitGraph';
import { GitBranch, GitNotice, GitTabs } from '../../web/ui/side-tools/GitPanelHeader';
import { layoutGraph, WT_KEY } from '../../web/git-graph.mjs';
import { refModel } from '../../web/git-panel.mjs';
import { ImageLightbox } from '../../web/ui/side-tools/ImageLightbox';
import { PdfPreview } from '../../web/ui/side-tools/PdfPreview';
import { WorktreeList } from '../../web/ui/side-tools/WorktreeList';
import { BrowserControlBadge } from '../../web/ui/side-tools/BrowserControlBadge';
import { BrowserOverview } from '../../web/ui/side-tools/BrowserOverview';
import { ChromeSurface } from '../../web/ui/side-tools/ChromeSurface';
import { ContextAmount } from '../../web/ui/side-tools/ContextAmount';
import { ContextPlace } from '../../web/ui/side-tools/ContextPlace';
import { instructionAmount } from '../../web/instruction-amount.mjs';
import { createFileTreePresentation } from '../../web/ui/side-tools/filePresentation';
import { mountBrowserTreeFrame } from '../../web/ui/side-tools/BrowserTreeFrame';
import { createBrowserTree } from '../../web/browser-tree.mjs';
import { createAddressBar } from '../../web/address-bar.mjs';
import { createBrowserViews } from '../../web/ui/side-tools/browserPresentation';
import { createPhoneInput } from '../../web/phone-input.mjs';
import { mountConversationSideTools } from '../../web/ui/side-tools/panel.mjs';
import { mountLinkStatus } from '../../web/ui/side-tools/LinkStatus';
import { setupLinkMenu } from '../../web/link-menu.mjs';
import { createPageRequestHandler, createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
import { fileMenuItems } from '../../web/file-actions.mjs';
import { Menu } from '../../web/ui/components/Menu';
import { LineDifference } from '../../web/ui/patterns/LineDifference';
import { PendingAttachment } from '../../web/ui/side-tools/PendingAttachment';
import { ComputerCaptureDialog } from '../../web/ui/side-tools/ComputerCaptureDialog';
import { lineDiff } from '../../web/line-diff-model.mjs';

test('computer captures advance by keyboard and replace a failed image', () => {
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  try {
    const view = render(<ComputerCaptureDialog captures={[
      { url: '/capture/1', width: 700, height: 400, title: 'First capture' },
      { url: '/capture/2', width: 0, height: 0, title: 'Second capture' },
    ]} initialIndex={0} opener={null} close={vi.fn()} />);
    const dialog = screen.getByRole('dialog');
    const first = within(dialog).getByRole('img', { name: 'First capture' });
    fireEvent.error(first);
    expect(dialog.querySelector('.tc-shot-gone')).not.toBeNull();
    const next = dialog.querySelector<HTMLButtonElement>('[data-act=next]')!;
    fireEvent.keyDown(next, { key: 'ArrowRight' });
    expect(within(dialog).getByRole('img', { name: 'Second capture' }).getAttribute('src')).toBe('/capture/2');
    expect(next.disabled).toBe(true);
    view.unmount();
  } finally {
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
  }
});

vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key, lang: 'ja', has: () => false }));
vi.mock('../../web/md-mermaid-browser.mjs', () => ({ installMarkdownMermaid: vi.fn(), renderMermaidSource: vi.fn() }));
afterEach(cleanup);

test('a provisional attachment retains its dimensions and retries within the same frame', () => {
  const frame = document.createElement('span');
  frame.className = 'att-frame';
  frame.style.width = '240px';
  Object.assign(frame.dataset, { src: '/picture', name: 'shot.png', path: '/work/shot.png', known: '1' });
  render(<PendingAttachment frame={frame} />, { container: frame });
  fireEvent.error(frame.querySelector('img')!);
  expect(frame.classList.contains('failed')).toBe(true);
  expect(frame.style.width).toBe('240px');
  fireEvent.click(within(frame).getByRole('button', { name: 'chat.attach.imageRetry' }));
  const image = frame.querySelector('img')!;
  expect(image.getAttribute('src')).toBe('/picture?r=1');
  expect(image.dataset.filePath).toBe('/work/shot.png');
  fireEvent.load(image);
  expect(within(frame).getByRole('button', { name: 'chat.attach.enlarge' }).contains(image)).toBe(true);
});

test('embedded browser prompt waits for control and restores focus after sending', async () => {
  const { container } = render(<><button type="button">Browser frame</button><div className="browser-surface" /></>);
  const opener = screen.getByRole('button', { name: 'Browser frame' });
  const surface = container.querySelector('.browser-surface') as HTMLElement;
  const send = vi.fn().mockResolvedValue(undefined);
  let viewOnly = true;
  opener.focus();
  const phone = createPhoneInput({ surface, send, viewOnly: () => viewOnly, mountSheet: createBrowserViews(createRoot).mountPhoneInputSheet });
  try {
    act(() => phone.receive({ type: 'dialog', dialogType: 'prompt', message: 'Name', defaultPrompt: 'Before' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    viewOnly = false;
    act(() => phone.refresh());
    const done = screen.getByRole('button', { name: 'control:done' });
    expect(document.activeElement).toBe(done);
    const field = within(screen.getByRole('dialog')).getByRole('textbox', { name: 'control:keyboardInput' });
    fireEvent.change(field, { target: { value: 'After' } });
    await act(async () => { fireEvent.click(done); });
    expect(send).toHaveBeenCalledWith({ type: 'dialog', accept: true, text: 'After' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  } finally {
    act(() => phone.destroy());
  }
});

test('file actions use the shared menu icons and activate the chosen file action', () => {
  const run = vi.fn();
  const items = fileMenuItems({ path: '/work/readme.md', kind: 'file' }, { osActions: false, run });
  render(<Menu items={items} anchor={{ x: 0, y: 0 }} onClose={() => {}} />);
  const save = screen.getByRole('menuitem', { name: 'files.menu.save' });
  expect(save.querySelector('svg')).not.toBeNull();
  fireEvent.click(save);
  expect(run).toHaveBeenCalledWith('save');
});

test('the mobile browser overview renders its head and keeps the conversation picker mounted', () => {
  const picker = document.createElement('label');
  picker.className = 'bu-conv';
  const closeList = vi.fn(), openNew = vi.fn(), pick = vi.fn(), closeTab = vi.fn();
  const props = {
    tabs: [{ sessionId: 's', targetId: 'one', page: { kind: 'web' }, local: false }],
    current: 'one', label: () => 'Example', thumbnail: vi.fn(async () => ({})), translate: (key: string) => key,
    onPick: pick, onClose: closeTab, onCloseList: closeList, onNew: openNew,
    conversation: { picker, visible: true, running: true },
  };
  const { container, rerender } = render(<BrowserOverview {...props} />);
  expect(container.querySelector('.bu-ov-head .bu-conv')).toBe(picker);
  expect(picker.querySelector('.run')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'tabs:strip.closeList' }));
  fireEvent.click(screen.getByRole('button', { name: 'tabs:strip.new' }));
  expect(closeList).toHaveBeenCalledOnce();
  expect(openNew).toHaveBeenCalledOnce();
  rerender(<BrowserOverview {...props} conversation={{ picker, visible: false, running: false }} />);
  expect(container.querySelector('.bu-ov-head .bu-conv')).toBe(picker);
  expect(picker.hidden).toBe(true);
  expect(picker.querySelector('.run')).toBeNull();
});

test('the shared difference shows signs, folds unchanged lines, and displays file text literally', () => {
  const leading = 'one\ntwo\nthree\nfour\nfive\n';
  const translate = vi.fn(() => '3 lines unchanged');
  const { container } = render(<LineDifference
    operations={lineDiff(`${leading}old`, `${leading}<img src=x>`)} translate={translate} />);
  expect(container.querySelector('.skip')?.textContent).toBe('3 lines unchanged');
  expect(translate).toHaveBeenCalledWith('sessionContext.diff.same', { count: 3 });
  expect(container.querySelector('.del')?.textContent).toBe('−old');
  expect(container.querySelector('.add')?.textContent).toBe('+<img src=x>');
  expect(container.querySelector('img')).toBeNull();
});

test('address suggestions keep input focus and open the keyboard selection', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const navigate = vi.fn();
  const first = '/work/readme.md';
  const second = '/work/report.md';
  const suggest = vi.fn().mockResolvedValue({ suggestions: [{ path: first }, { path: second }] });
  const { mountAddressToolbar, mountAddressSuggestions, mountAddressLocation } = createBrowserViews(createRoot);
  const { container } = render(<div />);
  const address = createAddressBar({ mountToolbar: mountAddressToolbar, mountSuggestions: mountAddressSuggestions, mountLocation: mountAddressLocation, navigate, suggest, mobile: () => false });
  container.firstElementChild!.append(address.root);
  try {
    act(() => address.show({ targetId: 'file', page: { kind: 'file', path: first } }));
    fireEvent.click(screen.getByRole('button', { name: 'work' }), { ctrlKey: true });
    expect(navigate).toHaveBeenCalledWith('new', { input: '/work' });
    fireEvent.click(screen.getByRole('button', { name: 'readme.md' }));
    const input = screen.getByRole('textbox', { name: 'tabs:address.edit' }) as HTMLInputElement;
    fireEvent.input(input, { target: { value: '/work/re' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    const [one, two] = screen.getAllByRole('option');
    expect(one.textContent).toBe(first);
    expect(one.querySelector('strong')?.textContent).toBe('/work/re');
    expect(input.value).toBe(first);
    expect(input.selectionStart).toBe('/work/re'.length);
    expect(fireEvent.pointerDown(two)).toBe(false);
    expect(document.activeElement).toBe(input);
    act(() => {
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      fireEvent.keyDown(input, { key: 'ArrowDown' });
    });
    expect(two.getAttribute('aria-selected')).toBe('true');
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    expect(navigate).toHaveBeenCalledWith('navigate', { input: second });
    expect(screen.queryByRole('listbox')).toBeNull();
  } finally {
    act(() => address.destroy());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test('the browser tree shows a failed request and restores focus after retry', async () => {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('prefers-reduced-motion') })));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const request = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, json: async () => ({
    tree: [{ id: '/work', name: 'work', kind: 'directory', children: [{ id: '/work/readme.md', name: 'readme.md', kind: 'file' }] }],
  }) });
  vi.stubGlobal('fetch', request);
  const { container } = render(<div />);
  const host = container.firstElementChild as HTMLDivElement;
  Object.defineProperty(host, 'clientWidth', { value: 900 });
  const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  let tree!: ReturnType<typeof createBrowserTree>;
  try {
    act(() => {
      tree = createBrowserTree({ host, open: vi.fn(), menu: vi.fn(), createFileTreePresentation: () => createFileTreePresentation(createRoot),
        mountFrame: (element, actions) => mountBrowserTreeFrame(createRoot, element, actions) });
    });
    await act(async () => tree.show({ page: { kind: 'file', path: '/work/readme.md' } }, 'retry-test'));
    act(() => tree.toggle(true));
    const retry = screen.getByRole('button', { name: 'filePreview.treeRetry' });
    expect(retry.getAttribute('aria-describedby')).toBe(screen.getByText('filePreview.treeLoadFailed').id);
    retry.focus();
    await act(async () => { fireEvent.click(retry); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'filePreview.treeRetry' })).toBeNull();
    const list = screen.getByRole('tree', { name: 'tabs:address.tree' });
    expect(list.textContent).toContain('readme.md');
    expect(document.activeElement).toBe(list);
  } finally {
    act(() => tree?.dispose());
    localStorage.removeItem('pleiad.browser-tree.retry-test');
    if (scrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoView);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    vi.unstubAllGlobals();
  }
});

test('link destinations render above the composer in the active conversation', () => {
  const { container } = render(<main>
    <div id="log"><a className="md-link" target="_blank" href="https://main.example/notes">Main link</a></div>
    <div id="composer" />
    <div id="workBodyFrame"><div id="workBody"><a className="md-link" target="_blank" href="https://work.example/notes">Work link</a></div></div>
  </main>);
  const dispose = setupLinkMenu({ showMenu: vi.fn(), statusLine: () => true,
    mountStatus: (host: HTMLElement) => mountLinkStatus(createRoot(document.createDocumentFragment()), host) });
  try {
    const main = container.querySelector('main')!;
    const frame = container.querySelector('#workBodyFrame')!;
    const first = container.querySelector('#log a')!;
    const second = frame.querySelector('a')!;
    act(() => first.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
    expect(main.querySelector(':scope > .url-status.on .u')?.textContent).toBe('main.example/notes');
    expect((main.querySelector(':scope > .url-status') as HTMLElement).style.bottom).toBe('8px');
    act(() => first.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: second })));
    act(() => second.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
    expect(main.querySelector(':scope > .url-status.on')).toBeNull();
    expect(frame.querySelector(':scope > .url-status.on .u')?.textContent).toBe('work.example/notes');
  } finally {
    act(dispose);
  }
  expect(container.querySelector('.url-status')).toBeNull();
});

test('a late page reply cannot write to another conversation', async () => {
  let current = 'first';
  let resolveFile!: (file: { path: string }) => void;
  const request = vi.fn((command: string) => command === 'resolvePath'
    ? new Promise(resolve => { resolveFile = resolve; })
    : Promise.resolve({ cwd: 'next' }));
  const operations = createSideToolOperations({ request });
  const useFile = vi.fn(), useText = vi.fn(), restore = vi.fn();
  const handle = createPageRequestHandler({
    operations, currentSession: () => current, knownSession: id => id === 'first',
    useFile, useText, fileMenu: vi.fn(), openVisualization: vi.fn(), jump: vi.fn(),
    worktrees: { ...operations.worktrees, restore },
  });
  const pending = handle({ type: 'use-file', path: 'note.md' }, { sessionId: 'first' });
  current = 'second';
  resolveFile({ path: '/work/note.md' });
  await expect(pending).resolves.toBe(false);
  await expect(handle({ type: 'use-text', text: 'text' }, { sessionId: 'first' })).resolves.toBe(false);
  expect(useFile).not.toHaveBeenCalled();
  expect(useText).not.toHaveBeenCalled();
  await handle({ type: 'worktree', action: 'restore', row: { id: 'worktree' }, ref: 'main' }, { sessionId: 'first' });
  expect(restore).toHaveBeenCalledWith({ id: 'worktree' }, 'main', 'first');
  await expect(operations.worktrees.split({ sessionId: 'first', cwd: '/work' })).resolves.toEqual({ cwd: 'next' });
  expect(request).toHaveBeenLastCalledWith('worktreeSplit', { sessionId: 'first', cwd: '/work' });
});

test('a page asks the host to draw Mermaid, and gets unavailable when the host cannot', async () => {
  const operations = createSideToolOperations({ request: vi.fn() });
  const drawn = { svg: '<svg/>', width: 10, height: 10 };
  const mermaid = vi.fn(async () => drawn);
  const base = { operations, currentSession: () => 'first', knownSession: () => true, useFile: vi.fn(), useText: vi.fn(),
    fileMenu: vi.fn(), openVisualization: vi.fn(), jump: vi.fn(), worktrees: operations.worktrees };
  await expect(createPageRequestHandler({ ...base, mermaid })({ type: 'mermaid', source: 'graph TD; A-->B' }, { sessionId: 'first' }))
    .resolves.toBe(drawn);
  expect(mermaid).toHaveBeenCalledWith('graph TD; A-->B');
  await expect(createPageRequestHandler(base)({ type: 'mermaid', source: 'graph' }, { sessionId: 'first' })).rejects.toThrow('unavailable');
});

test('opening an empty remote panel after a local file does not launch Chrome', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  const main = document.createElement('main');
  const sidebar = document.createElement('aside');
  sidebar.id = 'sidebar';
  document.body.append(main, sidebar);
  let id = 'local';
  const { setOwnHostSource, ownHostIdOrNull } = await import('../../web/host-ref.mjs');
  const previous = ownHostIdOrNull();
  setOwnHostSource(() => 'a'.repeat(26));
  const request = vi.fn(async (command: string, args?: Record<string, unknown>) =>
    command === 'pageOpen' ? { ...args, url: location.origin + '/_pleiad/s/local/file' } : {});
  const noop = () => {};
  let panel!: ReturnType<typeof mountConversationSideTools>;
  try {
    await act(async () => {
      panel = mountConversationSideTools({
        createRoot, mountLinkStatus: host => mountLinkStatus(createRoot(document.createDocumentFragment()), host),
        request, currentSession: () => id, workingDirectory: () => '/work',
        getContext: () => ({ sessionId: id }), hostOfSession: (sid: string) => (sid === 'remote' ? 'b' : 'a').repeat(26),
        knownSession: () => true, useFile: vi.fn(), useText: vi.fn(), jump: vi.fn(),
        showMenu: noop, notify: noop, getCapabilities: () => ({ browserUnify: { pages: 8080 } }), onLayout: noop,
        onMotion: noop, osActions: () => false, canUse: () => true, worktrees: {},
        browserOptions: { chrome: {}, unify: {} }, gitOptions: {},
      });
      panel.reconnected();
      await panel.openFile({ path: '/work/note.md' }, main);
    });
    expect(panel.tabsOf(id)).toHaveLength(1);
    request.mockClear();
    await act(async () => {
      id = 'remote';
      panel.sessionChanged(id);
      await panel.openBrowser(id, main);
    });
    const commands = request.mock.calls.map(([command]) => command);
    expect(commands).not.toContain('chromeNavigate');
    expect(commands).not.toContain('pageOpen');
    expect(panel.isBrowserOpen(id)).toBe(true);
    expect(panel.tabsOf(id)).toHaveLength(0);
    expect(screen.getByText('tabs:strip.remotePagesUnavailable')).toBeTruthy();
  } finally {
    setOwnHostSource(() => previous ?? '');
    act(() => panel?.dispose());
    main.remove();
    sidebar.remove();
    vi.unstubAllGlobals();
  }
});

test('the shared panel targets the selected child and releases its mount', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  let finishFile!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finishFile = resolve; })));
  const dialog = document.createElement('dialog');
  dialog.open = true;
  const main = document.createElement('main');
  const sidebar = document.createElement('aside');
  sidebar.id = 'sidebar';
  const opener = document.createElement('button');
  const slot = document.createElement('div');
  dialog.append(opener, slot);
  document.body.append(main, sidebar, dialog);
  const request = vi.fn(async () => ({}));
  const useText = vi.fn();
  const noop = () => {};
  let panel!: ReturnType<typeof mountConversationSideTools>;
  try {
    act(() => {
      panel = mountConversationSideTools({
        createRoot, mountLinkStatus: host => mountLinkStatus(createRoot(document.createDocumentFragment()), host),
        request, currentSession: () => 'main', workingDirectory: () => '/work',
        getContext: element => ({ sessionId: element === opener ? 'child' : 'main' }),
        knownSession: () => true, useFile: vi.fn(), useText, jump: vi.fn(),
        showMenu: noop, notify: noop, getCapabilities: () => null, onLayout: noop,
        onMotion: noop, osActions: () => false, canUse: () => true, worktrees: {},
        browserOptions: { chrome: {}, unify: {} }, gitOptions: {},
      });
    });
    const disposeChild = panel.mountChild({ sessionId: 'child', dialog, slot, opener });
    panel.onEvent({ type: 'tab:info', sessionId: 'child', reset: true, tabs: [{ targetId: 'new-tab' }] });
    expect(panel.tabsOf('child')).toEqual([{ targetId: 'new-tab' }]);
    expect(request).not.toHaveBeenCalled();
    await panel.handlePageRequest({ type: 'use-text', text: 'child text' }, { sessionId: 'child' });
    await panel.handlePageRequest({ type: 'use-text', text: 'foreign text' }, { sessionId: 'main' });
    expect(useText.mock.calls).toEqual([['child text', 'child']]);
    expect(document.querySelectorAll('#filePreview')).toHaveLength(1);
    await act(async () => { await panel.openFile({ path: '/work/note.md' }, opener); });
    expect(slot.querySelector('#filePreview')).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'filePreview.loading' })).toBeTruthy();
    await act(async () => { finishFile(new Response(JSON.stringify({ error: { message: 'File is unavailable' } }), { status: 404 })); });
    expect(screen.getByRole('heading', { name: 'filePreview.error.open' })).toBeTruthy();
    expect(screen.getByText('File is unavailable')).toBeTruthy();
    await act(async () => {
      opener.dispatchEvent(new CustomEvent('pleiad-visualize-browser', {
        bubbles: true, detail: { title: 'Saved chart', content: '<p>Chart from history</p>' },
      }));
    });
    const frame = screen.getByTitle<HTMLIFrameElement>('Saved chart');
    expect(slot.contains(frame)).toBe(true);
    expect(frame.classList.contains('visualize-fill')).toBe(true);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame.srcdoc).toContain('<p>Chart from history</p>');
    act(() => disposeChild());
    expect(slot.querySelector('#filePreview')).toBeNull();
    expect(frame.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
    await expect(panel.handlePageRequest({ type: 'use-text', text: 'closed' }, { sessionId: 'child' })).resolves.toBe(false);
  } finally {
    act(() => panel?.dispose());
    dialog.remove();
    main.remove();
    sidebar.remove();
    vi.unstubAllGlobals();
  }
  expect(document.querySelector('#filePreview')).toBeNull();
  expect(panel.handlePageRequest({ type: 'use-text', text: 'disposed' }, { sessionId: 'main' })).toBe(false);
});

test('shared side panel actions still work when the panel changes mode', () => {
  const close = vi.fn(), reload = vi.fn(), view = vi.fn(), widen = vi.fn(), reloadGit = vi.fn();
  const noop = () => {};
  const branch = document.createElement('strong');
  branch.textContent = 'main';
  const pane = <FilePreviewPane translate={key => key} layout={{
    kind: 'File', views: true, toolbarVisible: true, treeVisible: true, footerVisible: true, browser: false,
  }} text={{ title: branch, subtitle: 'D:/dev/pleiad', note: '200 × 100', status: '12:40 に取得', statusTitle: '2026-12-04 12:40', reloadTitle: '12:40' }} actions={{
    toggleTree: noop, more: noop, widen, close, view, location: noop, reload, reloadGit,
    copyPath: noop, locate: noop, collapse: noop, reveal: noop, use: noop,
  }} />;
  const { container, rerender } = render(pane);
  expect(screen.getByRole('heading').querySelector('strong')).toBe(branch);
  expect(screen.getByText('D:/dev/pleiad').hidden).toBe(false);
  expect(screen.getByText('200 × 100').hidden).toBe(false);
  expect(screen.getByText('12:40 に取得').title).toBe('2026-12-04 12:40');
  const closeButton = container.querySelector('[data-file-control="close"]')!;
  const widenButton = container.querySelector('[data-file-control="wide"]')!;
  const reloadButton = container.querySelector('[data-file-control="reload"]')!;
  const reloadGitButton = container.querySelector('[data-file-control="reloadGit"]')!;
  const headerActions = container.querySelector('.file-preview-actions')!;
  const toolbarActions = container.querySelector('.file-preview-tools')!;
  headerActions.replaceChildren(reloadGitButton, widenButton, closeButton);
  toolbarActions.replaceChildren(reloadButton);
  fireEvent.click(screen.getByRole('button', { name: 'filePreview.close' }));
  fireEvent.click(screen.getByRole('button', { name: 'filePreview.reload' }));
  const gitAction = screen.getByRole('button', { name: 'git.reload' });
  expect(gitAction.title).toBe('12:40');
  fireEvent.click(gitAction);
  expect(reloadGit).toHaveBeenCalledOnce();
  toolbarActions.replaceChildren();
  fireEvent.click(screen.getByRole('button', { name: 'filePreview.original' }));
  const browserContent = container.querySelector<HTMLElement>('.file-preview-browser-content')!;
  const frame = browserContent.appendChild(document.createElement('iframe'));
  rerender(<FilePreviewPane {...pane.props} size={{ expanded: true, narrow: true }} text={{ title: 'Browser' }} layout={{
    kind: '', views: false, toolbarVisible: false, treeVisible: false, footerVisible: false, browser: true,
  }} />);
  expect(browserContent.hidden).toBe(false);
  expect(browserContent.firstChild).toBe(frame);
  expect(screen.getByRole('heading', { name: 'Browser' }).hidden).toBe(false);
  expect(branch.isConnected).toBe(false);
  expect(screen.queryByText('200 × 100')).toBeNull();
  expect(screen.getByRole('button', { name: 'filePreview.backToChat' })).toBe(closeButton);
  expect(screen.getByRole('button', { name: 'filePreview.besideChat' })).toBe(widenButton);
  fireEvent.click(widenButton);
  expect(widen).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'filePreview.original' })).toBeNull();
  expect(close).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledOnce();
  expect(view).toHaveBeenCalledWith(true);
  expect(screen.queryByRole('button', { name: 'filePreview.reload' })).toBeNull();
});

test('Git change rows keep paths and commit metadata as text and preserve the row key', () => {
  const text = '"><img src=x>.js';
  const { container } = render(<GitChangeBox tree message="" translate={key => key}
    commit={{ author: text, date: '2026-11-30', fullDate: '2026-11-30', relative: 'today', short: 'abcd', parents: '', here: false }}
    items={[{ kind: 'folder', id: 'a', label: 'src', level: 0, open: true, children: [
      { kind: 'file', level: 1, showDirectory: false, file: { name: text, label: text, key: 'group:0', type: 'JS', directory: 'src', state: 'M', stateTitle: 'modified', added: 1, removed: 0 } },
    ] }]} />);
  expect(container.querySelector('img')).toBeNull();
  const row = screen.getByRole('treeitem', { name: text });
  expect(row.textContent).toContain(text);
  expect(row.getAttribute('aria-level')).toBe('2');
  expect(row.getAttribute('data-key')).toBe('group:0');
});

test('Git commit graph draws the working tree and displays ref names as text', () => {
  const hostile = '\"><img src=x>';
  const layout = layoutGraph([{ hash: 'head', parents: [] }], { withWorktree: true, headHash: 'head' });
  const { container } = render(<GitCommitGraph layout={layout} opened={WT_KEY} clean={false} failed={false} loading={false} loadMore={null}
    rows={[{ key: WT_KEY, subject: 'Working tree', label: 'One change', count: 1 },
      { key: 'head', subject: hostile, label: hostile, head: true, refs: [refModel({ kind: 'head', name: hostile })] }]}
    translate={key => key} />);
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('.headc .rn')?.textContent).toBe(hostile);
  expect(container.querySelector('.wt .e')?.getAttribute('stroke-dasharray')).toBe('3 3');
  expect(screen.getByRole('button', { name: 'One change' }).getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('#ins-1')?.hasAttribute('inert')).toBe(true);
});

test('Git panel tabs preserve their button and focus as change counts arrive', () => {
  const hostile = '"><img src=x>';
  const { container, rerender } = render(<GitBranch label={hostile} git linked="Worktree"
    counts={[{ text: '↑2', title: hostile }]} />);
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('.bn span')?.textContent).toBe(hostile);
  expect(container.querySelector('.meta [title]')?.getAttribute('title')).toBe(hostile);
  const tabs = [{ id: 'changes' as const, label: 'Graph', name: 'Graph' },
    { id: 'worktrees' as const, label: 'Worktree', name: 'Worktree' }];
  const select = vi.fn();
  rerender(<GitTabs selected="changes" tabs={tabs} onSelect={select} />);
  const graph = screen.getByRole('tab', { name: 'Graph' });
  graph.focus();
  fireEvent.click(graph);
  expect(select).toHaveBeenLastCalledWith('changes');
  fireEvent.keyDown(graph, { key: 'ArrowRight' });
  expect(select).toHaveBeenLastCalledWith('worktrees', true);
  rerender(<GitTabs selected="changes" tabs={[{ ...tabs[0], name: 'Graph, 2 changes' }, tabs[1]]} onSelect={select} />);
  expect(screen.getByRole('tab', { name: 'Graph, 2 changes' })).toBe(graph);
  expect(document.activeElement).toBe(graph);
  render(<GitNotice text="Used in the conversation" />);
  expect(screen.getByRole('status').textContent).toBe('Used in the conversation');
});

test('the context budget measures the user instructions and the details show the Pleiad portion', () => {
  const parts = [{ id: 'browser', tokens: 1000 }];
  const amount = instructionAmount({ rows: [{ scope: 'user', tokens: 200 }], parts, budget: 400 });
  const retry = vi.fn();
  const { container } = render(<ContextAmount amount={amount} estimated unknown={false} status={{ text: 'Try again', retry }}
    parts={parts} expanded onExpand={() => {}} translate={key => key} number={String} />);
  expect((container.querySelector('.scx-limit') as HTMLElement).style.left).toBe('33.33%');
  expect(container.querySelector('.scx-over')).toBeNull();
  expect(screen.getByText('sessionContext.amount.part.browser')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'sessionContext.state.retry' }));
  expect(retry).toHaveBeenCalledOnce();
});

test('the context opens the settings for the visible conversation folder even after a failed refresh', () => {
  const openSettings = vi.fn(), retry = vi.fn();
  const cwd = '/workspace/folder';
  const { container } = render(<ContextPlace cwd={cwd} summary={{ text: 'Two changes', changed: true }}
    status={{ text: 'Could not read settings', error: true, retry }} openSettings={openSettings} translate={key => key} />);
  expect(container.querySelector('code')?.textContent).toBe(cwd);
  expect(container.querySelector('.s.chg')?.textContent).toBe('Two changes');
  fireEvent.click(screen.getByRole('button', { name: 'sessionContext.place.open' }));
  fireEvent.click(screen.getByRole('button', { name: 'sessionContext.state.retry' }));
  expect(openSettings).toHaveBeenCalledWith(cwd);
  expect(retry).toHaveBeenCalledOnce();
});

test('context findings retain their results on refresh and open the matching line', () => {
  const onOpen = vi.fn();
  const request = vi.fn();
  const retry = vi.fn();
  const { container } = render(<ContextAmount amount={instructionAmount({ rows: [], parts: [], budget: 400 })}
    estimated={false} unknown={false} status={null} parts={[]} expanded={false} onExpand={() => {}} translate={key => key} number={String}
    findings={{ known: true, count: 1, more: 0, status: { text: 'Offline', error: true, retry }, duplicates: [], expanded: true, onExpand: () => {}, onOpen,
      missing: [{ path: '/instructions.md', displayPath: '/instructions.md', label: 'Open instructions on line 8', scope: 'Folder', line: 8, target: 'missing.txt', hint: 'Missing file' }] }}
    review={{ urged: true, disabled: true, error: 'Request failed', request }} />);
  expect(container.querySelector('details.scx-issues')?.hasAttribute('open')).toBe(true);
  expect(screen.getByText('missing.txt')).toBeTruthy();
  const open = screen.getByRole('button', { name: 'Open instructions on line 8' });
  fireEvent.click(open);
  expect(onOpen).toHaveBeenCalledWith('/instructions.md', 8, open);
  fireEvent.click(screen.getByRole('button', { name: 'sessionContext.state.retry' }));
  expect(retry).toHaveBeenCalledOnce();
  expect(screen.getByRole('alert').textContent).toBe('Request failed');
  fireEvent.click(screen.getByRole('button', { name: 'sessionContext.review.ask' }));
  expect(request).not.toHaveBeenCalled();
});

test('a file tree menu click does not activate the native tree row', () => {
  const row = document.createElement('div');
  const onMenu = vi.fn();
  const onSelect = vi.fn();
  row.onclick = onSelect;
  const present = createFileTreePresentation(createRoot);
  present([{ row, key: '/a.txt', props: { name: 'a.txt', directory: false, menuLabel: 'File actions', browser: true, onMenu } }]);
  fireEvent.click(row.querySelector('button')!);
  expect(onMenu).toHaveBeenCalledWith(0, 0);
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(row.querySelector('.nm')!);
  expect(onSelect).toHaveBeenCalledOnce();
  present([]);
});

test('keeps the browser control button while switching between takeover and return', () => {
  const onPress = vi.fn();
  const props = { ai: true, label: 'AI is operating Chrome', action: 'Take over', busy: true, nudged: true, runPath: 'M 7 2', onPress };
  const view = render(<BrowserControlBadge {...props} />);
  const button = screen.getByRole('button', { name: 'Take over' });
  fireEvent.click(button);
  expect(onPress).not.toHaveBeenCalled();
  expect(button.classList.contains('nudge')).toBe(true);
  view.rerender(<BrowserControlBadge {...props} ai={false} action="Return to AI" busy={false} nudged={false} />);
  expect(screen.getByRole('button', { name: 'Return to AI' })).toBe(button);
  expect(button.classList.contains('nudge')).toBe(false);
  fireEvent.click(button);
  expect(onPress).toHaveBeenCalledOnce();
});

test('changing browser state keeps the current frame and embedded page mounted', () => {
  const props = { translate: (key: string) => key, onOperate: vi.fn(async () => {}) };
  const view = render(<ChromeSurface {...props} suspended canOperateHere loading />);
  const surface = screen.getByRole('img');
  const frame = surface.querySelector('.cp-frame');
  frame?.setAttribute('src', 'data:image/png;base64,AQ==');
  const page = document.createElement('iframe');
  surface.append(page);
  fireEvent.click(screen.getByRole('button', { name: 'browser.chromeWindow.operateHere' }));
  expect(props.onOperate).toHaveBeenCalledOnce();
  expect(view.container.querySelector('.cp-skeleton')?.hasAttribute('hidden')).toBe(false);

  view.rerender(<ChromeSurface {...props} localPage noWindow />);
  expect(surface.hasAttribute('role')).toBe(false);
  expect(surface.hasAttribute('hidden')).toBe(false);
  expect(surface.querySelector('.cp-frame')).toBe(frame);
  expect(frame?.getAttribute('src')).toBe('data:image/png;base64,AQ==');
  expect(page.parentElement).toBe(surface);
  expect(view.container.querySelector('.cp-skeleton')?.hasAttribute('hidden')).toBe(true);
});

test('opens directory entries through the caller and keeps a source line selected', () => {
  const onOpen = vi.fn();
  const onMenu = vi.fn();
  const view = render(<FilePreviewContent file={{ kind: 'directory', name: 'src', path: '/src', items: [
    { kind: 'file', name: 'index.js', path: '/src/index.js', size: 3 },
  ] }} onOpen={onOpen} onMenu={onMenu} />);
  const entry = screen.getByRole('button', { name: /index.js/ });
  fireEvent.click(entry);
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: '/src/index.js' }), expect.any(HTMLElement));
  fireEvent.contextMenu(entry, { clientX: 15, clientY: 20 });
  expect(onMenu).toHaveBeenCalledWith(expect.objectContaining({ path: '/src/index.js' }), 15, 20, entry);
  view.rerender(<FilePreviewContent file={{ kind: 'text', name: 'index.js', path: '/src/index.js', text: 'one\ntwo' }} line={2} />);
  expect(view.container.querySelector('.file-preview-line.on')?.textContent).toBe('2two');
});

test('zooms an image and resets the zoom on another image', () => {
  const file = { kind: 'image', name: 'a.png', path: '/a.png', mime: 'image/png', data: '' };
  const view = render(<FilePreviewContent file={file} />);
  fireEvent.click(screen.getByText('＋'));
  expect(screen.getByText('125%')).toBeTruthy();
  view.rerender(<FilePreviewContent file={{ ...file, name: 'b.png', path: '/b.png' }} />);
  expect(screen.getByText('100%')).toBeTruthy();
});

test('PDF page and zoom controls preserve the drawing canvas while text arrives', () => {
  const canvasRef = vi.fn();
  const onPage = vi.fn();
  const onZoom = vi.fn();
  const props = { page: 1, pages: 2, name: 'report.pdf', translate: (key: string) => key, canvasRef, onPage, onZoom };
  const view = render(<PdfPreview {...props} />);
  const canvas = screen.getByRole('img');
  expect(canvasRef).toHaveBeenCalledWith(canvas);
  fireEvent.click(screen.getByRole('button', { name: 'filePreview.pdf.prev' }));
  expect(onPage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'filePreview.pdf.next' }));
  expect(onPage).toHaveBeenCalledWith(1);
  fireEvent.click(screen.getByRole('button', { name: 'filePreview.pdf.zoomIn' }));
  expect(onZoom).toHaveBeenCalledWith(0.25);
  view.rerender(<PdfPreview {...props} text="Text on the first page" />);
  expect(screen.getByRole('img')).toBe(canvas);
  expect(screen.getByText('Text on the first page')).toBeTruthy();
});

test('opens hidden Git lines and reports a failed diff', () => {
  const diff = { after: ['context', 'new'], hunks: [
    { oldStart: 2, newStart: 2, oldCount: 1, newCount: 1, lines: [{ t: '-', s: 'old' }, { t: '+', s: 'new' }] },
  ] };
  const view = render(<GitDiffContent diff={diff} />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText('context')).toBeTruthy();
  view.rerender(<GitDiffContent diff={diff} failed />);
  expect(screen.queryByText('new')).toBeNull();
  expect(screen.getByRole('alert')).toBeTruthy();
});

test('the Git toolbar keeps navigation and fixed wrapping consistent with the active view', () => {
  const onAction = vi.fn();
  const props = { file: { name: 'a.js', directory: 'src', type: 'JS', state: 'M', stateTitle: 'Modified', added: 1, removed: 0 },
    index: 0, total: 2, currentChange: -1, narrow: false, wide: true, onAction };
  const view = render(<GitDiffView {...props} mode="side" wrap />);
  fireEvent.click(screen.getByRole('button', { name: 'git.prevFile' }));
  fireEvent.click(screen.getByRole('button', { name: 'git.wrap' }));
  expect(onAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'git.nextFile' }));
  expect(onAction).toHaveBeenLastCalledWith('nf');
  view.rerender(<GitDiffView {...props} mode="inline" />);
  fireEvent.click(screen.getByRole('button', { name: 'git.wrap' }));
  expect(onAction).toHaveBeenLastCalledWith('wrap');
});

test('the worktree list preserves its row while a keep operation reports success or failure', () => {
  const onToggle = vi.fn();
  const keep = vi.fn(async () => {});
  const props = { failed: false, partial: false, onToggle, translate: (key: string) => key };
  const row = { path: '/work/repo/task', shortPath: 'repo/task', branch: 'task', badge: '', badgeClass: '', summary: '', date: '', open: false };
  const view = render(<WorktreeList {...props} rows={[row]} />);
  const button = screen.getByRole('button', { name: /task/ });
  fireEvent.click(button);
  expect(onToggle).toHaveBeenCalledWith(row.path);
  view.rerender(<WorktreeList {...props} rows={[{ ...row, open: true, actions: { kind: 'ready', message: '', busy: false, keep } }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'worktree.left.keep' }));
  expect(keep).toHaveBeenCalledOnce();
  view.rerender(<WorktreeList {...props} rows={[{ ...row, open: true, actions: { kind: 'ready', message: 'Keep rejected', busy: false, keep } }]} />);
  expect(screen.getByRole('alert').textContent).toBe('Keep rejected');
  view.rerender(<WorktreeList {...props} rows={[{ ...row, open: true, actions: { kind: 'kept', message: 'Kept', busy: false } }]} />);
  expect(screen.getByRole('status').textContent).toBe('Kept');
  expect(screen.getByRole('button', { name: /task/ })).toBe(button);
});

test('the worktree list shows the removal reason and retry action with the existing quiet button', () => {
  const retry = vi.fn(async () => {});
  const props = { failed: false, partial: false, onToggle: vi.fn(), translate: (key: string) => key };
  const row = { path: '/work/repo/task', shortPath: 'repo/task', branch: 'task', badge: '', badgeClass: '', summary: '', date: '', open: true,
    actions: { kind: 'idle', message: '', busy: false, reason: 'worktree.left.reason.links', canRetry: true, retry, keep: vi.fn(async () => {}) } };
  render(<WorktreeList {...props} rows={[row]} />);
  expect(screen.getByText('worktree.left.reason.links')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'worktree.left.retry' }));
  expect(retry).toHaveBeenCalledOnce();
});

test('the enlarged image opens in the shared preview with the file actions in its menu', async () => {
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const callbacks = { onClose: vi.fn(), openPreview: vi.fn(), reveal: vi.fn(), openDefault: vi.fn() };
  const more = () => fireEvent.click(screen.getByRole('button', { name: 'preview.more' }));
  try {
    const view = render(<ImageLightbox src="data:image/png;base64," caption="figure.png" path="/work/figure.png" scope="s1"
      defaultAppAllowed={async () => true} {...callbacks} />);
    await act(async () => {});
    const dialog = screen.getByRole('dialog', { name: 'figure.png' });
    expect(within(dialog).getByRole('img', { name: 'figure.png' })).toBeTruthy();
    // 保存は頭に出す（元のファイルの保存先が無いので、描いた画像を保存する「画像として保存」）
    expect(within(dialog).getByRole('button', { name: 'preview.menu.saveImage' })).toBeTruthy();
    more();
    const items = screen.getAllByRole('menuitem').map(item => item.textContent ?? '');
    for (const key of ['preview.menu.copyFile', 'files.menu.copyPath']) {
      expect(items.some(text => text.includes(key))).toBe(true);
    }
    fireEvent.click(screen.getByRole('menuitem', { name: 'files.menu.revealFile' }));
    more();
    fireEvent.click(screen.getByRole('menuitem', { name: 'files.menu.openDefault' }));
    expect(callbacks.reveal).toHaveBeenCalledOnce();
    expect(callbacks.openDefault).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole('button', { name: 'preview.win.panel' }));
    expect(callbacks.openPreview).toHaveBeenCalledOnce();
    expect(callbacks.onClose).toHaveBeenCalledOnce();
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(callbacks.onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(within(dialog).getByRole('button', { name: 'filePreview.close' }));
    expect(callbacks.onClose).toHaveBeenCalledTimes(3);
    view.unmount();
  } finally {
    cleanup();
    vi.unstubAllGlobals();
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
  }
});
