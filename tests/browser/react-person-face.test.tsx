// @vitest-environment jsdom
// 人の顔の部品（web/ui/parts/PersonFace.tsx）と、チャンネルの投稿の顔・名前（web/channels/post.mjs）。
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getSelfPerson, PersonFace, setSelfPerson } from '../../web/ui/parts/PersonFace';
import { AccountMenu } from '../../web/ui/frame/AccountMenu';
import type { AvatarActions, FrameState } from '../../web/ui/frame/types';

// post.mjs は束ねた入口（generated/react.mjs）から部品を読む。自分の置き場を試験と同じ 1 つにするため、顔の口だけ元のファイルに向ける
vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));
vi.mock('../../web/generated/react.mjs', async (importOriginal) => {
  const entry = await import('../../web/ui/entry');
  return { ...await importOriginal<Record<string, unknown>>(), personFace: entry.personFace, getSelfPerson: entry.getSelfPerson };
});
const { authorInfo, fillPost, requesterLabel, mentionName } = await import('../../web/channels/post.mjs');
const { t } = await import('../../web/i18n.mjs');
const { personFace: mountPersonFace } = await import('../../web/ui/entry');

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  act(() => setSelfPerson({}));
});

const url = (uid: string, version: number) => `/plus-avatar/${uid}?v=${version}`;

test('PersonFace の 4 つの見え方: 画像なし・読み込み中・読めた・読めなかった（いつも 1 字を描き、壊れた画像は出さない）', () => {
  // 画像なし（ほかの人で版が null）
  const none = render(<PersonFace uid="u2" name="花子" avatarVersion={null} className="post-av you" />);
  expect(none.container.querySelector('.account-face.post-av.you')?.textContent).toBe('花');
  expect(none.container.querySelector('img')).toBeNull();
  none.unmount();

  act(() => setSelfPerson({ uid: 'u1', name: 'Taro', url }));
  // 読み込み中: 1 字のまま、画像は見せない（data-pending）
  const { container } = render(<PersonFace uid="u2" name="花子" avatarVersion={4} className="post-av you" />);
  const face = container.querySelector('.account-face')!;
  expect(face.textContent).toBe('花');
  const img = face.querySelector('img')!;
  expect(img.getAttribute('src')).toBe('/plus-avatar/u2?v=4');
  expect(img.hasAttribute('data-pending')).toBe(true);
  // 読めた: 1 字の上に重ねる
  fireEvent.load(img);
  expect(face.querySelector('img')!.hasAttribute('data-pending')).toBe(false);
  cleanup();
  // 読めなかった: 1 字のまま
  const failed = render(<PersonFace uid="u3" name="次郎" avatarVersion={1} className="post-av you" />);
  fireEvent.error(failed.container.querySelector('img')!);
  expect(failed.container.querySelector('img')).toBeNull();
  expect(failed.container.textContent).toBe('次');
});

test('uid の無い顔・自分の uid の顔は、自分（ホストのオーナー）の名前と画像になり、自分が替わると描き直す', () => {
  const { container } = render(<><PersonFace className="a" /><PersonFace uid="u1" className="b" /></>);
  expect(container.querySelector('.a')!.textContent).toBe('?');
  act(() => setSelfPerson({ uid: 'u1', name: 'Taro', src: '/plus-avatar/u1?v=2', url }));
  for (const cls of ['.a', '.b']) {
    expect(container.querySelector(cls)!.textContent).toBe('T');
    expect(container.querySelector(`${cls} img`)!.getAttribute('src')).toBe('/plus-avatar/u1?v=2');
  }
});

test('src を渡した顔（自分の顔の今の 3 か所）は、渡した物だけを使う（undefined なら画像なし）', () => {
  act(() => setSelfPerson({ uid: 'u1', name: 'Taro', src: '/plus-avatar/u1?v=2', url }));
  const { container } = render(<PersonFace name="Taro" src={undefined} className="side-av" />);
  expect(container.querySelector('img')).toBeNull();
});

test('AccountMenu がログイン中の自分（表示名・uid・画像）を載せる。ログアウトで空に戻す', () => {
  const plus: FrameState['plus'] = { available: true, connected: true, email: 'test@example.invalid', displayName: '梅子', operator: false, uid: 'u1', avatarVersion: 5 };
  const actions: AvatarActions = { url, set: vi.fn(async () => {}), google: vi.fn(async () => {}), remove: vi.fn(async () => {}) };
  const view = render(<AccountMenu plus={plus} translate={(key: string) => key} onNavigate={vi.fn()} onExternal={vi.fn()} signOut={vi.fn()} avatar={actions} />);
  expect(getSelfPerson()).toMatchObject({ uid: 'u1', name: '梅子', src: '/plus-avatar/u1?v=5' });
  view.rerender(<AccountMenu plus={{ ...plus, connected: false }} translate={(key: string) => key} onNavigate={vi.fn()} onExternal={vi.fn()} signOut={vi.fn()} avatar={actions} />);
  expect(getSelfPerson()).toEqual({});
});

test('mjs の口: 前の器を渡すと同じ根で描き直し（読んだ画像を捨てない）、自分が替わると画面にある顔を描き直す', () => {
  act(() => setSelfPerson({ uid: 'u1', name: 'Taro', src: '/a?v=1', url }));
  const first = mountPersonFace({ className: 'post-av you' });
  document.body.append(first);
  fireEvent.load(first.querySelector('img')!);
  const again = mountPersonFace({ className: 'post-av you' }, first);
  expect(again).toBe(first);
  expect(first.querySelector('img')!.hasAttribute('data-pending')).toBe(false);
  act(() => setSelfPerson({ uid: 'u1', name: 'Hanako', src: '/a?v=2', url }));
  expect(first.querySelector('.account-face')!.firstChild!.textContent).toBe('H');
  // 新しい版が読めるまで前の画像を出しておく
  expect([...first.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(['/a?v=1', '/a?v=2']);
});

const ctx = (extra: Record<string, unknown> = {}) => ({
  host: { state: { backends: [], sessions: [] }, renderAssistantMarkdown: (text: string) => `<p>${text}</p>` },
  bots: new Map([['b_owl', { name: 'Owl', icon: '🦉', color: 'blue' }]]),
  actions: { react() {}, quick() {}, openThread() {}, menu() {} },
  ...extra,
});
const post = (author: object, id = 'p_1') => ({ id, channelId: 'c_1', author, text: 'こんにちは', at: Date.now(), mentions: [], reactions: {} });
const paint = (p: object, c = ctx(), row = document.createElement('div')) => {
  document.body.append(row);
  fillPost(row, p, c);
  return row;
};

test('投稿: uid の無い人の投稿は、ログインしていなければ今までどおり「あなた」と 1 字', () => {
  const row = paint(post({ kind: 'human' }));
  expect(row.querySelector('.post-name')!.textContent).toBe(authorInfo({ kind: 'human' }, ctx()).name);
  const face = row.querySelector('.post-av')!;
  expect(face.classList.contains('you')).toBe(true);
  expect(face.textContent).toBe([...authorInfo({ kind: 'human' }, ctx()).name][0].toUpperCase());
  expect(face.querySelector('img')).toBeNull();
  expect(row.classList.contains('mine')).toBe(true);
});

test('投稿: uid の無い投稿・自分の uid の投稿は、ログイン中の自分の名前と画像', () => {
  act(() => setSelfPerson({ uid: 'u1', name: '梅子', src: '/plus-avatar/u1?v=2', url }));
  for (const author of [{ kind: 'human' }, { kind: 'human', uid: 'u1' }]) {
    const row = paint(post(author));
    expect(row.querySelector('.post-name')!.textContent).toBe('梅子');
    expect(row.querySelector('.post-av.you')!.textContent).toBe('梅');
    expect(row.querySelector('.post-av img')!.getAttribute('src')).toBe('/plus-avatar/u1?v=2');
    expect(row.classList.contains('mine')).toBe(true);
  }
});

test('投稿: ほかの人の uid は名簿（ctx.person）の名前と画像。名簿に無ければ「メンバー」と 1 字', () => {
  act(() => setSelfPerson({ uid: 'u1', name: '梅子', src: '/plus-avatar/u1?v=2', url }));
  const known = paint(post({ kind: 'human', uid: 'u2' }), ctx({ person: (uid: string) => (uid === 'u2' ? { name: '竹子', avatarVersion: 7 } : null) }));
  expect(known.querySelector('.post-name')!.textContent).toBe('竹子');
  expect(known.querySelector('.post-av img')!.getAttribute('src')).toBe('/plus-avatar/u2?v=7');
  expect(known.classList.contains('mine')).toBe(false);
  const unknown = paint(post({ kind: 'human', uid: 'u9' }));
  expect(unknown.querySelector('.post-name')!.textContent).toBe(authorInfo({ kind: 'human', uid: 'u9' }, ctx()).name);
  expect(unknown.querySelector('.post-name')!.textContent).not.toBe('梅子');
  expect(unknown.querySelector('.post-av img')).toBeNull();
});

test('投稿: bot の顔は今の botIcon のまま（人の顔の部品を使わない）', () => {
  const row = paint(post({ kind: 'bot', botId: 'b_owl' }));
  expect(row.querySelector('.post-name')!.textContent).toBe('Owl');
  expect(row.querySelector('.post-av')!.classList.contains('account-face')).toBe(false);
  expect(row.querySelector('[data-person-face]')).toBeNull();
});

test('bot のターンの投稿: 人の入る組織のチャンネルでは呼んだ人を弱い字の札（.post-kind）で出す（第 2 段 A7）', () => {
  act(() => setSelfPerson({ uid: 'u1', name: '梅子', url }));
  const people = { enabled: true, people: [{ uid: 'u1', name: '梅子' }, { uid: 'u2', name: '竹子' }], candidates: [], canRemove: false };
  const c = ctx({ people: () => people, person: (uid: string) => (uid === 'u2' ? { name: '竹子' } : null) });
  const turnPost = (turn: object, id = 'p_t') => ({ ...post({ kind: 'bot', botId: 'b_owl' }, id), state: 'done', turn: { botId: 'b_owl', sessionId: 's1', ...turn } });
  const kinds = (row: HTMLElement) => [...row.querySelectorAll('.post-head .post-kind')].map(n => n.textContent);
  expect(kinds(paint(turnPost({ requesterUid: 'u2' }), c))).toEqual([t('channels:feed.requestedBy', { name: '竹子' })]);
  // requesterUid の無いターン（オーナーが呼んだ・前からの投稿）はホストのオーナー＝自分
  expect(kinds(paint(turnPost({}), c))).toEqual([t('channels:feed.requestedByYou')]);
  expect(kinds(paint(turnPost({ requesterUid: 'u1' }), c))).toEqual([t('channels:feed.requestedByYou')]);
  // 名簿で名前が引けない人は「メンバーの依頼」（メールは出さない）
  expect(kinds(paint(turnPost({ requesterUid: 'u9' }), c))).toEqual([t('channels:feed.requestedByMember')]);
  // ルーティンの札と並ぶ
  expect(kinds(paint({ ...turnPost({ requesterUid: 'u2' }), routine: { id: 'r1' } }, c))).toEqual([t('channels:feed.routine'), t('channels:feed.requestedBy', { name: '竹子' })]);
});

test('bot のターンの投稿: 同意の無い PC（channels.people が enabled: false）・個人のチャンネル・自分だけのチャンネル・人の投稿には呼んだ人を出さない（今の画面のまま）', () => {
  act(() => setSelfPerson({ uid: 'u1', name: '梅子', url }));
  const turnPost = (turn: object) => ({ ...post({ kind: 'bot', botId: 'b_owl' }), state: 'done', turn: { botId: 'b_owl', sessionId: 's1', ...turn } });
  const kinds = (row: HTMLElement) => row.querySelectorAll('.post-head .post-kind').length;
  const off = { enabled: false, people: [], candidates: [], canRemove: false };
  const alone = { enabled: true, people: [{ uid: 'u1', name: '梅子' }], candidates: [], canRemove: false };
  expect(kinds(paint(turnPost({ requesterUid: 'u2' }), ctx({ people: () => off })))).toBe(0);
  expect(kinds(paint(turnPost({ requesterUid: 'u2' }), ctx()))).toBe(0);
  expect(kinds(paint(turnPost({}), ctx({ people: () => alone })))).toBe(0);
  // 自分だけでも、メンバーが呼んだターン（後で外された人など）は出す
  expect(kinds(paint(turnPost({ requesterUid: 'u2' }), ctx({ people: () => alone })))).toBe(1);
  const people = { enabled: true, people: [{ uid: 'u1' }, { uid: 'u2' }], candidates: [], canRemove: false };
  expect(kinds(paint(post({ kind: 'human', uid: 'u2' }), ctx({ people: () => people })))).toBe(0);
  expect(kinds(paint({ ...post({ kind: 'bot', botId: 'b_owl' }), text: '返事' }, ctx({ people: () => people })))).toBe(0);
});

// ホストのオーナー u1（梅子）とメンバー u2（竹子）の組織のチャンネル。viewerUid はサーバー（channels.people）が決めたこの画面の人
const orgPeople = (viewerUid: string) => ({ enabled: true, people: [{ uid: 'u1', name: '梅子' }, { uid: 'u2', name: '竹子' }], candidates: [], canRemove: false, ownerUid: 'u1', viewerUid });
const orgCtx = (viewerUid: string) => {
  const people = orgPeople(viewerUid);
  return ctx({ people: () => people, person: (uid: string) => people.people.find(p => p.uid === uid) ?? null });
};
const ownerTurn = (turn: object) => ({ ...post({ kind: 'bot', botId: 'b_owl' }, 'p_t'), state: 'done', turn: { botId: 'b_owl', sessionId: 's1', ...turn } });

test('オーナーの画面: uid の無い投稿・オーナーの uid は「あなた」、メンバーは名簿の名前。requesterUid の無いターンは「あなたの依頼」', () => {
  act(() => setSelfPerson({ uid: 'u1', name: '梅子', url }));
  const c = orgCtx('u1');
  for (const author of [{ kind: 'human' }, { kind: 'human', uid: 'u1' }]) expect(authorInfo(author, c)).toMatchObject({ name: '梅子', you: true, uid: 'u1' });
  expect(authorInfo({ kind: 'human', uid: 'u2' }, c)).toMatchObject({ name: '竹子', you: false, uid: 'u2' });
  expect(requesterLabel(ownerTurn({}), c)).toBe(t('channels:feed.requestedByYou'));
  expect(requesterLabel(ownerTurn({ requesterUid: 'u1' }), c)).toBe(t('channels:feed.requestedByYou'));
  expect(requesterLabel(ownerTurn({ requesterUid: 'u2' }), c)).toBe(t('channels:feed.requestedBy', { name: '竹子' }));
  expect(mentionName(c, 'you')).toBe(t('channels:feed.you'));
  expect(paint(post({ kind: 'human' }), c).classList.contains('mine')).toBe(true);
  // オーナーだけのチャンネル: オーナーの uid を載せたターンにも札を出さない（今の画面のまま）
  const alone = { ...orgPeople('u1'), people: [{ uid: 'u1', name: '梅子' }] };
  expect(requesterLabel(ownerTurn({ requesterUid: 'u1' }), ctx({ people: () => alone }))).toBe('');
});

test('メンバーの画面: uid の無い投稿・requesterUid の無いターンはホストのオーナーの名前。「あなた」は自分の uid だけ', () => {
  act(() => setSelfPerson({ uid: 'u2', name: '竹子', url }));
  const c = orgCtx('u2');
  for (const author of [{ kind: 'human' }, { kind: 'human', uid: 'u1' }]) expect(authorInfo(author, c)).toMatchObject({ name: '梅子', you: false, uid: 'u1' });
  expect(authorInfo({ kind: 'human', uid: 'u2' }, c)).toMatchObject({ name: '竹子', you: true });
  expect(requesterLabel(ownerTurn({}), c)).toBe(t('channels:feed.requestedBy', { name: '梅子' }));
  expect(requesterLabel(ownerTurn({ requesterUid: 'u1' }), c)).toBe(t('channels:feed.requestedBy', { name: '梅子' }));
  expect(requesterLabel(ownerTurn({ requesterUid: 'u2' }), c)).toBe(t('channels:feed.requestedByYou'));
  // @ のオーナーの印（'you'）は、本文に書かれたオーナーの名前に色を付ける
  expect(mentionName(c, 'you')).toBe('梅子');
  const row = paint(post({ kind: 'human' }), c);
  expect(row.querySelector('.post-name')!.textContent).toBe('梅子');
  expect(row.classList.contains('mine')).toBe(false);
  // この画面でログインしていなくても、サーバーが決めた画面の人（viewerUid）で読む
  act(() => setSelfPerson({}));
  expect(authorInfo({ kind: 'human' }, c)).toMatchObject({ name: '梅子', you: false });
  expect(requesterLabel(ownerTurn({}), c)).toBe(t('channels:feed.requestedBy', { name: '梅子' }));
});

test('投稿を描き直しても、人の顔は同じ器（読んだ画像を捨てない）', () => {
  act(() => setSelfPerson({ uid: 'u1', name: '梅子', src: '/plus-avatar/u1?v=2', url }));
  const row = paint(post({ kind: 'human' }));
  const face = row.querySelector('[data-person-face]');
  fillPost(row, { ...post({ kind: 'human' }), text: '直した' }, ctx());
  expect(row.querySelector('[data-person-face]')).toBe(face);
});
