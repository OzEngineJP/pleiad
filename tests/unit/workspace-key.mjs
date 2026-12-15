// ワークスペースの鍵（web/workspace-key.mjs）。
// 記録の鍵は 'personal' か組織の id の 2 通り。自分の個人は Plus が行に付ける own で決める。
// guest として他人の個人に入っている人には kind:'personal' の行が複数出て、並びも保証されない。どの選び方も自分の個人を返す。
import {
  PERSONAL, inWorkspace, isOrg, isOwnPersonal, isPersonalKind, ownPersonalTenant, recordWorkspace, sameWorkspace, storedWorkspace, tenantKind, tenantWorkspace,
} from '../../web/workspace-key.mjs';
import { personalTenantId } from '../../core/plus/cloud-desktop.mjs';
import { conversationWorkspaceOfTenant } from '../../core/plus/workspace-selection.mjs';

export const name = 'workspace-key';
export const title = 'ワークスペースの鍵: 個人の書き方は 1 つ、自分の個人は own で決める（他人の個人が先頭でも取り違えない）';

const OTHER = '11111111-1111-4111-8111-111111111111';
const MINE = '22222222-2222-4222-8222-222222222222';
const ORG = '33333333-3333-4333-8333-333333333333';

export default async function (t) {
  // 記録の鍵: 保存のデータの個人は null・undefined・欄なし・''・'personal' のどれでもよく、読むときに 'personal' に揃える
  for (const record of [null, undefined, {}, { workspaceId: null }, { workspaceId: undefined }, { workspaceId: '' }, { workspaceId: 'personal' }]) {
    t.ok(`個人の記録の鍵は personal: ${JSON.stringify(record)}`, recordWorkspace(record) === PERSONAL);
  }
  t.ok('組織の記録の鍵は組織の id', recordWorkspace({ workspaceId: ORG }) === ORG);
  t.ok('書き戻す形: 個人は null（保存の形は変えない）、組織は id', storedWorkspace(PERSONAL) === null && storedWorkspace(ORG) === ORG && storedWorkspace(undefined) === null);
  t.ok('どの形の個人も同じ所に属し、組織の記録は個人に属さない',
    inWorkspace({}, PERSONAL) && inWorkspace({ workspaceId: null }, null) && inWorkspace({ workspaceId: 'personal' }, undefined)
    && !inWorkspace({ workspaceId: ORG }, PERSONAL) && inWorkspace({ workspaceId: ORG }, ORG) && !inWorkspace({}, ORG));
  t.ok('sameWorkspace / isOrg', sameWorkspace({}, { workspaceId: 'personal' }) && sameWorkspace({ workspaceId: ORG }, { workspaceId: ORG }) && !sameWorkspace({ workspaceId: ORG }, null) && isOrg(ORG) && !isOrg(PERSONAL) && !isOrg(null));

  // guest の人: 他人の個人が先頭、自分の個人が後ろ。どの選び方も自分の個人を返す
  const guestFirst = [
    { id: OTHER, kind: 'personal', role: 'guest', own: false },
    { id: ORG, kind: 'organization', role: 'member', own: false },
    { id: MINE, kind: 'personal', role: 'owner', own: true },
  ];
  const mineFirst = [guestFirst[2], guestFirst[0], guestFirst[1]];
  for (const [label, rows] of [['他人の個人が先頭', guestFirst], ['自分の個人が先頭', mineFirst]]) {
    t.ok(`${label}: ownPersonalTenant は自分の個人`, ownPersonalTenant(rows)?.id === MINE && ownPersonalTenant({ tenants: rows })?.id === MINE);
    t.ok(`${label}: クラウドの personalTenantId は自分の個人`, personalTenantId(rows) === MINE && personalTenantId({ tenants: rows }) === MINE);
    t.ok(`${label}: 自分の個人の行だけ種類が personal・会話の鍵が個人`,
      rows.filter(row => tenantKind(row) === 'personal').map(row => row.id).join() === MINE
      && rows.filter(row => conversationWorkspaceOfTenant(row) === null).map(row => row.id).join() === MINE
      && rows.filter(row => isOwnPersonal(row)).map(row => row.id).join() === MINE);
    t.ok(`${label}: 他人の個人は組織と同じく tenant の id が会話の鍵`,
      conversationWorkspaceOfTenant(rows.find(row => row.id === OTHER)) === OTHER && tenantWorkspace(rows.find(row => row.id === OTHER)) === OTHER
      && tenantWorkspace(rows.find(row => row.id === MINE)) === PERSONAL);
  }
  t.ok('自分の個人が無い人（guest だけ）は null。他人の個人へ落ちない',
    ownPersonalTenant([guestFirst[0], guestFirst[1]]) === null && personalTenantId([guestFirst[0]]) === null && ownPersonalTenant(null) === null && ownPersonalTenant([]) === null);
  t.ok('own の無い行は自分の個人ではない（kind:personal だけでは決めない）', !isOwnPersonal({ id: MINE, kind: 'personal', role: 'owner' }) && !isOwnPersonal(null) && !isOwnPersonal(undefined));
  t.ok('種類の語（isPersonalKind）', isPersonalKind('personal') && !isPersonalKind('organization') && !isPersonalKind(undefined));
}
