// ページを読み書きする保存先の決め方。ページの画面（pages-store.ts）と、会話の中のページのリンクのカード（web/ui/entry.tsx）が同じ物を使う
import type { KeptOn, PageLocation } from './pages-store';
import type { WorkspaceClient } from './workspace-client';

/** 要求の place（この PC は 'pc'） */
export type PagePlace = 'pc' | 'server' | 'plus';
export const placeOfKind = (kind: KeptOn): PagePlace => (kind === 'this-pc' ? 'pc' : kind);

/** 個人のページが今ある保存先。分からない・つながらない時は断る（ほかの保存先を読み書きしない） */
export async function personalLocation(location?: PageLocation) {
  if (!location) throw new Error('Page location unavailable');
  const { kind, link, id } = (await location()).current;
  if (link && link !== 'ok') throw new Error('Page location unavailable');
  if (kind !== 'this-pc' && kind !== 'plus' && kind !== 'server') throw new Error('Unknown page location');
  return { kind, id };
}

/**
 * ページのリンク（workspaceId はリンクの ?workspace=。無ければ null）を読む先。
 * ワークスペースの無いリンクと個人のワークスペースのリンクは個人のページで、今の個人の保存先にある。チームのページは Plus。
 * elsewhere: Plus は画面が開いているワークスペースを読むので、別のワークスペースのページはこの画面では読めない。
 * browserWorkspace: ブラウザー版が開いているワークスペース（この PC のページを持たない画面。ワークスペースの無いリンクは読めない）
 */
export async function linkedPageTarget(client: WorkspaceClient, location: PageLocation | undefined, workspaceId: string | null,
  browserWorkspace: string | null = null): Promise<{ place: PagePlace; elsewhere: boolean; personal?: boolean }> {
  await client.workspaces?.ready();
  const state = client.workspaces?.getState();
  const items = state?.items ?? [];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  // この PC だけの一覧（ログインしていない）の今の id は、Plus のワークスペースではない
  const open = browserWorkspace ?? (state?.status === 'ready' && !state.local ? state.current ?? null : null);
  const otherOpen = (id: string) => Boolean(open && !same(open, id));
  if (!client.places) {
    if (!workspaceId) throw Object.assign(new Error('This screen has no pages of this PC'), { code: 'NOT_HERE' });
    return { place: 'plus', elsewhere: otherOpen(workspaceId) };
  }
  const personal = !workspaceId || items.find(item => same(item.id, workspaceId))?.group === 'personal';
  if (!personal) return { place: 'plus', elsewhere: otherOpen(workspaceId), personal };
  const place = placeOfKind((await personalLocation(location)).kind);
  const openGroup = open ? items.find(item => same(item.id, open))?.group : undefined;
  return { place, elsewhere: place === 'plus' && Boolean(openGroup) && openGroup !== 'personal', personal };
}
