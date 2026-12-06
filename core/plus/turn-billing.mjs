// ターンの AI の料金を払うワークスペースと、使った人（料金 v2。billing-workspace-design.md §4.3・§4.4）。
//
//   払うワークスペース = 会話が属するワークスペース（会話の info.workspaceId。個人は null）。bot・ルーティンの会話も、
//     作るときに bot のワークスペースを写してある（U-1-8）ので同じ読み方になる。要求の本文・AI の出力・ツールの引数からは決めない
//   使った人 = サーバー側のコードだけが args.actorUid に入れる（共有ホストの受け入れの券の uid は U-1-9）。
//     持ち主が自分の PC で使ったときは入れない（Plus は呼んだ人と同じと読む）。委譲の子・題名・候補・要約・判定・コンピューター・音声は
//     親のターンの使った人を引き継ぐ。Plus は券を出すとき、PC の持ち主が共有した人かを確かめるので、ここで入れた値は使うだけで信用の元にならない
//   source = 管理者の使用量の内訳（会話・bot・ルーティン・内部）。会話の名前も中身も載せない
//   unavailable = 払う先を読めなかった（会話の記録が読めない・無い、bot の控えが読めない）。個人へ寄せず、Plus への接続が
//     券を取る前に止める（PlusModelError workspace_unavailable）。サーバーのコードはバックエンドごとに分けず、印だけを運ぶ
const SOURCES = new Set(['conversation', 'bot', 'routine', 'internal']);

/**
 * @param {{ workspaceId?: string|null, actorUid?: string|null, bot?: boolean, routine?: boolean, internal?: boolean, purpose?: string, unavailable?: boolean }} o
 * @returns {{ tenantId: string|null, actorUid?: string, purpose: string, source: string, unavailable?: true }}
 */
export function turnBilling({ workspaceId = null, actorUid = null, bot = false, routine = false, internal = false, purpose = 'conversation', unavailable = false } = {}) {
  const source = internal ? 'internal' : routine ? 'routine' : bot ? 'bot' : 'conversation';
  return {
    tenantId: typeof workspaceId === 'string' && workspaceId ? workspaceId : null,
    ...(typeof actorUid === 'string' && actorUid ? { actorUid } : {}),
    purpose, source: SOURCES.has(source) ? source : 'conversation',
    ...(unavailable ? { unavailable: true } : {}),
  };
}

/**
 * 会話のターン・題名・候補の料金の払い先。記録があって workspaceId が無いときだけ個人（null）。
 * 記録が無い・読めない（例外）ときは unavailable（個人へ寄せない。R9）。
 * @param {(id: string) => Promise<{ found: boolean, workspaceId: string|null }>} lookup  conversationWorkspaceLookup
 * @param {string} id  会話の id
 * @param {Parameters<typeof turnBilling>[0]} [o]  workspaceId・unavailable 以外
 */
export async function conversationBilling(lookup, id, o = {}) {
  const { workspaceId: _ignored, unavailable: _unused, ...rest } = o ?? {};     // 払い先は記録からだけ決める
  if (!id) return turnBilling({ ...rest, workspaceId: null });      // 会話の無いターン（まだ作っていない）は個人
  let row = null;
  try { row = await lookup(id); } catch { row = null; }
  if (!row?.found) return turnBilling({ ...rest, workspaceId: null, unavailable: true });
  return turnBilling({ ...rest, workspaceId: row.workspaceId });
}
