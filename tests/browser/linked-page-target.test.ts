// 会話の中のページのリンクのカードが、ページをどこから読むか（web/ui/workspace-pages/page-location.ts）。
// ページの画面と同じく、個人のページは今の個人の保存先、チームのページは Plus。
import { expect, test } from 'vitest';
import { linkedPageTarget } from '../../web/ui/workspace-pages/page-location';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

const PERSONAL = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const items = [{ id: PERSONAL, group: 'personal' }, { id: TEAM, group: 'organization' }];

function client(current: string, { places = true, local = false } = {}) {
  return {
    places,
    workspaces: { ready: async () => {}, getState: () => ({ status: 'ready', local, current, items }) },
  } as unknown as WorkspaceClient;
}
const at = (kind: 'this-pc' | 'server' | 'plus', link = 'ok') => async () => ({ current: { kind, link } });

test.each([
  ['this-pc', 'pc'], ['server', 'server'], ['plus', 'plus'],
] as const)('個人のページは今の保存先（%s）から読む。リンクに個人のワークスペースが付いていても同じ', async (kind, place) => {
  for (const workspaceId of [null, PERSONAL, PERSONAL.toUpperCase()]) {
    expect(await linkedPageTarget(client(PERSONAL), at(kind), workspaceId)).toEqual({ place, elsewhere: false, personal: true });
  }
});

test('チームを開いていても、この PC と自分のサーバーの個人のページは読める。Plus の個人のページは読めないので、そう言う', async () => {
  expect(await linkedPageTarget(client(TEAM), at('this-pc'), null)).toEqual({ place: 'pc', elsewhere: false, personal: true });
  expect(await linkedPageTarget(client(TEAM), at('server'), PERSONAL)).toEqual({ place: 'server', elsewhere: false, personal: true });
  expect(await linkedPageTarget(client(TEAM), at('plus'), null)).toEqual({ place: 'plus', elsewhere: true, personal: true });
});

test('チームのページは Plus。画面が別のワークスペースを開いていれば読まない', async () => {
  expect(await linkedPageTarget(client(TEAM), at('this-pc'), TEAM)).toEqual({ place: 'plus', elsewhere: false, personal: false });
  expect(await linkedPageTarget(client(PERSONAL), at('this-pc'), TEAM)).toEqual({ place: 'plus', elsewhere: true, personal: false });
});

test('保存先が分からない・つながらない時は、ほかの保存先を読まない', async () => {
  await expect(linkedPageTarget(client(PERSONAL), undefined, null)).rejects.toThrow();
  await expect(linkedPageTarget(client(PERSONAL), at('server', 'down'), null)).rejects.toThrow();
});

test('ブラウザー版は Plus のページだけ。ワークスペースの無いリンクは、この画面からは読めない', async () => {
  const browser = client(PERSONAL, { places: false });
  await expect(linkedPageTarget(browser, undefined, null)).rejects.toMatchObject({ code: 'NOT_HERE' });
  expect(await linkedPageTarget(browser, undefined, PERSONAL)).toEqual({ place: 'plus', elsewhere: false });
  expect(await linkedPageTarget(browser, undefined, TEAM, PERSONAL)).toEqual({ place: 'plus', elsewhere: true });
});
