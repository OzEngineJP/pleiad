import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { DISPLAY_NAME_MAX, ProfileError, desktopProfileActions, emailLocalPart, mobileProfileActions, personName, personalPlan, validDisplayName } from '../../web/plus-profile.mjs';
import { workspaceList } from '../../core/plus/workspace-operations.mjs';
import { createPlusProfile } from '../../core/plus/profile.mjs';
import { PlusError } from '../../core/plus/client.mjs';

export const name = 'plus-profile';
export const title = '表示名と個人の契約: 値の検査・人に見せる名前の決まり（メールアドレスを出さない）・名前を変える口・/v1/account の形ごとの契約の見分け・ワークスペースの一覧・コメントの自分の作者名';

const UID = 'account-1';
const EMAIL = 'person@example.invalid';
const tenant = { id: 'tenant-1', name: 'Personal', kind: 'personal', own: true, role: 'owner' };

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
  // /v1/account の本物の応答の形ごとの、個人の契約の見分け。
  // 組織の席で Plus を使えるだけの人は、個人の保存先を持たないので none。plan の無い古い応答は、組織の席が無かった時代の Plus なので active。
  const plusPlan = { id: 'plus', name: 'Pleiad Plus' }, noContract = { state: 'none', source: null, contracts: [] };
  const planCases = [
    ['招待', 'active', { status: 'plus', plan: { id: 'internal', name: 'Pleiad Plus（招待）' }, billing: { state: 'invited', source: null, contracts: [] } }],
    ['自分で買った', 'active', { status: 'plus', plan: plusPlan, billing: { state: 'active', source: 'web', contracts: [{ source: 'web', state: 'active' }] } }],
    ['解約予定', 'active', { status: 'plus', plan: plusPlan, billing: { state: 'canceling', source: 'web', contracts: [{ source: 'web', state: 'canceling' }] } }],
    ['支払い失敗（まだ使える）', 'active', { status: 'plus', plan: plusPlan, billing: { state: 'past_due', source: 'web', contracts: [{ source: 'web', state: 'past_due' }] }, personalAccess: { mode: 'active', reason: 'payment_failed' } }],
    ['組織の席だけ', 'none', { status: 'plus', plan: { id: 'organization', name: 'Pleiad Plus (Team)' }, billing: noContract }],
    ['組織の席だけで購入を確認中', 'none', { status: 'plus', plan: { id: 'organization', name: 'Pleiad Plus (Team)' }, billing: { ...noContract, state: 'pending' } }],
    ['猶予中で組織の席がある（personalAccess は返らない）', 'none', { status: 'plus', plan: { id: 'organization', name: 'Pleiad Plus (Team)' }, billing: noContract }],
    ['猶予中', 'grace', { status: 'free', plan: null, billing: noContract, personalAccess: { mode: 'read_only', reason: 'ended', endedAt: '2026-12-01T00:00:00.000Z', readOnlyUntil: '2026-12-31T00:00:00.000Z' } }],
    ['支払い失敗の猶予中', 'grace', { status: 'free', plan: null, billing: noContract, personalAccess: { mode: 'read_only', reason: 'payment_failed', endedAt: '2026-12-01T00:00:00.000Z', readOnlyUntil: '2026-12-31T00:00:00.000Z' } }],
    ['終わった', 'ended', { status: 'free', plan: null, billing: noContract, personalAccess: { mode: 'blocked', reason: 'ended' } }],
    ['支払い失敗のまま終わった', 'ended', { status: 'free', plan: null, billing: noContract, personalAccess: { mode: 'blocked', reason: 'payment_failed' } }],
    ['一度も使っていない', 'none', { status: 'free', plan: null, billing: noContract, personalAccess: { mode: 'blocked', reason: 'never_used' } }],
    ['課金の無い Plus', 'active', { status: 'plus', plan: plusPlan }],
    ['古い Plus（plan も billing も無い）', 'active', { status: 'plus' }],
    ['無料', 'none', { status: 'free', plan: null, billing: noContract }],
    ['停止', 'none', { status: 'disabled', plan: null, billing: noContract }],
  ];
  for (const [label, expected, account] of planCases) t.ok(`個人の契約: ${label}`, personalPlan(account) === expected, `${expected} ${JSON.stringify(account)}`);

  // 値の検査: 文字列を trim して 1〜40 文字（サロゲートペアは 1 文字）。それ以外は捨てる
  t.ok('表示名は trim して返す', validDisplayName('  花子  ') === '花子' && validDisplayName('Hanako Yamada') === 'Hanako Yamada');
  t.ok(`${DISPLAY_NAME_MAX} 文字は通り、${DISPLAY_NAME_MAX + 1} 文字は捨てる`,
    validDisplayName('a'.repeat(40)) === 'a'.repeat(40) && validDisplayName('a'.repeat(41)) === undefined);
  t.ok('サロゲートペア（絵文字）は 1 文字と数える: 40 個は通り、41 個は捨てる',
    validDisplayName('😀'.repeat(40)) === '😀'.repeat(40) && validDisplayName('😀'.repeat(41)) === undefined);
  t.ok('trim したあとで数える（前後の空白は文字数に入らない）', validDisplayName(' ' + 'a'.repeat(40) + ' ') === 'a'.repeat(40));
  t.ok('空・空白だけは捨てる', validDisplayName('') === undefined && validDisplayName('   \n\t ') === undefined);
  t.ok('文字列でない値は捨てる', [undefined, null, 0, 12, true, {}, [], ['a'], { displayName: 'a' }, () => 'a'].every(value => validDisplayName(value) === undefined));

  // 人に見せる名前の決まり（personName）: 決めた名前 → メールの @ より前 → ''。メールアドレスそのものは返さない
  t.ok('名前があれば名前（trim したもの）', personName({ displayName: '  Hanako Yamada ', email: EMAIL }) === 'Hanako Yamada');
  t.ok('名前が無い・不正ならメールの @ より前',
    [undefined, null, '', '   ', 'a'.repeat(41), 42].every(displayName => personName({ displayName, email: EMAIL }) === 'person'));
  t.ok('どちらも無ければ空', personName({}) === '' && personName() === '' && personName({ email: '@example.com' }) === '' && personName({ email: 42 }) === '');
  t.ok('@ より前は Plus と同じく先頭の 64 文字まで（サロゲートペアは 1 文字）',
    emailLocalPart('b'.repeat(70) + '@example.com') === 'b'.repeat(64) && emailLocalPart('😀'.repeat(65) + '@example.com') === '😀'.repeat(64)
    && emailLocalPart('  taro.example@example.test ') === 'taro.example' && emailLocalPart('no-at-sign') === 'no-at-sign');
  const emails = ['person@example.invalid', 'Taro.Example+tag@example.com', ' spaced@example.test ', 'a@b', 'x@example.com@example.com', 'first.last@sub.example.com'];
  t.ok('どんなメールアドレスでも、名前にアドレスそのもの・ドメインは出ない（メールの表示に戻すと落ちる）',
    emails.every(email => {
      const shown = personName({ email });
      const domain = email.trim().split('@').slice(1).join('@');
      return shown && !shown.includes('@') && shown !== email.trim() && !shown.includes(domain);
    }));

  // デスクトップ版の名前の口: core の plusProfileSet へ送り、空は null（初期値へ戻す）。失敗は画面の言葉の種類にする
  const sent = [];
  const shownNames = [];
  const actions = desktopProfileActions(async (command, args) => {
    sent.push([command, args]);
    return { displayName: args.displayName ?? 'Hanako Example' };
  }, name => shownNames.push(name));
  await actions.setName('  Taro Example ');
  await actions.setName('   ');
  t.ok('名前は trim して送り、空白だけは null（初期値へ戻す）を送る',
    JSON.stringify(sent) === JSON.stringify([['plusProfileSet', { displayName: 'Taro Example' }], ['plusProfileSet', { displayName: null }]]));
  t.ok('変えたあと、Plus が返した今の名前で表示を変える', JSON.stringify(shownNames) === JSON.stringify(['Taro Example', 'Hanako Example']));
  const failureOf = async run => { try { await run(); } catch (error) { return error; } return null; };
  const tooLong = await failureOf(() => actions.setName('a'.repeat(DISPLAY_NAME_MAX + 1)));
  t.ok('41 文字は送らずに tooLong', tooLong instanceof ProfileError && tooLong.code === 'tooLong' && sent.length === 2);
  const rejected = await failureOf(() => desktopProfileActions(async () => { throw Object.assign(new Error('x'), { code: 'bad_request' }); }, () => {}).setName('Taro'));
  const broken = await failureOf(() => desktopProfileActions(async () => { throw new Error('offline'); }, () => {}).setName('Taro'));
  t.ok('Plus が値を断ったら invalid、そのほかの失敗は failed', rejected?.code === 'invalid' && broken?.code === 'failed');

  // スマホのアプリの名前の口: 殻の plyRemote.account.profile.set へ同じ規則で送る（空は null）。殻は { displayName } か { status } を返す
  const bridgeSent = [];
  const mobileShown = [];
  const mobile = mobileProfileActions({ set: async name => { bridgeSent.push(name); return { displayName: name ?? 'Hanako Example' }; } },
    name => mobileShown.push(name));
  await mobile.setName('  Taro Example ');
  await mobile.setName('');
  t.ok('スマホ: 名前は trim して殻へ送り、空は null（初期値へ戻す）を送る',
    JSON.stringify(bridgeSent) === JSON.stringify(['Taro Example', null]));
  t.ok('スマホ: 変えたあと、殻（Plus）が返した今の名前で表示を変える', JSON.stringify(mobileShown) === JSON.stringify(['Taro Example', 'Hanako Example']));
  const mobileTooLong = await failureOf(() => mobile.setName('😀'.repeat(DISPLAY_NAME_MAX + 1)));
  t.ok('スマホ: 41 文字（サロゲートペアは 1 字）は殻へ送らずに tooLong', mobileTooLong?.code === 'tooLong' && bridgeSent.length === 2);
  const okFortyEmoji = await failureOf(() => mobile.setName('😀'.repeat(DISPLAY_NAME_MAX)));
  t.ok('スマホ: 40 字の絵文字は送れる', okFortyEmoji === null && bridgeSent.length === 3);
  const statusOf = async result => (await failureOf(() => mobileProfileActions({ set: async () => result }, () => {}).setName('Taro')))?.code;
  const thrown = await failureOf(() => mobileProfileActions({ set: async () => { throw new Error('gone'); } }, () => {}).setName('Taro'));
  t.ok('スマホ: 殻が 400 を返したら invalid、そのほかの状態・空の返事・投げたら failed',
    await statusOf({ status: 400 }) === 'invalid' && await statusOf({ status: 401 }) === 'failed' && await statusOf({ status: 0 }) === 'failed'
      && await statusOf(null) === 'failed' && thrown?.code === 'failed');
  const resetShown = [];
  await mobileProfileActions({ set: async () => ({ displayName: null }) }, name => resetShown.push(name)).setName('');
  t.ok('スマホ: Plus が名前を返さない（null）ときは undefined を渡す（表示はメールの @ より前へ戻る）', resetShown.length === 1 && resetShown[0] === undefined);

  // core の口（plusProfileSet）: Plus の PATCH /v1/account/profile へ本人の uid を付けて送り、返った名前を session に覚えさせる
  const patches = [];
  const noted = [];
  let signed = { signedIn: true, uid: 'u1' };
  const session = {
    snapshot: () => signed,
    noteProfile: (uid, displayName) => noted.push([uid, displayName]),
    client: { request: async (method, path, options) => { patches.push([method, path, options]); return { displayName: options.body.displayName ?? 'Google Name' }; } },
  };
  const core = createPlusProfile({ session });
  t.ok('名前は trim して PATCH /v1/account/profile へ本人の uid 付きで送る',
    (await core.setName({ displayName: ' Taro ' })).displayName === 'Taro' && patches[0][0] === 'PATCH' && patches[0][1] === '/v1/account/profile'
    && JSON.stringify(patches[0][2].body) === JSON.stringify({ displayName: 'Taro' }) && patches[0][2].expectedUid === 'u1'
    && JSON.stringify(noted[0]) === JSON.stringify(['u1', 'Taro']));
  t.ok('null・空白だけは null を送り、Plus が返した初期値を覚える',
    (await core.setName({ displayName: null })).displayName === 'Google Name' && (await core.setName({ displayName: '  ' })).displayName === 'Google Name'
    && patches.slice(1).every(([, , options]) => options.body.displayName === null));
  const coreBad = await Promise.all([core.setName({ displayName: 'a'.repeat(41) }), core.setName({ displayName: 42 }), core.setName({})].map(p => p.catch(error => error)));
  t.ok('41 文字・文字列でない値・値なしは Plus へ送らず 400', coreBad.every(error => error instanceof PlusError && error.status === 400) && patches.length === 3);
  signed = { signedIn: false };
  const coreOut = await core.setName({ displayName: 'Taro' }).catch(error => error);
  t.ok('ログアウト中は 401', coreOut instanceof PlusError && coreOut.status === 401 && patches.length === 3);

  // ワークスペースの一覧（切り替えの個人の頭文字）。displayName は付いたときだけ載せる
  const base = { uid: UID, email: EMAIL, tenants: [tenant], current: tenant.id };
  t.ok('一覧は displayName を付けたときだけ載せる（古い Plus の応答は email だけ）',
    workspaceList({ ...base, displayName: '花子' }).displayName === '花子'
    && !('displayName' in workspaceList(base)) && workspaceList(base).email === EMAIL);

  // コメントの自分の作者名: 名前があれば名前、無ければメールの @ より前。ほかの人の行と保存済みの行は触らない
  const named = reader({ displayName: '花子' }, rows);
  t.ok('自分のコメントの作者は、表示名があればその名前（ほかの人は Plus の authorName、authorName の無い行は uid のまま）',
    JSON.stringify(await named.authors()) === JSON.stringify(['花子', 'hanako.yamada', 'older-plus-member']));

  // 表示名を決めていなければ、Plus が自分の行にも付ける authorName（メールの @ より前）。メールアドレスそのものは出さない
  const old = reader({}, rows);
  t.ok('displayName が無ければ、自分の作者名は Plus の authorName（ほかの人と同じ決まり）',
    JSON.stringify(await old.authors()) === JSON.stringify(['person', 'hanako.yamada', 'older-plus-member']));
  // authorName を付けない前の版の Plus の行も、自分のものはメールの @ より前（メールアドレスそのものは出さない）
  const legacyRows = [{ id: 'c1', author: UID, body: 'mine' }, ...rows.slice(1)];
  t.ok('authorName の無い前の版の Plus の行は、自分のものだけメールの @ より前',
    JSON.stringify(await reader({}, legacyRows).authors()) === JSON.stringify(['person', 'hanako.yamada', 'older-plus-member']));

  for (const [label, bad] of [['空白だけ', '   '], ['41 文字', 'a'.repeat(41)], ['文字列でない値', 42], ['null', null]]) {
    t.ok(`表示名が不正（${label}）なら Plus の authorName（無ければメールの @ より前）のまま`,
      (await reader({ displayName: bad }, rows).authors())[0] === 'person' && (await reader({ displayName: bad }, legacyRows).authors())[0] === 'person');
  }
  t.ok('どの行の作者にもメールアドレスは出ない',
    [...await reader({}, legacyRows).authors(), ...await reader({ displayName: '   ' }, rows).authors()].every(author => !String(author).includes('@')));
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
