import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { DISPLAY_NAME_MAX, validDisplayName } from '../../web/plus-profile.mjs';
import { workspaceList } from '../../core/plus/workspace-operations.mjs';

export const name = 'plus-profile';
export const title = '表示名（profileChanged）: 値の検査・ワークスペースの一覧・コメントの自分の作者名（決めた名前 → Plus の authorName → 前の版の Plus ではメール）';

const UID = 'account-1';
const EMAIL = 'person@example.invalid';
const tenant = { id: 'tenant-1', name: 'Personal', kind: 'personal', role: 'owner' };

/** Plus の口の代わり。comments が Plus の listComments の答え（範囲なし。文書は開かない）。account は GET /session の応答 */
function reader(account, comments = []) {
  const session = { manifest: {}, account: { uid: UID, email: EMAIL, tenants: [tenant], ...account }, tenant };
  const app = {
    writable: true,
    loadSession: async () => session,
    loadScope: async () => ({ scope: { tenantId: tenant.id, workspaceId: 'w-1' }, csrf: 'csrf' }),
    workspaceRequest: async operation => {
      if (operation === 'listComments') return comments.map(comment => ({ ...comment }));
      throw new Error('unexpected ' + operation);
    },
    syncRequest: async () => { throw new Error('unexpected sync'); },
  };
  const { requestWorkspace } = createPlusWorkspaceReader(app, { location: undefined });
  return { session, authors: async () => (await requestWorkspace('listComments', { pageId: 'p' })).map(comment => comment.author), requestWorkspace };
}

const rows = [
  { id: 'c1', author: UID, authorName: 'person', body: 'mine' },
  { id: 'c2', author: 'someone-else', authorName: 'hanako.yamada', body: 'other' },
  { id: 'c3', author: 'older-plus-member', body: 'no authorName' },
];

export default async function (t) {
  // 値の検査: 文字列を trim して 1〜40 文字（サロゲートペアは 1 文字）。それ以外は捨てる
  t.ok('表示名は trim して返す', validDisplayName('  花子  ') === '花子' && validDisplayName('Hanako Yamada') === 'Hanako Yamada');
  t.ok(`${DISPLAY_NAME_MAX} 文字は通り、${DISPLAY_NAME_MAX + 1} 文字は捨てる`,
    validDisplayName('a'.repeat(40)) === 'a'.repeat(40) && validDisplayName('a'.repeat(41)) === undefined);
  t.ok('サロゲートペア（絵文字）は 1 文字と数える: 40 個は通り、41 個は捨てる',
    validDisplayName('😀'.repeat(40)) === '😀'.repeat(40) && validDisplayName('😀'.repeat(41)) === undefined);
  t.ok('trim したあとで数える（前後の空白は文字数に入らない）', validDisplayName(' ' + 'a'.repeat(40) + ' ') === 'a'.repeat(40));
  t.ok('空・空白だけは捨てる', validDisplayName('') === undefined && validDisplayName('   \n\t ') === undefined);
  t.ok('文字列でない値は捨てる', [undefined, null, 0, 12, true, {}, [], ['a'], { displayName: 'a' }, () => 'a'].every(value => validDisplayName(value) === undefined));

  // ワークスペースの一覧（切り替えの個人の頭文字）。displayName は付いたときだけ載せる
  const base = { uid: UID, email: EMAIL, tenants: [tenant], current: tenant.id };
  t.ok('一覧は displayName を付けたときだけ載せる（古い Plus の応答は email だけ）',
    workspaceList({ ...base, displayName: '花子' }).displayName === '花子'
    && !('displayName' in workspaceList(base)) && workspaceList(base).email === EMAIL);

  // コメントの自分の作者名: 名前があれば名前、無ければメール。ほかの人の行と保存済みの行は触らない
  const named = reader({ displayName: '花子' }, rows);
  t.ok('自分のコメントの作者は、表示名があればその名前（ほかの人は Plus の authorName、authorName の無い行は uid のまま）',
    JSON.stringify(await named.authors()) === JSON.stringify(['花子', 'hanako.yamada', 'older-plus-member']));

  // 表示名を決めていなければ、Plus が自分の行にも付ける authorName（メールの @ より前）。メールアドレスそのものは出さない
  const old = reader({}, rows);
  t.ok('displayName が無ければ、自分の作者名は Plus の authorName（ほかの人と同じ決まり）',
    JSON.stringify(await old.authors()) === JSON.stringify(['person', 'hanako.yamada', 'older-plus-member']));
  // authorName を付けない前の版の Plus の行だけ、今までどおり自分のメール
  const legacyRows = [{ id: 'c1', author: UID, body: 'mine' }, ...rows.slice(1)];
  t.ok('authorName の無い前の版の Plus の行は、自分のものだけメール',
    JSON.stringify(await reader({}, legacyRows).authors()) === JSON.stringify([EMAIL, 'hanako.yamada', 'older-plus-member']));

  for (const [label, bad] of [['空白だけ', '   '], ['41 文字', 'a'.repeat(41)], ['文字列でない値', 42], ['null', null]]) {
    t.ok(`表示名が不正（${label}）なら Plus の authorName（無ければメール）のまま`,
      (await reader({ displayName: bad }, rows).authors())[0] === 'person' && (await reader({ displayName: bad }, legacyRows).authors())[0] === EMAIL);
  }
  t.ok('前後の空白は落として使う', (await reader({ displayName: '  花子 ' }, rows).authors())[0] === '花子');

  // profileChanged は session.account.displayName を書き換える。GET /session を読み直さなくても、次に読むときから新しい名前になる
  const changing = reader({}, rows);
  t.ok('名前を決める前は Plus の authorName', (await changing.authors())[0] === 'person');
  changing.session.account.displayName = '太郎';
  t.ok('session.account.displayName を書き換えると、次の読み取りから新しい名前になる（読み直しなし）', (await changing.authors())[0] === '太郎');
  changing.session.account.displayName = '次郎';
  t.ok('もう一度変えても次の読み取りから反映される', (await changing.authors())[0] === '次郎');
  t.ok('ほかの人の行と authorName の無い行は名前を変えても同じ',
    JSON.stringify((await changing.authors()).slice(1)) === JSON.stringify(['hanako.yamada', 'older-plus-member']));

  // 切り替えの一覧（workspaces）も、有効な名前だけ載せる
  const listed = await reader({ displayName: '花子' }).requestWorkspace('workspaces', {});
  t.ok('workspaces の答えに表示名が載る', listed.displayName === '花子' && listed.email === EMAIL && listed.items.length === 1);
  const unnamed = await reader({}).requestWorkspace('workspaces', {});
  t.ok('名前が無い・不正なら workspaces の答えに displayName を載せない',
    !('displayName' in unnamed) && !('displayName' in await reader({ displayName: '   ' }).requestWorkspace('workspaces', {})));

  // データベースのユーザーの列: Plus が名前を返さない人（退会・未解決）は '' にして、画面は生の識別子でなく「メンバー」と出す
  const database = { id: 'db-1', properties: [{ id: 'owner', name: '担当', kind: 'person' }, { id: 'note', name: 'メモ', kind: 'text' }], views: [] };
  const viewRows = [{ id: 'r1', title: 'a', cells: { owner: 'user-1', note: 'メモ' } }, { id: 'r2', title: 'b', cells: { owner: 'user-9' } },
    { id: 'r3', title: 'c', cells: { owner: 'user-2' } }, { id: 'r4', title: 'd', cells: { owner: 'user-8' } }];
  const peopleApp = { loadSession: async () => ({ account: { uid: UID, tenants: [tenant] }, tenant }),
    workspaceRequest: async (operation, input) => {
      if (operation === 'getView') return { view: { id: 'v', kind: 'table', name: 'v', settings: {} }, rows: structuredClone(viewRows), nextOffset: null,
        people: { 'user-1': { id: 'user-1', displayName: 'Hanako Yamada' }, 'user-2': { id: 'user-2' }, 'user-8': { id: 'user-8', displayName: 'user-8' } } };
      if (operation === 'getDatabase') return database;
      if (operation === 'getRow') return { ...structuredClone(viewRows.find(row => row.id === input.id)), databaseId: 'db-1', people: {} };
      throw new Error('unexpected ' + operation);
    } };
  const peopleReader = createPlusWorkspaceReader(peopleApp, { location: undefined });
  const view = await peopleReader.requestWorkspace('getView', { databaseId: 'db-1', viewId: 'v' });
  t.ok('ユーザーの列: 名前のある人は名前、名前の無い人と Plus が返さない人は空、名前が値そのままの人は載せない（画面が手入力の名前か識別子かを見分ける）（画面は「メンバー」）。ほかの列の値は名前に混ぜない',
    view.relatedTitles['user-1'] === 'Hanako Yamada' && view.relatedTitles['user-2'] === '' && view.relatedTitles['user-9'] === ''
    && !Object.hasOwn(view.relatedTitles, 'user-8')
    && !Object.hasOwn(view.relatedTitles, 'メモ'));
  const row = await peopleReader.requestWorkspace('getRow', { id: 'r2', includeValues: true });
  t.ok('1 行だけ読んでも（行の詳細）、名前の分からない人は空', row.relatedTitles['user-9'] === '');
}
