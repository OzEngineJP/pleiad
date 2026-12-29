// @vitest-environment jsdom
// ページへのリンクのカード（web/ui/history/MessageRefs.tsx）と、ページの頭の「会話に戻る」（web/ui/workspace-pages/BackToChat.tsx）。
// カードは画面に映ってから読み（覚えている中身は待たずに出す）。カードは引用（押しても開かない。開くのはすぐ上の青いリンクの行）。
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { configureMessageRefs, getReturn, setReturn } from '../../web/message-refs.mjs';
import { fillPost } from '../../web/channels/post.mjs';
import { renderAssistantMarkdown } from '../../web/render.mjs';
import { setupRefPreview } from '../../web/composer/ref-preview.mjs';
import { setupLinkMenu } from '../../web/link-menu.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { openExternalLink } from '../../web/link-open.mjs';
import { presentPagePreview, registerMessageRefs } from '../../web/ui/history/MessageRefs';
import { BackToChat } from '../../web/ui/workspace-pages/BackToChat';

vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));
vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string, data?: { channel?: string }) => data?.channel ?? key,
}));
vi.mock('../../web/link-open.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  openExternalLink: vi.fn(),
}));

/** 画面に映ったかを見る口。show() で、見ている要素をすべて「映った」にする */
const watching = new Set<FakeObserver>();
class FakeObserver {
  targets: Element[] = [];
  constructor(private readonly callback: IntersectionObserverCallback) { watching.add(this); }
  observe(target: Element) { this.targets.push(target); }
  unobserve() {}
  disconnect() { this.targets = []; watching.delete(this); }
  takeRecords() { return []; }
  fire() {
    const entries = this.targets.map((target) => ({ target, isIntersecting: true }) as unknown as IntersectionObserverEntry);
    if (entries.length) this.callback(entries, this as unknown as IntersectionObserver);
  }
}
const show = () => act(() => { for (const observer of [...watching]) observer.fire(); });

const text = (s: string) => ({ type: 'text', text: s });
const PAGE = {
  id: 'pg-1', title: '設計メモ', kind: 'page',
  blocks: [
    { type: 'heading', attrs: { level: 1 }, content: [text('目的')] },
    { type: 'paragraph', content: [text('本文の一行目')] },
    { type: 'image', attrs: { attachmentId: 'img-1' } },
  ],
  references: { attachments: { 'img-1': { mediaType: 'image/png', size: 100 } } },
};
const IMAGE_PAGE = {
  id: 'pg-images', title: '画像のあるページ', kind: 'page',
  blocks: [
    { type: 'paragraph', content: [text('画像の前')] },
    { type: 'image', attrs: { attachmentId: 'img-1' } },
    { type: 'paragraph', content: [text('画像の間')] },
    { type: 'image', attrs: { attachmentId: 'img-2' } },
    { type: 'paragraph', content: [text('画像の後')] },
    { type: 'image', attrs: { attachmentId: 'img-3' } },
  ],
  references: { attachments: {
    'img-1': { mediaType: 'image/png', size: 100 },
    'img-2': { mediaType: 'image/png', size: 100 },
    'img-3': { mediaType: 'image/png', size: 100 },
  } },
};
const CHECKS = {
  id: 'pg-checks', title: 'やること', kind: 'page',
  blocks: [
    { type: 'checklistItem', attrs: { checked: true }, content: [text('済んだもの')] },
    { type: 'checklistItem', attrs: { checked: false }, content: [text('これから')] },
  ],
  references: {},
};
const WITH_LINK = {
  id: 'pg-link', title: 'リンクのあるページ', kind: 'page',
  blocks: [
    { type: 'paragraph', content: [text('頭の段')] },
    { type: 'paragraph', content: [{ type: 'text', text: '詳細', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] }] },
    { type: 'paragraph', content: [text('3 行目')] },
    { type: 'paragraph', content: [text('4 行目')] },
    { type: 'paragraph', content: [text('5 行目')] },
    { type: 'paragraph', content: [text('6 行目')] },
  ],
  references: {},
};
/** 自分のホストの実 ID（hello で分かる。別名 'local' は無い） */
const OWN = 'ownhostownhostownhoqgp5zic';
const OTHER = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const postUrl = () => location.origin + '/#pleiad/channels/channel/ch/th?msg=p';

test('手元の一覧で、投稿と引用本文のリンクはそれぞれの掲載元で名前・引用・移動先を決める', async () => {
  configure({ invokeOn: async (id: string, op: string, args: { channelId: string }) => {
    const name = id === OWN ? '手元' : '別端末';
    if (op === 'channels.get') return { name: name + args.channelId, kind: 'channel' };
    if (op === 'channels.read') return { posts: [{ id: 'p', author: { kind: 'human' }, at: 1,
      text: name + '本文 ' + location.origin + '/#pleiad/channels/channel/inner' }] };
    return {};
  } });
  const menu = vi.fn();
  onTestFinished(setupLinkMenu({ showMenu: menu, mountStatus: vi.fn(), statusLine: () => false }));
  for (const [id, name, kind] of [[OTHER, '別端末', 'bot'], [OWN, '手元', 'human'], [OTHER, '別端末', 'human']]) {
    const row = document.createElement('div');
    act(() => {
      document.body.append(row);
      fillPost(row, { id: 'row', channelId: 'ch', author: { kind, botId: 'b' }, text: postUrl(), at: 1, mentions: [], reactions: [] }, {
        host: { viewHostId: () => id, state: { backends: [], sessions: [] }, renderAssistantMarkdown },
        bots: new Map([['b', { name: 'Owl' }]]), actions: { react() {}, quick() {}, openThread() {}, menu() {} },
      });
    });
    show();
    await vi.waitFor(() => expect(row.querySelector('msg-ref-card')?.textContent).toContain(name + '本文'));
    show();
    await vi.waitFor(() => expect(row.querySelector('msg-ref-card msg-ref-name')?.textContent).toContain(name + 'inner'));
    const anchor = row.querySelector('a.md-link')!;
    expect(anchor.textContent).toContain(name + 'ch');
    fireEvent.click(anchor);
    expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: id, postId: 'p' }));
    fireEvent.contextMenu(anchor);
    menu.mock.calls.at(-1)![2][0].onClick();
    expect(openExternalLink).toHaveBeenLastCalledWith(postUrl().replace('/#', '/?host=' + id + '#'));
  }
});

test.each([['pg-missing', 'chat.refs.pageNotFound'], ['pg-deny', 'chat.refs.pageNoAccess'], ['pg-flaky', 'app.noReply']])(
  '読み込み中の表示と失敗の理由を同じダイアログに出す %s', async (id, message) => {
    configure({ viewHost: () => ({ hostId: OTHER, sessionId: 'sess-b' }) });
    fireEvent.click(bodyLink('#pleiad/pages/' + id));
    const dialog = document.querySelector('.present-preview-dialog')!;
    expect(dialog?.querySelector('[aria-busy="true"]')).toBeTruthy();
    await screen.findByText(message);
    expect(dialog.textContent).toContain(message);
    fireEvent.keyDown(dialog, { key: 'Escape' });
  });

test('入力欄で手元の再検索の有無が違う札は別々に外せる', () => {
  configure({ viewHost: () => ({ hostId: OTHER, sessionId: null }) });
  const input = document.createElement('div');
  const row = document.createElement('div');
  const raw = postUrl().replace('/#', '/?host=' + OTHER + '#') + ' ' + postUrl();
  row.textContent = raw;
  input.append(row);
  document.body.append(input);
  Object.assign(input, { editor: { markdownRows: () => [{ row, raw }] } });
  act(() => setupRefPreview(input).sync());
  const cards = input.querySelectorAll<HTMLElement & { onRemove(): void }>('.md-ref-pv');
  expect(cards).toHaveLength(2);
  cards[1].onRemove();
  expect(row.textContent).toBe(raw.replace(postUrl(), '<' + postUrl() + '>'));
});

const refuse = (code: string) => Object.assign(new Error(code), { code });

let readPage: ReturnType<typeof vi.fn>;
let readAttachment: ReturnType<typeof vi.fn>;
let openPage: ReturnType<typeof vi.fn>;
let navigate: ReturnType<typeof vi.fn>;
const pageUrl = (id: string) => `${location.origin}/#pleiad/pages/${id}`;

function configure(extra: Record<string, unknown> = {}) {
  setOwnHostSource(() => OWN);
  readPage = vi.fn(async ({ pageId }: { pageId: string }) => {
    if (pageId === 'pg-1') return PAGE;
    if (pageId === 'pg-images') return IMAGE_PAGE;
    if (pageId === 'pg-checks') return CHECKS;
    if (pageId === 'pg-link') return WITH_LINK;
    if (pageId === 'pg-deny') throw refuse('FORBIDDEN');
    if (pageId === 'pg-flaky') throw refuse('RELAY_TIMEOUT');
    throw refuse('NOT_FOUND');
  });
  readAttachment = vi.fn(async ({ attachmentId }: { attachmentId: string }) => ({
    mediaType: 'image/png', bytes: attachmentId === 'img-2' ? 'aW1nMg' : attachmentId === 'img-3' ? 'aW1nMw' : 'iVBOR',
  }));
  openPage = vi.fn();
  navigate = vi.fn();
  configureMessageRefs({
    local: () => true, workspace: () => null, viewHost: () => ({ hostId: OWN, sessionId: null }), hostName: () => null,
    readPage, readAttachment, pageTarget: async (workspaceId: string | null) => ({ place: workspaceId ? 'plus' : 'pc', elsewhere: false }),
    openPage, navigate, viewAddress: (mark: { uuid: string | null }) => ({ sessionId: 'sess-1', uuid: mark.uuid }),
    ...extra,
  });
}

/** 発言の中にカード（か本文のリンクの札）を置く */
function place(tag: 'msg-ref-card' | 'msg-ref-name', href: string) {
  const message = document.createElement('div');
  message.dataset.uuid = 'u-from';
  const host = document.createElement(tag);
  host.dataset.href = href;
  message.append(host);
  act(() => { document.body.append(message); });
  return host;
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  registerMessageRefs(createRoot, (...args) => presentPagePreview(createRoot(document.createDocumentFragment()), ...args));
});
beforeEach(() => {
  configure();
  setReturn(null);
  vi.mocked(openExternalLink).mockClear();
});
afterEach(async () => {
  cleanup();
  await act(async () => { document.body.innerHTML = ''; await Promise.resolve(); });
  watching.clear();
});

test('ページのカードは画面に映るまで読まず、読み込み中も置き場所を先に出す', async () => {
  const host = place('msg-ref-card', pageUrl('pg-1'));
  expect(host.querySelector('.page-ref.ld')).not.toBeNull();
  expect(host.textContent).toContain('workspacePages.places.pc');
  expect(readPage).not.toHaveBeenCalled();

  show();
  expect(await screen.findByText('設計メモ')).toBeTruthy();
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(host.querySelector('.page-ref .ref-body h1')?.textContent).toBe('目的');
  expect(host.querySelector('.page-ref .ref-body p')?.textContent).toBe('本文の一行目');
  expect(host.querySelector<HTMLImageElement>('.ref-thumb')?.src).toBe('data:image/png;base64,iVBOR');
  expect(host.querySelector('.ref-time')).toBeNull();
});

test('たたんだ間は本文の画像を読まず、右の小さな画像だけを読む', async () => {
  place('msg-ref-card', pageUrl('pg-images'));
  show();
  await screen.findByText('画像のあるページ');

  expect(readAttachment).toHaveBeenCalledTimes(1);
  expect(readAttachment).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'img-1' }));
  expect(readAttachment).not.toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'img-2' }));
  expect(readAttachment).not.toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'img-3' }));
});

test('開くと本文の画像を読む', async () => {
  const host = place('msg-ref-card', pageUrl('pg-images'));
  show();
  await screen.findByText('画像のあるページ');
  expect(readAttachment).not.toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'img-2' }));

  readAttachment.mockClear();
  fireEvent.click(host.querySelector<HTMLElement>('.fold-btn')!);
  await vi.waitFor(() => expect(readAttachment).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'img-2' })));
  await vi.waitFor(() => expect(readAttachment).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'img-3' })));
  await vi.waitFor(() => expect(host.querySelector<HTMLImageElement>('.ref-inimg img[data-ref-image="img-2"]')?.src)
    .toBe('data:image/png;base64,aW1nMg'));
  await vi.waitFor(() => expect(host.querySelector<HTMLImageElement>('.ref-inimg img[data-ref-image="img-3"]')?.src)
    .toBe('data:image/png;base64,aW1nMw'));
});

test('覚えているページは、映るのを待たずにすぐ出す', async () => {
  place('msg-ref-card', pageUrl('pg-1'));
  show();
  await screen.findByText('設計メモ');
  watching.clear();

  const again = place('msg-ref-card', pageUrl('pg-1'));
  expect(again.querySelector('.page-ref .ref-name')?.textContent).toBe('設計メモ');
  expect(readPage).toHaveBeenCalledTimes(1);
});

test('カードは引用: 押しても Enter でも Ctrl・中ボタンでも開かず、畳んだ本文は inert にしない（字を選べる）', async () => {
  const host = place('msg-ref-card', pageUrl('pg-1'));
  show();
  await screen.findByText('設計メモ');
  const card = host.querySelector<HTMLElement>('.page-ref')!;
  expect(card.getAttribute('role')).toBeNull();
  expect(card.getAttribute('tabindex')).toBeNull();
  expect(card.dataset.link).toBeUndefined();

  fireEvent.click(card);
  fireEvent.click(card, { ctrlKey: true });
  fireEvent(card, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
  fireEvent.keyDown(card, { key: 'Enter' });
  expect(openPage).not.toHaveBeenCalled();
  expect(openExternalLink).not.toHaveBeenCalled();
  expect(getReturn()).toBeNull();

  // 畳んだ本文の字は選べる（inert にしない）
  const rest = host.querySelector<HTMLElement>('.ref-rest')!;
  expect((rest as unknown as { inert: boolean }).inert).toBe(false);
});

test('⌄ で開き、畳んだ中のリンクにフォーカスが来たら動きなしで開く', async () => {
  const host = place('msg-ref-card', pageUrl('pg-link'));
  show();
  await screen.findByText('リンクのあるページ');
  const fold = host.querySelector('.ref-text')!;
  const rest = host.querySelector('.ref-rest')!;
  expect(fold.classList.contains('expanded')).toBe(false);

  // 畳んだ中のリンクに Tab が止まった（focusin）→ 動きなしで開く
  const link = rest.querySelector('a')!;
  expect(link).not.toBeNull();
  fireEvent.focusIn(link);
  expect(fold.classList.contains('expanded')).toBe(true);

  // 一度畳み直して、⌄ でも開く
  const btn = host.querySelector<HTMLElement>('.fold-btn')!;
  expect(btn).not.toBeNull();
  fireEvent.click(btn);   // 開いている → 閉じる
  expect(fold.classList.contains('expanded')).toBe(false);
  fireEvent.click(btn);   // 開く
  expect(fold.classList.contains('expanded')).toBe(true);
  expect(btn.getAttribute('aria-expanded')).toBe('true');
});

test('ページのチェックの項目は、会話と同じ ✓ / ○ の印（.ck）で出す', async () => {
  const host = place('msg-ref-card', pageUrl('pg-checks'));
  show();
  await screen.findByText('やること');
  const list = host.querySelector('.ref-body ul.ck')!;
  expect(list).not.toBeNull();
  expect(list.querySelectorAll('li.done').length).toBe(1);
  expect(list.querySelectorAll('li.todo').length).toBe(1);
  expect(list.querySelectorAll('.mk').length).toBe(2);
  expect(list.textContent).toContain('済んだもの');
  expect(list.textContent).toContain('これから');
});

test('消えたページ・見る権限の無いページは札にし、読めなかったページはカードを出さない', async () => {
  const gone = place('msg-ref-card', pageUrl('pg-missing'));
  const deny = place('msg-ref-card', pageUrl('pg-deny'));
  const flaky = place('msg-ref-card', pageUrl('pg-flaky'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  show();
  expect(await screen.findByText('chat.refs.pageNotFound')).toBeTruthy();
  expect(await screen.findByText('chat.refs.pageNoAccess')).toBeTruthy();
  expect(gone.querySelector('.msg-ref.st.gone')).not.toBeNull();
  expect(deny.querySelector('.msg-ref.st')).not.toBeNull();
  await vi.waitFor(() => expect(flaky.childElementCount).toBe(0));

  fireEvent.click(gone.querySelector('.msg-ref')!);
  expect(openPage).not.toHaveBeenCalled();
});

test('ほかの PC の会話の中のページは、その PC から読み、見るだけ（押しても開かない）', async () => {
  configure({ viewHost: () => ({ hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', sessionId: 'sess-b' }), hostName: () => '家の PC' });
  const host = place('msg-ref-card', pageUrl('pg-1'));
  expect(host.textContent).toContain('家の PC');
  show();
  await screen.findByText('設計メモ');
  // どこに保存しているかは、その PC のホストが決める（こちらの保存先を送らない）
  expect(readPage).toHaveBeenCalledWith({ pageId: 'pg-1', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', sessionId: 'sess-b' });
  const card = host.querySelector<HTMLElement>('.page-ref')!;
  expect(card.getAttribute('role')).toBeNull();
  fireEvent.click(card);
  expect(openPage).not.toHaveBeenCalled();
  let finish!: (doc: typeof PAGE) => void;
  readPage.mockReturnValueOnce(new Promise<typeof PAGE>(resolve => { finish = resolve; }));
  const opener = bodyLink('#pleiad/pages/pg-1');
  opener.focus();
  fireEvent.click(opener);
  const dialog = document.querySelector('.present-preview-dialog')!;
  expect(dialog?.textContent).toContain('本文の一行目');
  await act(async () => { finish({ ...PAGE, title: '新しい題' }); });
  expect(dialog.textContent).toContain('新しい題');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(document.activeElement).toBe(opener);
});

test('ワークスペースの無いリンクは、今の個人の保存先から本文と画像を読み、札にもその置き場所を出す', async () => {
  const asked: (string | null)[] = [];
  configure({ pageTarget: async (workspaceId: string | null) => { asked.push(workspaceId); return { place: 'server', elsewhere: false }; } });
  const host = place('msg-ref-card', pageUrl('pg-1'));
  show();
  await screen.findByText('設計メモ');
  expect(asked[0]).toBeNull();
  expect(readPage).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'pg-1', place: 'server' }));
  expect(readAttachment).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'img-1', place: 'server' }));
  expect(host.textContent).toContain('dataLocation.place.server');
});

test('ページの画面が別のワークスペースを開いているときは、移らずに知らせる', async () => {
  configure({ pageTarget: async () => ({ place: 'plus', elsewhere: true }) });
  const host = place('msg-ref-card', `${location.origin}/?workspace=tenant-a#pleiad/pages/pg-1`);
  show();
  expect(await screen.findByText('chat.refs.pageElsewhere')).toBeTruthy();
  expect(readPage).not.toHaveBeenCalled();
  fireEvent.click(host.querySelector('.msg-ref.st.go')!);
  expect(openPage).not.toHaveBeenCalled();
  expect(getReturn()).toBeNull();
});

test('チームを開いているときに個人のページを押すと、個人へ切り替えてから開く（Plus の個人のページは、札が別のワークスペースでも開く）', async () => {
  for (const [place, elsewhere] of [['pc', false], ['plus', true]] as const) {
    const order: string[] = [];
    const enterPersonal = vi.fn(async () => { order.push('enter'); return true; });
    configure({ workspace: () => 'team-a', enterPersonal, pageTarget: async () => ({ place, elsewhere, personal: true }) });
    openPage.mockImplementation(() => { order.push('open'); });
    fireEvent.click(bodyLink('#pleiad/pages/pg-1'));
    await vi.waitFor(() => expect(order).toEqual(['enter', 'open']));
    expect(openPage).toHaveBeenCalledWith('pg-1', null);
    // 戻る先は前のワークスペースの会話なので、出さない
    expect(getReturn()).toBeNull();
    document.body.innerHTML = '';
  }
});

test('個人へ切り替えられなければ開かずに知らせ、チームのページは切り替えずに開く', async () => {
  const enterPersonal = vi.fn(async () => false);
  configure({ workspace: () => 'team-a', enterPersonal, pageTarget: async () => ({ place: 'pc', elsewhere: false, personal: true }) });
  fireEvent.click(bodyLink('#pleiad/pages/pg-1'));
  await vi.waitFor(() => expect(enterPersonal).toHaveBeenCalled());
  expect(openPage).not.toHaveBeenCalled();

  enterPersonal.mockClear();
  configure({ workspace: () => 'team-a', enterPersonal, pageTarget: async () => ({ place: 'plus', elsewhere: false, personal: false }) });
  fireEvent.click(bodyLink('#pleiad/pages/pg-1'));
  await vi.waitFor(() => expect(openPage).toHaveBeenCalledWith('pg-1', null));
  expect(enterPersonal).not.toHaveBeenCalled();
});

/** 発言の本文にリンクを置く */
function bodyLink(href: string) {
  const message = document.createElement('div');
  message.dataset.uuid = 'u-from';
  const link = document.createElement('a');
  link.className = 'md-link';
  link.setAttribute('href', href);
  link.textContent = 'メモ';
  message.append(link);
  document.body.append(message);
  return link;
}

test('本文のページのリンクは Ctrl で外のブラウザーで開き、ほかの PC の会話の中のものは外へも渡さない', () => {
  fireEvent.click(bodyLink('#pleiad/pages/pg-1'), { ctrlKey: true });
  expect(openExternalLink).toHaveBeenLastCalledWith(pageUrl('pg-1'));

  configure({ viewHost: () => ({ hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', sessionId: 'sess-b' }) });
  const remote = bodyLink('#pleiad/pages/pg-1');
  const ctrl = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
  remote.dispatchEvent(ctrl);
  remote.dispatchEvent(middle);
  expect(openExternalLink).toHaveBeenCalledTimes(1);
  expect(ctrl.defaultPrevented).toBe(true);
  expect(middle.defaultPrevented).toBe(true);
  const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  remote.dispatchEvent(plain);
  expect(plain.defaultPrevented).toBe(true);
  expect(openPage).not.toHaveBeenCalled();
});

test('本文のページのリンクの札は、映ってからページの題を出す', async () => {
  const name = place('msg-ref-name', pageUrl('pg-1'));
  expect(name.querySelector('.msg-link-name.ld')).not.toBeNull();
  expect(readPage).not.toHaveBeenCalled();
  show();
  await vi.waitFor(() => expect(name.querySelector('.msg-link-name')?.textContent).toBe('設計メモ'));
});

test('「会話に戻る」は戻る先があるときだけ出て、押すと元の発言へ読み位置ごと戻る。Alt+← ・マウスの戻るは画面全体の戻るに任せる', async () => {
  render(<BackToChat />);
  expect(screen.queryByText('app.backToChat')).toBeNull();
  fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true });
  expect(navigate).not.toHaveBeenCalled();

  const address = { sessionId: 'sess-1', uuid: 'u-from' };
  act(() => setReturn(address));
  fireEvent.click(screen.getByText('app.backToChat'));
  expect(navigate).toHaveBeenLastCalledWith({ ...address, restorePosition: true });
  expect(screen.queryByText('app.backToChat')).toBeNull();

  // Alt+← とマウスの戻るは画面全体の戻る（web/frame-nav-history.mjs）が履歴を 1 つ戻す。ここでも受けると 2 回戻る
  act(() => setReturn(address));
  fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true });
  fireEvent.mouseUp(document, { button: 3 });
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(getReturn()).toEqual(address);
});
