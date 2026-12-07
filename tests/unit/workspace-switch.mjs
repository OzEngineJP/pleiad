import { reopenAfterWorkspaceSwitch } from '../../web/workspace-switch.mjs';

export const name = 'workspace-switch';
export const title = 'ワークスペースの切り替え: 前に開いていた会話を開き直すか、空の状態へ倒すか';

export default async function (t) {
  const sessions = [{ id: 'conv-a' }, { id: 'conv-b' }];
  t.ok('一覧にまだある会話は開き直す', reopenAfterWorkspaceSwitch(sessions, 'conv-b') === 'conv-b');
  t.ok('無い・消えている会話は開かない（空の状態へ）', reopenAfterWorkspaceSwitch(sessions, 'gone') === null);
  t.ok('前の会話を知らない（null・空・文字列でない）ときも開かない',
    [null, undefined, '', 42, {}].every(value => reopenAfterWorkspaceSwitch(sessions, value) === null));
  t.ok('一覧がまだ無いときも開かない', reopenAfterWorkspaceSwitch(undefined, 'conv-a') === null);
  t.ok('id の無い行が混ざっていても落ちない', reopenAfterWorkspaceSwitch([null, {}, { id: 'conv-a' }], 'conv-a') === 'conv-a');
}

