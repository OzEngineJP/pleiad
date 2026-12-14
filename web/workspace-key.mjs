// 「個人」の書き方と、自分の個人の決め方を、ここだけに置く（画面と core の両方が読む。依存を持たない）。
//
// 記録（会話・チャンネル・bot・ルーティン）が属するワークスペースの鍵は 'personal' か組織の uuid の 2 通りだけ。
// 保存のデータは、個人を欄なし・null・undefined・''・'personal' のどれでも持ちうる。これを 'personal' と読むのは recordWorkspace だけ。
// 新しく書く値の個人の形（欄なし）も、この module の storedWorkspace だけが決める（古い版と中継の相手が読める形を変えない）。
//
// 自分の個人は、Plus が行に付ける own（personal_uid が自分）で決める。kind==='personal' は他人の個人に入った guest の行にも付くので、
// kind や並び順では決めない。own の無い行（Plus が付ける前の返り値）は、自分の個人が無いものとして扱う。他人の個人へは倒れない。
// lint（scripts/lint-workspace-key.mjs）が、この module の外での kind==='personal' の比べ・?? 'personal'・ワークスペースの null の既定値を止める。

/** 個人のワークスペースの鍵（持ち主の個人だけを指す） */
export const PERSONAL = 'personal';

/**
 * 記録が属するワークスペースの鍵。'personal' か組織の id。
 * @param {{ workspaceId?: string | null } | null | undefined} record 会話なら info、チャンネル・bot・ルーティンならその記録
 * @returns {string}
 */
export function recordWorkspace(record) {
  const id = record?.workspaceId;
  return typeof id === 'string' && id && id !== PERSONAL ? id : PERSONAL;
}

/** 記録が、呼んだ側が渡した workspaceId（null・undefined・'personal' は個人）の所に属するか */
export function inWorkspace(record, workspaceId) {
  return recordWorkspace(record) === recordWorkspace({ workspaceId });
}

/** 2 つの記録（または { workspaceId } の組）が同じワークスペースか */
export function sameWorkspace(a, b) {
  return recordWorkspace(a) === recordWorkspace(b);
}

/** 組織（持ち主の個人以外）の鍵か */
export function isOrg(key) {
  return typeof key === 'string' && key !== '' && key !== PERSONAL;
}

/** 保存・ほかの版へ渡す値。個人は欄を持たない形（null）、組織は id */
export function storedWorkspace(key) {
  return isOrg(key) ? key : null;
}

/** Plus の行（/v1/tenants・/session の tenants・切り替えの一覧の行）が、ログイン中の人自身の個人か */
export function isOwnPersonal(row) {
  return row?.own === true;
}

/** 自分の個人の行。無ければ null（他人の個人・先頭の行へは倒さない）。rows は行の配列か { tenants } */
export function ownPersonalTenant(rows) {
  const list = Array.isArray(rows) ? rows : rows?.tenants;
  return Array.isArray(list) ? list.find(isOwnPersonal) ?? null : null;
}

/** 行の、ワークスペースとしての種類。自分の個人だけ 'personal'。組織と、guest として入っている他人の個人は 'organization' */
export function tenantKind(row) {
  return isOwnPersonal(row) ? 'personal' : 'organization';
}

/** 行の、記録の鍵（自分の個人は 'personal'、それ以外は行の id） */
export function tenantWorkspace(row) {
  return isOwnPersonal(row) ? PERSONAL : row.id;
}

/** 一覧の項目・画面が持つ kind（tenantKind の結果）が、自分の個人か */
export function isPersonalKind(kind) {
  return kind === PERSONAL;
}
