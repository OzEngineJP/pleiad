import type { Segment } from './model';
import type { RowPatch } from './database/model';

type Edit = { id: string; field: string; requestId: string };
export type PageDraft = Edit & { kind: 'page'; revision: number; target?: Segment; table?: string; value: string; original: string };
export type RowDraft = Edit & { kind: 'row'; ifVersion: number; patch: RowPatch; original: RowPatch };
export type Draft = PageDraft | RowDraft;

/** Bound once by the host directory. Neither the editor nor a stored draft chooses the destination. */
export type PageKeep = {
  restored: Draft[];
  read: (field: string) => unknown;
  copy: (field: string, data: unknown) => void;
  draft: (draft: Draft) => void;
  finish: (draft: Draft) => void;
};

// Markdown tables are saved as one block. Merge unchanged cells from the host before retrying.
export function mergeTable(original: string, value: string, current: string, retry: boolean) {
  if (!original || original === current || current === value) return value;
  const cells = (json: string): string[][] => {
    const { header, rows } = JSON.parse(json);
    return [header, ...rows];
  };
  const before = cells(original);
  const next = cells(value);
  const latest = cells(current);
  for (const rows of [next, latest]) {
    // A structural change has no stable cell ids with which to align the two tables.
    if (rows.length !== before.length || rows.some((row, i) => row.length !== before[i].length)) {
      return retry ? value : undefined;
    }
  }
  for (const [i, row] of next.entries()) {
    for (const [j, text] of row.entries()) {
      if (text === before[i][j]) row[j] = latest[i][j];
      else if (!retry && latest[i][j] !== before[i][j] && latest[i][j] !== text) return;
    }
  }
  return JSON.stringify({ header: next[0], rows: next.slice(1) });
}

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
