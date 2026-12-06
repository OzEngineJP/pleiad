// ターンの AI の料金を払うワークスペースと、使った人（料金 v2。billing-workspace-design.md §4.3・§4.4）。
//
//   払うワークスペース = 会話が属するワークスペース（会話の info.workspaceId。個人は null）。bot・ルーティンの会話も、
//     作るときに bot のワークスペースを写してある（U-1-8）ので同じ読み方になる。要求の本文・AI の出力・ツールの引数からは決めない
//   使った人 = サーバー側のコードだけが args.actorUid に入れる（共有ホストの受け入れの券の uid は U-1-9）。
//     持ち主が自分の PC で使ったときは入れない（Plus は呼んだ人と同じと読む）。委譲の子・題名・候補・要約・判定・コンピューター・音声は
//     親のターンの使った人を引き継ぐ。Plus は券を出すとき、PC の持ち主が共有した人かを確かめるので、ここで入れた値は使うだけで信用の元にならない
//   source = 管理者の使用量の内訳（会話・bot・ルーティン・内部）。会話の名前も中身も載せない
const SOURCES = new Set(['conversation', 'bot', 'routine', 'internal']);

/**
 * @param {{ workspaceId?: string|null, actorUid?: string|null, bot?: boolean, routine?: boolean, internal?: boolean, purpose?: string }} o
 * @returns {{ tenantId: string|null, actorUid?: string, purpose: string, source: string }}
 */
export function turnBilling({ workspaceId = null, actorUid = null, bot = false, routine = false, internal = false, purpose = 'conversation' } = {}) {
  const source = internal ? 'internal' : routine ? 'routine' : bot ? 'bot' : 'conversation';
  return {
    tenantId: typeof workspaceId === 'string' && workspaceId ? workspaceId : null,
    ...(typeof actorUid === 'string' && actorUid ? { actorUid } : {}),
    purpose, source: SOURCES.has(source) ? source : 'conversation',
  };
}
