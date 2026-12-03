// デスクトップ版の「データベースの定義の保存」（saveDatabase）を、Plus の個別の操作に分ける計画の部分（Plus へは出ない）。
// 画面は「定義まるごと（列・ビューの一覧）」を送る。Plus は 列の名前を変える（renameProperty、新しい Plus だけ）・列を足す
// （addProperty）・列の種類を変える（changeProperty）・ビューを足す／直す（saveView）しか持たないので、今の定義との差を取り、
// Plus が持つ操作だけに分ける。
// 選択肢の追加・名前・色・並び・削除は、選択肢の一覧まるごとの置き換え（changeOptions、新しい Plus だけ）にする。
// Plus が持たない変更（古い Plus での列の名前・選択肢の編集、列・ビューの削除、列の並べ替え、列の幅・先頭列の名前・グループ分け）は、
// 1 つも書く前に UNSUPPORTED で断る（書き始めてから断ると、半分だけ保存された状態が残る）。

/** Plus で新しく足せる列の種類（画面の選べる種類 = 中継の capabilities.propertyKinds と同じ） */
export const creatableKinds = Object.freeze(['text', 'number', 'boolean', 'select', 'multi_select', 'date']);
/**
 * Plus の capabilities（workspace-data/capabilities）が作れると答えたときだけ画面に出す種類。それより古い Plus は capabilities を
 * 持たない（どれも作れない）か、formula だけを答える。計算の列（数式・集計・作成と最終更新）の値は Plus がサーバーで計算する
 * （手元のストアと同じ計算の部品）。関係は、書き手が読めるデータベースならどこへでも（片方向・双方向）。ファイルは行のページの添付。
 */
export const offeredKinds = Object.freeze(['person', 'formula', 'url', 'email', 'phone', 'file', 'relation', 'rollup',
  'created_time', 'updated_time', 'created_by', 'updated_by']);
const addableKinds = new Set([...creatableKinds, ...offeredKinds]);
const choiceKinds = new Set(['select', 'multi_select']);
const viewKinds = new Set(['table', 'board', 'list', 'calendar']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sortKeys = value => Array.isArray(value) ? value.map(sortKeys)
  : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])])) : value;
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
// Plus が持つビューの設定（database-query.mjs の viewSettings）。ほかの項目は Plus が捨てる
// groupBy・subItems は、それを持つと答えた Plus（capabilities の groupBy・subItems）のときだけ残す（keep）
const settingsOf = ({ filters, sorts, propertyId, columns, conversation, groupBy, subItems } = {}, keep = {}) =>
  ({ ...(filters !== undefined && { filters }), ...(sorts !== undefined && { sorts }),
    ...(propertyId !== undefined && { propertyId }), ...(columns !== undefined && { columns }),
    ...(conversation !== undefined && { conversation }), ...(keep.groupBy && groupBy !== undefined && { groupBy }),
    ...(keep.subItems && subItems !== undefined && { subItems }) });
const droppedSettings = ['columnWidths', 'titleName', 'groupBy', 'subItems'];

const isId = value => typeof value === 'string' && value.length > 0 && value.length <= 256;

/**
 * 列の種類ごとの設定を、Plus の addProperty・changeProperty の入力の名前にする（形だけ確かめる。中身の確かめは Plus がする）。
 * - formula: parseFormula（Plus）が返した式（formula）をそのまま。型・循環は Plus が確かめる
 * - relation: 画面の databaseId（関係の先）は Plus では targetDatabaseId（共有の口の databaseId は変えるデータベースの名前）。
 *   multiple、双方向なら pairedPropertyId（もう片方の列の id）と pairedName（その名前。省くと関係の元のデータベースの名前）
 * - rollup: relationId（どの関係の列か）、operation、画面の propertyId（count のほかで、関係の先のどの列を集めるか）は
 *   Plus では targetPropertyId（共有の口の changeProperty の propertyId は、変える列の名前）
 */
function fieldsOf(property, fail) {
  const { kind } = property;
  if (kind === 'formula') {
    if (!isObject(property.formula)) fail('INVALID', 'Invalid formula');
    return { formula: property.formula };
  }
  if (kind === 'relation') {
    const { databaseId, multiple, pairedPropertyId, pairedName } = property;
    if (!isId(databaseId) || typeof multiple !== 'boolean') fail('INVALID', 'Invalid relation');
    if (pairedPropertyId != null && !isId(pairedPropertyId)) fail('INVALID', 'Invalid relation');
    if (pairedName !== undefined && (pairedPropertyId == null || typeof pairedName !== 'string')) fail('INVALID', 'Invalid relation');
    return { targetDatabaseId: databaseId, multiple, ...(pairedPropertyId != null && { pairedPropertyId }),
      ...(pairedName !== undefined && { pairedName }) };
  }
  if (kind === 'rollup') {
    const { relationId, operation, propertyId } = property;
    if (!isId(relationId) || typeof operation !== 'string' || !operation) fail('INVALID', 'Invalid rollup');
    if (operation !== 'count' && !isId(propertyId)) fail('INVALID', 'Invalid rollup');
    // 集める列は targetPropertyId（共有の口の changeProperty の propertyId は、変える列の名前）
    return { relationId, operation, ...(operation !== 'count' && { targetPropertyId: propertyId }) };
  }
  return {};
}

/** 選択肢の色（Notion と同じ 10 色。Plus の plus.database_options.color と同じ名前）。色の無い選択肢は default */
const colors = new Set(['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red']);
const colorOf = option => option?.color ?? 'default';
const iconOf = option => {
  const value = option?.icon;
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string' || value.includes('\0')) return false;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 32 ? trimmed : false;
};

/**
 * 選択肢の一覧を確かめ、Plus に送る形（名前は前後の空白を除く・色は必ず付ける・アイコンは付いているときだけ）にする。
 * Plus の changeOptions・propertyInput と同じ決まり（100 個まで・空でない・256 字まで・\0 を含まない・名前が重ならない）。
 * id は今の選択肢の id か、画面が決めた新しい id
 */
function checkOptions(options, fail) {
  if (!Array.isArray(options) || options.length > 100) fail('INVALID', 'Invalid select options');
  const checked = options.map(option => {
    const icon = iconOf(option);
    if (!isObject(option) || typeof option.label !== 'string' || (option.id !== undefined && !isId(option.id))
      || !colors.has(colorOf(option)) || icon === false) fail('INVALID', 'Invalid select options');
    const label = option.label.trim();
    if (!label || label.length > 256 || label.includes('\0')) fail('INVALID', 'Invalid select options');
    return { ...(option.id !== undefined && { id: option.id }), label, color: colorOf(option), ...(icon && { icon }) };
  });
  if (new Set(checked.map(option => option.label)).size !== checked.length
    || new Set(checked.flatMap(option => option.id ?? [])).size !== checked.filter(option => option.id !== undefined).length) {
    fail('INVALID', 'Invalid select options');
  }
  return checked;
}
const sameOptions = (a = [], b = []) => same(a.map(o => ({ id: o.id, label: o.label, color: colorOf(o), icon: iconOf(o) || '' })),
  b.map(o => ({ id: o.id, label: o.label, color: colorOf(o), icon: iconOf(o) || '' })));

/**
 * 新しい列の入力を確かめる（Plus の propertyInput・label と同じ決まり。書く前に断るため）。
 * labels は選択肢の名前だけ（古い Plus へ）、choices は名前と色とアイコン（changeOptions を持つ Plus へ）
 */
function checkNewProperty(property, fail) {
  const { name, kind } = property;
  if (typeof name !== 'string' || !name.trim() || name.length > 256 || name.includes('\0')) fail('INVALID', 'Invalid property name');
  if (!addableKinds.has(kind)) fail('UNSUPPORTED', `A ${kind} column cannot be added with Pleiad Plus pages yet`);
  if (!choiceKinds.has(kind) && (property.options ?? []).length) fail('INVALID', 'Only select columns have options');
  const choices = choiceKinds.has(kind)
    ? checkOptions(property.options ?? [], fail).map(({ label, color, icon }) => ({ label, color, ...(icon && { icon }) })) : [];
  return { name: name.trim(), kind, labels: choices.map(choice => choice.label), choices, fields: fieldsOf(property, fail) };
}

/**
 * 同じ種類のままの設定の変更（数式の式、関係の先・複数・もう片方、集計の元・計算・列）。変わっていなければ null。
 * 画面が pairedPropertyId を持たない（知らない）ときは今のもう片方を保つ。もう片方を外すのは pairedPropertyId: null
 */
function sameKindChange(property, old, fail) {
  if (old.kind === 'formula') return same(property.formula, old.formula) ? null : fieldsOf(property, fail);
  if (old.kind === 'relation') {
    const wanted = { ...property, pairedPropertyId: property.pairedPropertyId === undefined ? old.pairedPropertyId : property.pairedPropertyId };
    if (wanted.databaseId === old.databaseId && wanted.multiple === old.multiple && (wanted.pairedPropertyId ?? null) === (old.pairedPropertyId ?? null)
      && wanted.pairedName === undefined) return null;
    return fieldsOf(wanted, fail);
  }
  if (old.kind === 'rollup') {
    if (property.relationId === old.relationId && property.operation === old.operation
      && (property.operation === 'count' || property.propertyId === old.propertyId)) return null;
    return fieldsOf(property, fail);
  }
  return null;
}

/**
 * 今の定義（Plus の getDatabase）と画面が送った定義の差を、Plus の操作の計画にする。
 * @param {{ properties: object[], views: object[] }} current
 * @param {{ properties: object[], views: object[] }} next
 * @param {(code: string, message: string) => never} fail 誤りを投げる（中継の WorkspaceRelayError）
 * @param {{ rename?: boolean, options?: boolean, groupBy?: boolean, subItems?: boolean, viewDelete?: boolean }} [options]
 *   rename: Plus が列の名前を変えられる（capabilities の propertyRename）。無ければ名前の変更は断る。
 *   options: Plus が選択肢の一覧を置き換えられる（capabilities の propertyOptions。changeOptions）。無ければ選択肢の追加・名前・色・並び・削除は断る。
 *   groupBy・subItems: Plus のビューの設定がグループ分け・サブアイテムを持つ。無ければその設定は断る。
 *   viewDelete: Plus がビューを消せる（deleteView）。無ければビューの削除は断る。あっても最後の 1 つは消さない（INVALID）
 * @returns {{ renames: {id: string, name: string}[], options: {id: string, options: {id?: string, label: string, color: string}[]}[],
 *   adds: {id: string, name: string, kind: string, labels: string[], choices: object[], fields: object}[],
 *   kinds: {id: string, kind: string, labels: string[], choices: object[], fields: object}[],
 *   views: {id?: string, screenId: string, name: string, kind: string, settings: object}[], deletes: string[] }}
 *   adds・kinds の id は画面が決めた id（kinds は Plus の id）。fields は種類ごとの設定（Plus の入力の名前。fieldsOf）。
 *   options は選択肢の一覧まるごと（並びのとおり。無い選択肢は Plus が消し、使っていたセルから外す）。
 *   views の settings は新しい列の id がまだ画面の id のまま。deletes は消すビューの id（saveView の後に deleteView で 1 つずつ消す）
 */
export function planDefinition(current, next, fail, { rename = false, options: optionEdits = false, groupBy = false, subItems = false,
  viewDelete = false } = {}) {
  const keep = { groupBy, subItems };
  const dropped = droppedSettings.filter(key => !keep[key]);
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

  const plan = { renames: [], options: [], adds: [], kinds: [], views: [], deletes: [] };
  for (const property of next.properties) {
    const old = before.get(property.id);
    if (!old) { plan.adds.push({ id: property.id, ...checkNewProperty(property, fail) }); continue; }
    if (property.name !== old.name) {
      if (!rename) fail('UNSUPPORTED', 'Renaming a column is not available with this Pleiad Plus');
      const { name } = property;
      if (typeof name !== 'string' || !name.trim() || name.length > 256 || name.includes('\0')) fail('INVALID', 'Invalid property name');
      if (name.trim() !== old.name) plan.renames.push({ id: property.id, name: name.trim() });
    }
    if (property.kind === old.kind) {
      if (!sameOptions(property.options, old.options)) {
        if (!optionEdits || !choiceKinds.has(old.kind)) fail('UNSUPPORTED', 'Editing select options is not available with Pleiad Plus pages yet');
        plan.options.push({ id: property.id, options: checkOptions(property.options ?? [], fail) });
      }
      // 式だけを直した数式・先を変えた関係・元を変えた集計は、同じ種類のまま changeProperty で設定を置き換える
      const fields = sameKindChange(property, old, fail);
      if (fields) plan.kinds.push({ id: property.id, kind: old.kind, labels: [], choices: [], fields });
      continue;
    }
    const { kind, labels, choices, fields } = checkNewProperty(property, fail);
    plan.kinds.push({ id: property.id, kind, labels, choices, fields });
  }
  // A name another column has is refused before anything is written (Plus would refuse it too, with property_name)
  for (const { id, name } of plan.renames) {
    if (next.properties.some(other => other.id !== id && typeof other.name === 'string' && other.name.trim() === name)) {
      fail('CONFLICT', 'property_name');
    }
  }

  const known = new Set(['title', ...ids]);
  const beforeViews = new Map(current.views.map(view => [view.id, view]));
  for (const view of current.views) {
    if (viewIds.has(view.id)) continue;
    if (!viewDelete) fail('UNSUPPORTED', 'Deleting a view is not available with Pleiad Plus pages yet');
    plan.deletes.push(view.id);
  }
  if (!next.views.length) fail('INVALID', 'A database needs at least one view');
  // 残すビューの順が前と同じか（消すビューは除いて比べる）
  const kept = current.views.filter(view => viewIds.has(view.id)).map(view => view.id);
  if (!same(next.views.filter(view => beforeViews.has(view.id)).map(view => view.id), kept)) {
    fail('UNSUPPORTED', 'Reordering views is not available with Pleiad Plus pages yet');
  }
  for (const view of next.views) {
    if (typeof view.name !== 'string' || !view.name.trim() || view.name.length > 256 || !viewKinds.has(view.kind)) fail('INVALID', 'Invalid view');
    if (view.settings !== undefined && !isObject(view.settings)) fail('INVALID', 'Invalid view settings');
    const settings = view.settings ?? {};
    for (const key of dropped) {
      const value = settings[key];
      if (value !== undefined && value !== null && !(isObject(value) && !Object.keys(value).length)) {
        fail('UNSUPPORTED', `The ${key} view setting is not available with Pleiad Plus pages yet`);
      }
    }
    const wanted = settingsOf(settings, keep);
    if (wanted.subItems != null) {
      // サブアイテムの列は、同じデータベースを指す関係（Plus も確かめる。ここでは書く前に断る）
      const relation = next.properties.find(property => property.id === wanted.subItems);
      if (relation?.kind !== 'relation' || (relation.databaseId !== undefined && relation.databaseId !== current.id)) {
        fail('INVALID', 'Sub-items need a relation to the same database');
      }
    }
    const referenced = [...(Array.isArray(wanted.filters) ? wanted.filters : []).map(filter => filter?.propertyId),
      ...(Array.isArray(wanted.sorts) ? wanted.sorts : []).map(sort => sort?.propertyId),
      ...(Array.isArray(wanted.columns) ? wanted.columns : []), ...(wanted.propertyId == null ? [] : [wanted.propertyId]),
      ...(wanted.groupBy == null ? [] : [wanted.groupBy]), ...(wanted.subItems == null ? [] : [wanted.subItems])];
    if (referenced.some(id => !known.has(id))) fail('INVALID', 'Unknown property in a view');
    const old = beforeViews.get(view.id);
    // Keys the client did not send are not a change: the host merges the sent settings over the saved ones.
    const previousSettings = old ? settingsOf(old.settings, keep) : {};
    const settingsChanged = Object.entries(wanted).some(([key, value]) => !same(value, previousSettings[key]));
    if (old && old.name === view.name && old.kind === view.kind && !settingsChanged) continue;
    plan.views.push({ ...(old && { id: view.id }), screenId: view.id, name: view.name.trim(), kind: view.kind, settings: wanted });
  }
  return plan;
}

/** 計画の settings の、新しい列の id（画面の id）を Plus が付けた id に直す */
export function settingsWithIds(settings, ids) {
  const swap = id => id === null ? null : ids[id] ?? id;
  const map = (list, fn) => list === null ? null : list.map(fn);
  return { ...settings,
    ...(settings.filters !== undefined && { filters: map(settings.filters, filter => ({ ...filter, propertyId: swap(filter.propertyId) })) }),
    ...(settings.sorts !== undefined && { sorts: map(settings.sorts, sort => ({ ...sort, propertyId: swap(sort.propertyId) })) }),
    ...(settings.propertyId !== undefined && { propertyId: swap(settings.propertyId) }),
    ...(settings.columns !== undefined && { columns: map(settings.columns, swap) }),
    ...(settings.groupBy !== undefined && { groupBy: swap(settings.groupBy) }),
    ...(settings.subItems !== undefined && { subItems: swap(settings.subItems) }) };
}

// Only used while this client can still reach a Plus without the atomic endpoint.
export async function saveLegacyDatabase({ id, properties, views, ifRevision }, send, fail) {
  const current = await send('getDatabase', { id });
  if (current.revision !== ifRevision) fail('CONFLICT', 'Database definition changed');
  const plan = planDefinition(current, { properties, views }, fail, { rename: true, options: true, groupBy: true, subItems: true, viewDelete: true });
  if (!plan.renames.length && !plan.options.length && !plan.adds.length && !plan.kinds.length && !plan.views.length && !plan.deletes.length) {
    return { ...current, ids: {} };
  }
  // 列の名前の変更は renameProperty、選択肢の編集は changeOptions を持つと答える Plus だけ（古い Plus には 1 つも書く前に断る）。
  // 新しい選択の列の選択肢の色も、changeOptions を持つ Plus にだけ送る（古い Plus は名前だけを受け取る）。
  // 選択肢のアイコンは propertyOptionIcons: true と答える Plus だけ（それ以前の Plus は icon の項目を 400 で断るため）
  const choosing = [...plan.adds, ...plan.kinds].some(change => change.choices.some(choice => choice.color !== 'default'));
  const iconChange = plan.options.some(change => {
    const before = current.properties.find(property => property.id === change.id)?.options ?? [];
    return change.options.some(option => option.icon) || before.some(option => option.icon);
  }) || [...plan.adds, ...plan.kinds].some(change => change.choices.some(choice => choice.icon));
  // ビューのグループ分け・サブアイテム・削除は、groupBy・subItems・viewDelete: true と答える Plus だけ（古い Plus は設定を捨て、消す口が無い）
  const grouping = plan.views.some(view => view.settings.groupBy !== undefined);
  const nesting = plan.views.some(view => view.settings.subItems !== undefined);
  const answer = plan.renames.length || plan.options.length || choosing || iconChange || grouping || nesting || plan.deletes.length
    ? await send('capabilities', {}).catch(() => null) : null;
  if (grouping && answer?.groupBy !== true) fail('UNSUPPORTED', 'The groupBy view setting is not available with this Pleiad Plus');
  if (nesting && answer?.subItems !== true) fail('UNSUPPORTED', 'The subItems view setting is not available with this Pleiad Plus');
  if (plan.deletes.length && answer?.viewDelete !== true) fail('UNSUPPORTED', 'Deleting a view is not available with this Pleiad Plus');
  if (plan.renames.length && answer?.propertyRename !== true) fail('UNSUPPORTED', 'Renaming a column is not available with this Pleiad Plus');
  if (plan.options.length && answer?.propertyOptions !== true) {
    fail('UNSUPPORTED', 'Editing select options is not available with Pleiad Plus pages yet');
  }
  if (iconChange && answer?.propertyOptionIcons !== true) {
    fail('UNSUPPORTED', 'Editing select option icons is not available with this Pleiad Plus');
  }
  const optionsOf = change => answer?.propertyOptions === true ? change.choices : change.labels;
  const ids = {};
  let revision = ifRevision;
  let latest = current;
  let applied = 0;
  const write = async (operation, body) => {
    const result = await send(operation, { ...body, databaseId: id, ifRevision: revision });
    applied += 1;
    latest = await send('getDatabase', { id });
    revision = latest.revision;
    return result;
  };
  // 同じ保存で足した関係の列（と、自分のデータベースへの関係で集める列）を読む集計は、Plus が付けた列の id で送る
  const withIds = fields => fields.relationId === undefined ? fields : { ...fields, relationId: ids[fields.relationId] ?? fields.relationId,
    ...(fields.targetPropertyId !== undefined && { targetPropertyId: ids[fields.targetPropertyId] ?? fields.targetPropertyId }) };
  try {
    for (const rename of plan.renames) await write('renameProperty', { propertyId: rename.id, name: rename.name });
    for (const change of plan.options) await write('changeOptions', { propertyId: change.id, options: change.options });
    for (const add of plan.adds) {
      const created = await write('addProperty', { name: add.name, kind: add.kind, ...(add.labels.length && { options: optionsOf(add) }),
        ...withIds(add.fields) });
      ids[add.id] = created.id;
    }
    for (const change of plan.kinds) {
      await write('changeProperty', { kind: change.kind, ...(change.labels.length && { options: optionsOf(change) }),
        ...withIds(change.fields), propertyId: change.id });
    }
    for (const view of plan.views) {
      const saved = await write('saveView', { ...(view.id && { viewId: view.id }), name: view.name, kind: view.kind,
        settings: settingsWithIds(view.settings, ids) });
      ids[view.screenId] = saved.id;
    }
    // ビューを消すのは、残すビューを保存した後（最後の 1 つを消さないよう、足すビューが先に入る）
    for (const viewId of plan.deletes) await write('deleteView', { viewId });
    return { ...latest, ids };
  } catch (error) {
    if (!applied) throw error;
    // 1 つ以上は保存済み。残りは保存されていない。画面は読み直して今の定義を見せる（「別の変更が保存されました」）
    fail('CONFLICT', 'Database definition partly saved');
  }
}
