import type { Segment } from './model';
import type { RowPatch } from './database/model';

type Edit = { id: string; field: string; requestId: string };
export type PageDraft = Edit & { kind: 'page'; revision: number; target?: Segment; table?: string; value: string; original: string };
export type RowDraft = Edit & { kind: 'row'; ifVersion: number; patch: RowPatch };
export type Draft = PageDraft | RowDraft;

/** Bound once by the host directory. Neither the editor nor a stored draft chooses the destination. */
export type PageKeep = {
  restored: Draft[];
  read: (field: string) => unknown;
  copy: (field: string, data: unknown) => void;
  draft: (draft: Draft) => void;
  finish: (draft: Draft) => void;
};

export function rememberTitle(keep: PageKeep | undefined, page: { id: string; revision: number; title: string }, text: string | null) {
  if (!keep) return;
  const field = 'title:' + page.id;
  const value = text?.trim();
  if (value === undefined || value === page.title) {
    const old = keep.restored.find(item => item.field === field);
    if (old) keep.finish(old);
    return;
  }
  const draft: PageDraft = { kind: 'page', id: page.id, field, requestId: crypto.randomUUID(),
    revision: page.revision, original: page.title, value };
  keep.draft(draft);
  return draft;
}
