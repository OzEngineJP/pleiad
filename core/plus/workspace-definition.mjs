// デスクトップ版の「データベースの定義の保存」（saveDatabase）を、Plus の個別の操作に分ける計画の部分（Plus へは出ない）。
// 画面は「定義まるごと（列・ビューの一覧）」を送る。Plus は 列を足す（addProperty）・列の種類を変える（changeProperty）・
// ビューを足す／直す（saveView）しか持たないので、今の定義との差を取り、Plus が持つ操作だけに分ける。
// Plus が持たない変更（列の名前・選択肢の編集、列・ビューの削除、列の並べ替え、列の幅・先頭列の名前・グループ分け）は、
// 1 つも書く前に UNSUPPORTED で断る（書き始めてから断ると、半分だけ保存された状態が残る）。

/** Plus で新しく足せる列の種類（画面の選べる種類 = 中継の capabilities.propertyKinds と同じ） */
export const creatableKinds = Object.freeze(['text', 'number', 'boolean', 'select', 'multi_select', 'date']);
/**
 * Plus が計算する列の種類。Plus の capabilities（workspace-data/capabilities）が持つと答えたときだけ画面に出す
 * （それより古い Plus は capabilities を持たず、この種類を作れない）。値は Plus がサーバーで計算する（手元のストアと同じ計算の部品）
 */
export const calculatedKinds = Object.freeze(['formula']);
const addableKinds = new Set([...creatableKinds, ...calculatedKinds]);
const choiceKinds = new Set(['select', 'multi_select']);
const viewKinds = new Set(['table', 'board', 'list', 'calendar']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sortKeys = value => Array.isArray(value) ? value.map(sortKeys)
  : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])])) : value;
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const labelsOf = property => (property.options ?? []).map(option => option.label);
// Plus が持つビューの設定（database-query.mjs の viewSettings）。ほかの項目は Plus が捨てる
const settingsOf = ({ filters = [], sorts = [], propertyId, columns, conversation } = {}) =>
  ({ filters, sorts, ...(propertyId !== undefined && { propertyId }), ...(columns !== undefined && { columns }),
    ...(conversation !== undefined && { conversation }) });
const dropped = ['columnWidths', 'titleName', 'groupBy'];

/** 新しい列の入力を確かめる（Plus の propertyInput・label と同じ決まり。書く前に断るため） */
function checkNewProperty(property, fail) {
  const { name, kind } = property;
  if (typeof name !== 'string' || !name.trim() || name.length > 256 || name.includes('\0')) fail('INVALID', 'Invalid property name');
  if (!addableKinds.has(kind)) fail('UNSUPPORTED', `A ${kind} column cannot be added with Pleiad Plus pages yet`);
  const labels = choiceKinds.has(kind) ? labelsOf(property).map(label => typeof label === 'string' ? label.trim() : '') : [];
  if (!choiceKinds.has(kind) && (property.options ?? []).length) fail('INVALID', 'Only select columns have options');
  if (labels.length > 100 || labels.some(label => !label || label.length > 256) || new Set(labels).size !== labels.length) {
    fail('INVALID', 'Invalid select options');
  }
  // 数式は parseFormula（Plus）が返した式をそのまま渡す。型・循環の確かめは Plus がする
  if (kind === 'formula' && !isObject(property.formula)) fail('INVALID', 'Invalid formula');
  return { name: name.trim(), kind, labels, ...(kind === 'formula' && { formula: property.formula }) };
}

/**
 * 今の定義（Plus の getDatabase）と画面が送った定義の差を、Plus の操作の計画にする。
 * @param {{ properties: object[], views: object[] }} current
 * @param {{ properties: object[], views: object[] }} next
 * @param {(code: string, message: string) => never} fail 誤りを投げる（中継の WorkspaceRelayError）
 * @returns {{ adds: {id: string, name: string, kind: string, labels: string[], formula?: object}[],
 *   kinds: {id: string, kind: string, labels: string[], formula?: object}[],
 *   views: {id?: string, screenId: string, name: string, kind: string, settings: object}[] }}
 *   adds・kinds の id は画面が決めた id（kinds は Plus の id）。views の settings は新しい列の id がまだ画面の id のまま
 */
export function planDefinition(current, next, fail) {
  const ids = new Set();
  for (const property of next.properties) {
    if (!isObject(property) || typeof property.id !== 'string' || ids.has(property.id)) fail('INVALID', 'Invalid database property');
    ids.add(property.id);
  }
  const viewIds = new Set();
  for (const view of next.views) {
    if (!isObject(view) || typeof view.id !== 'string' || viewIds.has(view.id)) fail('INVALID', 'Invalid view');
    viewIds.add(view.id);
  }
  const before = new Map(current.properties.map(property => [property.id, property]));
  const existing = next.properties.filter(property => before.has(property.id));
  for (const property of current.properties) {
    if (!ids.has(property.id)) fail('UNSUPPORTED', 'Removing a column is not available with Pleiad Plus pages yet');
  }
  if (!same(existing.map(property => property.id), current.properties.map(property => property.id))) {
    fail('UNSUPPORTED', 'Reordering columns is not available with Pleiad Plus pages yet');
  }

  const plan = { adds: [], kinds: [], views: [] };
  for (const property of next.properties) {
    const old = before.get(property.id);
    if (!old) { plan.adds.push({ id: property.id, ...checkNewProperty(property, fail) }); continue; }
    if (property.name !== old.name) fail('UNSUPPORTED', 'Renaming a column is not available with Pleiad Plus pages yet');
    if (property.kind === old.kind) {
      if (!same(property.options ?? [], old.options ?? [])) {
        fail('UNSUPPORTED', 'Editing select options is not available with Pleiad Plus pages yet');
      }
      if (old.kind === 'relation' && (property.databaseId !== old.databaseId || property.multiple !== old.multiple)) {
        fail('UNSUPPORTED', 'Changing a relation is not available with Pleiad Plus pages yet');
      }
      // 式だけを直した数式は、同じ種類のまま changeProperty で式を置き換える
      if (old.kind === 'formula' && !same(property.formula, old.formula)) {
        const { kind, labels, formula } = checkNewProperty(property, fail);
        plan.kinds.push({ id: property.id, kind, labels, formula });
      }
      continue;
    }
    const { kind, labels, formula } = checkNewProperty(property, fail);
    plan.kinds.push({ id: property.id, kind, labels, ...(formula && { formula }) });
  }

  const known = new Set(['title', ...ids]);
  const beforeViews = new Map(current.views.map(view => [view.id, view]));
  for (const view of current.views) {
    if (!viewIds.has(view.id)) fail('UNSUPPORTED', 'Deleting a view is not available with Pleiad Plus pages yet');
  }
  if (!same(next.views.filter(view => beforeViews.has(view.id)).map(view => view.id), current.views.map(view => view.id))) {
    fail('UNSUPPORTED', 'Reordering views is not available with Pleiad Plus pages yet');
  }
  for (const view of next.views) {
    if (typeof view.name !== 'string' || !view.name.trim() || view.name.length > 256 || !viewKinds.has(view.kind)) fail('INVALID', 'Invalid view');
    if (view.settings !== undefined && !isObject(view.settings)) fail('INVALID', 'Invalid view settings');
    const settings = view.settings ?? {};
    for (const key of dropped) {
      const value = settings[key];
      if (value !== undefined && !(isObject(value) && !Object.keys(value).length)) {
        fail('UNSUPPORTED', `The ${key} view setting is not available with Pleiad Plus pages yet`);
      }
    }
    const wanted = settingsOf(settings);
    const referenced = [...(Array.isArray(wanted.filters) ? wanted.filters : []).map(filter => filter?.propertyId),
      ...(Array.isArray(wanted.sorts) ? wanted.sorts : []).map(sort => sort?.propertyId),
      ...(Array.isArray(wanted.columns) ? wanted.columns : []), ...(wanted.propertyId === undefined ? [] : [wanted.propertyId])];
    if (referenced.some(id => !known.has(id))) fail('INVALID', 'Unknown property in a view');
    const old = beforeViews.get(view.id);
    if (old && old.name === view.name && old.kind === view.kind && same(settingsOf(old.settings), wanted)) continue;
    plan.views.push({ ...(old && { id: view.id }), screenId: view.id, name: view.name.trim(), kind: view.kind, settings: wanted });
  }
  return plan;
}

/** 計画の settings の、新しい列の id（画面の id）を Plus が付けた id に直す */
export function settingsWithIds(settings, ids) {
  const swap = id => ids[id] ?? id;
  return { ...settings,
    filters: settings.filters.map(filter => ({ ...filter, propertyId: swap(filter.propertyId) })),
    sorts: settings.sorts.map(sort => ({ ...sort, propertyId: swap(sort.propertyId) })),
    ...(settings.propertyId !== undefined && { propertyId: swap(settings.propertyId) }),
    ...(settings.columns !== undefined && { columns: settings.columns.map(swap) }) };
}
