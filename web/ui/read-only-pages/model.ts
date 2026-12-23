import { z } from 'zod';
import { api, loadContent, query } from '../../pages/bridge.mjs';

const folder = z.object({ path: z.string(), name: z.string() });
const timestamp = z.union([z.string(), z.number()]);
const recent = z.object({
  files: z.array(folder.extend({
    source: z.enum(['read', 'edited', 'attached', 'opened']),
    at: timestamp.nullish(), actor: z.string().optional(),
  })),
  folders: z.array(folder),
  visualizations: z.array(z.object({
    title: z.string(), url: z.string(), hash: z.string(), entry: z.string(),
    at: z.string().optional(), path: z.string().optional(), missing: z.boolean().optional(),
  })).default([]),
});
const tree = z.object({
  children: z.array(z.object({ id: z.string(), name: z.string(), kind: z.string() })),
});
const plugins = z.object({
  report: z.object({
    entries: z.array(z.object({
      id: z.string().optional(), name: z.string().optional(), title: z.string().optional(),
      kind: z.string(), status: z.string().optional(), description: z.string().optional(),
      path: z.string().optional(),
    })),
  }),
});
const changes = z.object({
  changes: z.object({
    total: z.object({ files: z.number() }).optional(), files: z.array(z.unknown()).optional(),
  }).nullish(),
});

export type Recent = z.infer<typeof recent>;
export type FolderTree = z.infer<typeof tree>;
export type Plugins = z.infer<typeof plugins>['report']['entries'];

export const readRecent = async () => recent.parse(await api('recent'));
export const readTree = async (path: string) => tree.parse(await api('tree', { path }));
export const readPlugins = async (signal: AbortSignal) => plugins.parse(await api('plugins', {}, signal)).report.entries;
const file = z.object({
  ...folder.shape,
  kind: z.string(), size: z.number(), fetchedAt: timestamp,
  items: z.array(folder.extend({ kind:z.string(), size:z.number(), modifiedAt:timestamp.optional() })).optional(),
  text: z.string().optional(), line: z.number().nullish(), delimiter: z.string().optional(),
  mime: z.string().optional(), data: z.string().optional(), reasonCode: z.string().optional(),
  downloadable: z.boolean().optional(), sourceLimited: z.boolean().optional(),
  /** 元のファイルを範囲（Range）で読んで再生できる（動画） */
  streamable: z.boolean().optional(),
  partial: z.enum(['head', 'tail']).optional(),
  bytes: z.instanceof(Uint8Array<ArrayBuffer>).optional(),
});
export type PageFile = z.infer<typeof file>;

export async function readFile(signal: AbortSignal, part: 'head' | 'tail' = 'head') {
  const params = new URLSearchParams({ content:'raw' });
  for (const key of ['path', 'at', 'base']) {
    const value = query.get(key);
    if (value !== null) params.set(key, value);
  }
  if (part === 'tail') params.set('part', 'tail');
  const result = file.parse(await loadContent(await api('preview', [...params], signal), signal));
  // 末尾だけが読めない場合にも、先頭に戻る操作を残す。
  if (part === 'tail' && result.kind === 'unsupported' && !result.streamable) result.partial = part;
  return result;
}
export async function readGitCount() {
  const result = changes.parse(await api('git', { kind:'changes', only:'count' }));
  return result.changes ? result.changes.total?.files ?? result.changes.files?.length ?? 0 : null;
}
