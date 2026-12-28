// 移行の前に貼られたページのリンクをたどる。画面（core/workspace-data/http.mjs）と、AI の道具・ほかの PC のカード
// （core/plus/workspace.mjs）の読みが通る。今の id の出し方は、移行の記録を持つ core/place/move.mjs の movedPageIds。

/** ページ（データベースも）の id を名指しする読みと、その欄 */
const ID_FIELD = { getPage: 'id', getDatabase: 'id', readPage: 'pageId', queryDatabase: 'databaseId' };

/**
 * まず頼まれた id のまま読み、無い（NOT_FOUND）時だけ、移った先の id で読み直す。つながらない・権限が無いなどはそのまま投げる。
 * どれも無ければ、最初の断りを投げる
 * @param {(input: object) => any} read
 * @param {((id: string) => string[] | Promise<string[]>) | null | undefined} movedIds 個人のページでなければ渡さない
 */
export async function readMoved(operation, input, read, movedIds) {
  try {
    return await read(input);
  } catch (error) {
    const field = ID_FIELD[operation];
    if (!movedIds || !field || error?.code !== 'NOT_FOUND') throw error;
    for (const id of await movedIds(input[field])) {
      try { return await read({ ...input, [field]: id }); }
      catch (next) { if (next?.code !== 'NOT_FOUND') throw next; }
    }
    throw error;
  }
}
