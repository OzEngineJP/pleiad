// 秘密情報と変数の層（core/secrets.mjs。docs/specs/host.md の秘密情報の節）。LLM もネットワークも使わない。
//   - API キーを種類の 1 つ（kind: apiKey）として一覧に並べる。値・名前・使い先（uses）・API キーの台帳の印は変えない（api-keys.json をバイト列ごと保つ）
//   - アカウントの層: 作る・一覧・この PC の層が同じ名前を上書きし、外すとアカウントの層に戻る。範囲の勝ち負け
//   - 層を移す（新しい id・値を保つ・値を読めなければ断る・先に移す先へ書く）。.env の取り込みの層
//   - 壊れた・空の・欠けた台帳: 上書きしない・この PC の層は動く・同期の口は全部止める。前の版へ戻しても読める形
//   - 同期の口（scan / apply / remove）: 決まった形のバイト列・暗号化できない起動では受けた値を置かない・形の違うものと
//     この PC の層の id を断る・別のアカウントでは止める・値の欠けた項目は上げない
//   - AI の門（アカウントの層を作れない・変えられない・消せない・移せない・同じ名前で隠せない）
//   - 値がログ・エラー文・一覧・AI の一覧・env の説明・変更の知らせ・台帳のファイル・値の置き場（暗号化したもの）に出ない
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSecrets } from '../../core/secrets.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { createApiKeys } from '../../core/api-keys.mjs';
import { createCompatEndpoints } from '../../core/compat-endpoints.mjs';

export const name = 'secrets-layers';
export const title = '秘密情報の層: API キーを一覧へまとめる（台帳は変えない）・アカウントの層・この PC が上書き／外すと戻る・層を移す・壊れた台帳・前の版・同期の口・AI の門・値を出さない';

const rand = () => crypto.randomBytes(6).toString('hex');
const H_SECRET = `h-secret-${rand()}-value`;
const A_SECRET = `a-secret-${rand()}-value`;
const A_PASSWORD = `a-pass-${rand()}-word`;
const MOVE_SECRET = `move-secret-${rand()}-v`;
const IMPORT_SECRET = `import-secret-${rand()}-v`;
const SYNC_NEXT_SECRET = `sync-next-${rand()}-v`;
const KEY = `sk-or-v1-${rand()}${'k'.repeat(24)}`;
const SECRETS = [H_SECRET, A_SECRET, A_PASSWORD, MOVE_SECRET, IMPORT_SECRET, SYNC_NEXT_SECRET, KEY];
const UID = 'uid-layers-1';
const UID2 = 'uid-layers-2';

/** 試験用の暗号器（AES-GCM。鍵は起動ごとの乱数）。off にすると暗号化できない起動（暗号化済みの値は読めない）になる */
function testCipher() {
  const key = crypto.randomBytes(32);
  const c = {
    on: true,
    async status() { return c.on ? { encrypted: true, backend: 'test' } : { encrypted: false, backend: 'none' }; },
    async encrypt(text) {
      const iv = crypto.randomBytes(12);
      const ci = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([ci.update(text, 'utf8'), ci.final()]);
      return Buffer.concat([iv, ci.getAuthTag(), body]).toString('base64');
    },
    async decrypt(data) {
      const b = Buffer.from(data, 'base64');
      const de = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      de.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([de.update(b.subarray(28)), de.final()]).toString('utf8');
    },
  };
  return c;
}

/** 文字列に、どれかの値（そのまま・base64・JSON の中の書き方）が出ていれば、その値の頭を返す */
const leakIn = (text) => {
  for (const v of SECRETS) {
    for (const form of [v, Buffer.from(v).toString('base64'), JSON.stringify(v).slice(1, -1)]) if (text.includes(form)) return v.slice(0, 8);
  }
  return null;
};
const exists = f => fs.stat(f).then(() => true, () => false);

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-secrets-layers-')));
  const proj = path.join(scratch, 'proj');
  const sub = path.join(proj, 'sub');
  await fs.mkdir(sub, { recursive: true });
  const seen = [];   // 値が出てはいけないもの（ログ・エラー文・返り値・知らせ）を全部ためる
  const logs = [];
  const log = (line, f) => { logs.push(`${line} ${JSON.stringify(f ?? {})}`); };
  const rejects = async (p) => { try { await p; return null; } catch (e) { seen.push(String(e?.message ?? e)); return e; } };
  const keep = (x) => { seen.push(JSON.stringify(x)); return x; };

  try {
    // ================= API キーの台帳（本物の core/api-keys.mjs）=================
    const dataDir = path.join(scratch, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    const cipher = testCipher();
    const wireKeys = () => {
      const keyStore = createSecretStore({ file: path.join(dataDir, 'api-key-secrets.json'), cipher });
      const compat = createSecretStore({ file: path.join(dataDir, 'compat-endpoint-secrets.json'), cipher });
      const voice = createSecretStore({ file: path.join(dataDir, 'voice-secrets.json'), cipher });
      let eps;
      const apiKeys = createApiKeys({ dataDir, secrets: keyStore, legacy: { compat, voice }, endpoints: () => eps, log });
      eps = createCompatEndpoints({ dataDir, secrets: compat, apiKeys });
      return apiKeys;
    };
    const first = wireKeys();
    await first.init();
    const { id: keyId } = await first.add({ provider: 'openrouter', label: 'OpenRouter', key: KEY });
    await first.setUse('voice', keyId);   // 人が通話の使い先を選んだ印（voicePicked）が台帳に付く
    // 後の版が足す台帳の印を、知らない欄として置いておく。秘密情報の操作のあとも、選んだ印と一緒に残ることを見る
    const apiFile = path.join(dataDir, 'api-keys.json');
    const apiLedger = JSON.parse(await fs.readFile(apiFile, 'utf8'));
    apiLedger.laterMark = { from: 'later-version' };
    await fs.writeFile(apiFile, JSON.stringify(apiLedger, null, 2) + '\n');
    const apiBytes = await fs.readFile(apiFile);
    const apiKeys = wireKeys();

    // ================= 秘密情報の置き場 =================
    let uid = UID;
    const changes = [];
    const values = createSecretStore({ file: path.join(dataDir, 'secret-values.json'), cipher });
    const store = createSecrets({ dataDir, values, apiKeys: () => apiKeys, accountUid: () => uid, log, onChange: c => changes.push(c) });
    await store.init();
    t.ok('台帳が無い起動: 一覧と env を読んでも、アカウントの層の台帳のファイルを作らない',
      (await store.list()).rows.length === 1 && (await store.envFor(proj)).entries.length === 0 && !(await exists(store.accountFile)));

    // ---- API キーを種類の 1 つとして並べる
    const first0 = keep(await store.list());
    const keyRow = first0.rows.find(r => r.id === keyId);
    t.ok('API キーは一覧の行（kind: apiKey・layer: host）に、名前・提供元・使い先（uses）と一緒に並ぶ',
      keyRow?.kind === 'apiKey' && keyRow.layer === 'host' && keyRow.label === 'OpenRouter' && keyRow.provider === 'openrouter'
      && keyRow.uses.some(u => u.kind === 'voice'), JSON.stringify(keyRow));
    t.ok('一覧の行に API キーの値は無い', !('value' in (keyRow ?? {})) && !leakIn(JSON.stringify(first0)));
    await store.setKeyUse(keyId, { env: { name: 'OPENROUTER_API_KEY', scope: 'all' }, note: 'シェル用' });
    const keyEnv = await store.envFor(proj);
    t.ok('API キーの使い道（環境変数）は、値を API キーの置き場から読んで渡す', keyEnv.vars.OPENROUTER_API_KEY === KEY
      && keep(keyEnv.entries).some(e => e.name === 'OPENROUTER_API_KEY' && e.kind === 'apiKey' && e.secret === true));

    // ================= アカウントの層 =================
    const aTok = await store.create({ kind: 'secret', label: 'TOKEN', value: A_SECRET, env: { name: 'TOKEN', scope: 'all' } }, { layer: 'account' });
    const aLogin = await store.create({ kind: 'login', label: 'Example', username: 'me', password: A_PASSWORD, sites: ['example.com'] }, { layer: 'account' });
    const aDbAll = await store.create({ kind: 'var', label: 'DB_URL', value: 'db-account-all', env: { name: 'DB_URL', scope: 'all' } }, { layer: 'account' });
    const aDbSub = await store.create({ kind: 'var', label: 'DB_URL sub', value: 'db-account-sub', env: { name: 'DB_URL', scope: { folders: [sub] } } }, { layer: 'account' });
    keep([aTok, aLogin, aDbAll, aDbSub]);
    const accLedger = JSON.parse(await fs.readFile(store.accountFile, 'utf8'));
    t.ok('アカウントの層は別の台帳（secrets-account.json）に、今のアカウントに結んで置く', accLedger.version === 1 && accLedger.owner === UID && accLedger.items.length === 4);
    t.ok('アカウントの層の値は account:<id> に salt と一緒に置く（この PC の層の item: とは別）',
      (await values.keys('account:')).length === 2 && !(await values.keys('item:')).includes(`item:${aTok.id}`)
      && /^[a-f0-9]{32}$/.test((await values.get(`account:${aTok.id}`))?.salt ?? ''));
    let env = await store.envFor(proj);
    t.ok('アカウントの層だけなら、その値を渡す', env.vars.TOKEN === A_SECRET && env.entries.find(e => e.name === 'TOKEN')?.layer === 'account');
    t.ok('同じ層の中では深いフォルダーが勝つ（proj/sub ではフォルダーの値、proj ではすべての値）',
      (await store.envFor(sub)).vars.DB_URL === 'db-account-sub' && env.vars.DB_URL === 'db-account-all');
    t.ok('ログイン情報はアカウントの層からもサイトで入れられる（origin を確かめる）',
      (await store.loginFor(aLogin.id, 'https://www.example.com')).password === A_PASSWORD
      && (await rejects(store.loginFor(aLogin.id, 'https://evil.example.net')))?.code === 'SITE_MISMATCH');

    // ---- この PC の層が上書きし、外すと戻る
    const hTok = await store.create({ kind: 'secret', label: 'TOKEN', value: H_SECRET, env: { name: 'TOKEN', scope: 'all' } });
    env = await store.envFor(proj);
    t.ok('この PC の層の同じ名前が、アカウントの層を上書きする', env.vars.TOKEN === H_SECRET && env.entries.find(e => e.name === 'TOKEN')?.layer === 'host');
    const rows = keep(await store.list()).rows;
    t.ok('一覧に上書きの印が両方に付く（overrides / overriddenBy）',
      rows.find(r => r.id === hTok.id)?.overrides?.includes(aTok.id) && rows.find(r => r.id === aTok.id)?.overriddenBy?.includes(hTok.id));
    const hDb = await store.create({ kind: 'var', label: 'DB_URL', value: 'db-host-all', env: { name: 'DB_URL', scope: 'all' } });
    t.ok('層は深さより強い: この PC の層の「すべて」が、アカウントの層のフォルダーにも勝つ', (await store.envFor(sub)).vars.DB_URL === 'db-host-all');
    await store.remove(hTok.id);
    await store.remove(hDb.id);
    env = await store.envFor(proj);
    t.ok('この PC の層の項目を外すと、アカウントの層の値に戻る（消えない）', env.vars.TOKEN === A_SECRET && (await store.envFor(sub)).vars.DB_URL === 'db-account-sub'
      && (await values.get(`account:${aTok.id}`))?.value === A_SECRET);

    // ---- 層を移す
    const hMove = await store.create({ kind: 'secret', label: 'MOVE_ME', value: MOVE_SECRET, env: { name: 'MOVE_ME', scope: { folders: [proj] } } });
    const moved = keep(await store.update(hMove.id, { layer: 'account' }));
    t.ok('層を移すと新しい id になり、元の id を movedFrom で返す', moved.id !== hMove.id && moved.movedFrom === hMove.id && moved.item.layer === 'account'
      && moved.leftAccount === undefined);
    t.ok('移した値は移した先で読め、元の項目と値は消える', (await store.envFor(proj)).vars.MOVE_ME === MOVE_SECRET && store.known(hMove.id) === null
      && (await values.get(`item:${hMove.id}`)) === undefined && /^[a-f0-9]{32}$/.test((await values.get(`account:${moved.id}`))?.salt ?? ''));
    // アカウントの層からこの PC の層へ移すと、アカウントから外れる（ほかの PC からは消える）。人が確かめた印が無ければ何も変えない
    const hostRows = async () => (await store.list()).rows.filter(r => r.layer === 'host').map(r => r.id).sort().join(',');
    const hostBefore = await hostRows();
    const itemKeysBefore = (await values.keys('item:')).sort().join(',');
    const noLeave = await rejects(store.update(moved.id, { layer: 'host' }));
    t.ok('アカウントの層からこの PC の層へ移すのは、確かめの印（leaveAccount）が無ければ断る（LEAVES_ACCOUNT）。項目・値・この PC の層は変わらない',
      noLeave?.code === 'LEAVES_ACCOUNT' && store.known(moved.id)?.layer === 'account' && (await values.get(`account:${moved.id}`))?.value === MOVE_SECRET
      && (await hostRows()) === hostBefore && (await values.keys('item:')).sort().join(',') === itemKeysBefore, noLeave?.code ?? 'moved');
    const back = keep(await store.update(moved.id, { layer: 'host', leaveAccount: true }));
    t.ok('確かめの印を付ければ移し、アカウントから外れたこと（leftAccount）を返す', back.leftAccount === true && back.movedFrom === moved.id && back.item.layer === 'host'
      && store.known(moved.id) === null);
    t.ok('この PC の層へ戻すこともでき、salt は落とす', (await values.get(`item:${back.id}`))?.value === MOVE_SECRET
      && !('salt' in ((await values.get(`item:${back.id}`)) ?? {})) && (await values.get(`account:${moved.id}`)) === undefined);
    const hLost = await store.create({ kind: 'secret', label: 'LOST', value: 'lost-value-123456' });
    await values.delete(`item:${hLost.id}`);
    const unreadable = await rejects(store.update(hLost.id, { layer: 'account' }));
    t.ok('値を読めない項目は移さない（VALUE_UNREADABLE）。元の項目は残る', unreadable?.code === 'VALUE_UNREADABLE' && store.known(hLost.id)?.layer === 'host');
    await store.remove(hLost.id);
    await store.remove(back.id);

    // ---- ドライブの根（Windows の C:\・POSIX の /）を渡す場所にしても、読み直し・層を移すで渡す場所を落とさない
    const root = path.parse(proj).root;
    const rootNorm = root.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
    const rootScope = JSON.stringify({ folders: [rootNorm] });
    const hRoot = await store.create({ kind: 'var', label: 'ROOT_HOST', value: 'root-host', env: { name: 'ROOT_HOST', scope: { folders: [root] } } });
    const reread = createSecrets({ dataDir, values, apiKeys: () => apiKeys, accountUid: () => uid, log });
    await reread.init();
    t.ok('ドライブの根を渡す場所にしたこの PC の項目は、台帳を読み直しても渡す場所を保つ',
      JSON.stringify(reread.known(hRoot.id)?.env?.scope ?? null) === rootScope && (await reread.envFor(proj)).vars.ROOT_HOST === 'root-host',
      JSON.stringify(reread.known(hRoot.id)?.env ?? null));
    const rootToAcc = await store.update(hRoot.id, { layer: 'account' });
    t.ok('ドライブの根を渡す場所にした項目をアカウントの層へ移しても、渡す場所を保つ', JSON.stringify(rootToAcc.item.env?.scope ?? null) === rootScope);
    const rootBack = await store.update(rootToAcc.id, { layer: 'host', leaveAccount: true }).catch(e => e);
    t.ok('ドライブの根を渡す場所にしたアカウントの項目をこの PC の層へ移しても、渡す場所を落とさない',
      JSON.stringify(rootBack?.item?.env?.scope ?? null) === rootScope && (await store.envFor(proj)).vars.ROOT_HOST === 'root-host',
      JSON.stringify(rootBack?.item?.env ?? rootBack?.code ?? null));
    if (rootBack?.id) await store.remove(rootBack.id);
    // ほかの OS の根（Windows では /、POSIX では C:）は、この PC の層に置けないので断り、元の項目を残す
    const otherRoot = path.sep === '\\' ? '/' : 'C:\\';
    const aOther = await store.create({ kind: 'var', label: 'ROOT_OTHER', value: 'root-other', env: { name: 'ROOT_OTHER', scope: { folders: [otherRoot] } } }, { layer: 'account' });
    const otherMove = await rejects(store.update(aOther.id, { layer: 'host', leaveAccount: true }));
    t.ok('ほかの OS のドライブの根を渡す場所にしたアカウントの項目は、この PC の層へ移さない（INVALID_SCOPE）。元の項目は渡す場所ごと残る',
      otherMove?.code === 'INVALID_SCOPE' && store.known(aOther.id)?.layer === 'account' && store.known(aOther.id)?.env?.scope?.folders?.length === 1,
      otherMove?.code ?? 'moved');
    await store.remove(aOther.id);

    // ---- .env の取り込みの層
    const imported = keep(await store.importEnv([{ name: 'IMPORTED_KEY', value: IMPORT_SECRET, secret: true }], { layer: 'account' }));
    t.ok('.env の取り込みはアカウントの層へも入れられる', imported.created.includes('IMPORTED_KEY')
      && (await store.list()).rows.find(r => r.label === 'IMPORTED_KEY')?.layer === 'account');

    // ================= AI の門（置き場の側。ops は server-secrets）=================
    const aiCreate = await rejects(store.create({ kind: 'secret', label: 'X', value: 'ai-made-value-0001' }, { by: 'ai', layer: 'account' }));
    const aiEdit = await rejects(store.update(aTok.id, { note: 'AI' }, { by: 'ai' }));
    const aiValue = await rejects(store.update(aTok.id, { secretValue: 'ai-replaced-value-01' }, { by: 'ai' }));
    const aiRemove = await rejects(store.remove(aTok.id, { by: 'ai' }));
    const aiPull = await rejects(store.update(aDbAll.id, { layer: 'host', leaveAccount: true }, { by: 'ai' }));
    const aiMine = await store.create({ kind: 'secret', label: 'AI_OWN', value: 'ai-own-value-000001' }, { by: 'ai' });
    const aiPush = await rejects(store.update(aiMine.id, { layer: 'account' }, { by: 'ai' }));
    t.ok('AI はアカウントの層の項目を作れず・変えられず・値を差し替えられず・消せず・どちらの向きにも移せない（ACCOUNT_ITEM）',
      [aiCreate, aiEdit, aiValue, aiRemove, aiPull, aiPush].every(e => e?.code === 'ACCOUNT_ITEM'),
      JSON.stringify([aiCreate, aiEdit, aiValue, aiRemove, aiPull, aiPush].map(e => e?.code ?? null)));
    t.ok('断ったあとも、アカウントの層の項目と値はそのまま', (await values.get(`account:${aTok.id}`))?.value === A_SECRET
      && store.known(aTok.id)?.note === '' && store.known(aDbAll.id)?.layer === 'account' && store.known(aiMine.id)?.layer === 'host');
    const aiShadow = await rejects(store.create({ kind: 'secret', label: 'TOKEN', value: 'ai-shadow-value-01', env: { name: 'token', scope: { folders: [proj] } } }, { by: 'ai' }));
    t.ok('AI はアカウントの層の名前を、この PC の層の項目で隠せない（DUPLICATE_NAME。大文字小文字も同じ名前）', aiShadow?.code === 'DUPLICATE_NAME');
    const aiRename = await rejects(store.update(aiMine.id, { env: { name: 'TOKEN', scope: 'all' } }, { by: 'ai' }));
    t.ok('AI が自分の項目の名前をアカウントの層の名前に変えることも断る', aiRename?.code === 'DUPLICATE_NAME');
    const aiKeyUse = await rejects(store.setKeyUse(keyId, { env: { name: 'DB_URL', scope: 'all' } }, { by: 'ai' }));
    t.ok('AI が API キーの使い道でアカウントの層の名前を隠すことも断る', aiKeyUse?.code === 'DUPLICATE_NAME' && (await store.list()).keyUses[keyId]?.env?.name === 'OPENROUTER_API_KEY');
    const hOverride = await store.create({ kind: 'secret', label: 'TOKEN', value: H_SECRET, env: { name: 'TOKEN', scope: 'all' } });
    const aiFix = await store.update(hOverride.id, { secretValue: `${H_SECRET}-2` }, { by: 'ai' }).then(() => true, e => e?.code);
    t.ok('人が置いた上書きの値を AI が差し替えるのは、名前を変えない限り通す（前と同じ）', aiFix === true && (await store.envFor(proj)).vars.TOKEN === `${H_SECRET}-2`);
    await store.remove(hOverride.id);
    await store.remove(aiMine.id);

    // ================= 同期の口 =================
    const scan1 = await store.accountSync.scan(UID);
    const tokItem = scan1.items.find(i => i.id === aTok.id);
    const body = JSON.parse(tokItem?.content.toString('utf8') ?? '{}');
    t.ok('scan: アカウントの層の項目を全部、決まった形の中身で返す（値と salt を含む。暗号化はエンジンがする）',
      !scan1.heldAll && scan1.canApply === true && scan1.items.length === 5 && body.v === 1 && body.secret === A_SECRET
      && /^[a-f0-9]{32}$/.test(body.salt) && !('lastUse' in body) && !('updatedAt' in body), JSON.stringify({ heldAll: scan1.heldAll, n: scan1.items.length }));
    const scanAgain = await store.accountSync.scan(UID);
    t.ok('scan: 変えなければ同じバイト列（上げ直さない）', scanAgain.items.every(i => scan1.items.find(x => x.id === i.id)?.content.equals(i.content)));
    const other = await store.accountSync.scan(UID2);
    uid = UID2;
    const otherList = await store.list();
    uid = UID;
    t.ok('scan: 今と別のアカウントでは何も上げない（heldAll・otherOwner）。一覧にも印が出る（台帳の持ち主は変えない）',
      other.heldAll === true && other.otherOwner === true && other.items.length === 0 && otherList.account.otherOwner === true
      && JSON.parse(await fs.readFile(store.accountFile, 'utf8')).owner === UID);
    t.ok('scan: アカウントが無い（サインアウト）なら何も上げない', (await store.accountSync.scan(null)).heldAll === true);
    t.ok('apply / remove: 別のアカウントの台帳には置かない・消さない',
      (await store.accountSync.apply(aTok.id, tokItem.content, new Date().toISOString(), UID2)) === false
      && (await store.accountSync.remove(aTok.id, UID2)) === false && store.known(aTok.id) !== null);

    // ---- 受ける側（暗号化できる別の PC）
    const dirB = path.join(scratch, 'data-b');
    const valuesB = createSecretStore({ file: path.join(dirB, 'secret-values.json'), cipher: testCipher() });
    const storeB = createSecrets({ dataDir: dirB, values: valuesB, accountUid: () => UID, log });
    const mtime = '2026-03-01T00:00:00.000Z';
    t.ok('apply: 受けた項目を同じ id で置き、値を暗号化して置く', (await storeB.accountSync.apply(aTok.id, tokItem.content, mtime, UID)) === true
      && (await storeB.envFor(proj)).vars.TOKEN === A_SECRET && store.known(aTok.id)?.label === storeB.known(aTok.id)?.label);
    const bScan = await storeB.accountSync.scan(UID);
    t.ok('apply のあとの scan は、受けたバイト列と同じ（受けた項目を上げ直さない）', bScan.items.find(i => i.id === aTok.id)?.content.equals(tokItem.content) === true);
    t.ok('受けた側の台帳と値の置き場に、値の平文は無い',
      !leakIn(await fs.readFile(path.join(dirB, 'secrets-account.json'), 'utf8')) && !leakIn(await fs.readFile(path.join(dirB, 'secret-values.json'), 'utf8')));
    const tamper = (fn) => { const b = JSON.parse(tokItem.content.toString('utf8')); fn(b); return Buffer.from(JSON.stringify(b)); };
    const bad = {
      notJson: Buffer.from('{not json'),
      spaced: Buffer.from(JSON.stringify(JSON.parse(tokItem.content.toString('utf8')), null, 1)),
      reserved: tamper(b => { b.env = { name: 'PATH', scope: 'all' }; }),
      extra: tamper(b => { b.extra = 1; }),
      noSalt: tamper(b => { delete b.salt; }),
      noSecret: tamper(b => { b.secret = ''; }),
      // 決まった形のまま、秘密の値を変数へ戻す
      toVar: (() => { const b = JSON.parse(tokItem.content.toString('utf8')); return Buffer.from(JSON.stringify({ v: 1, kind: 'var', label: b.label, note: b.note, value: 'x', env: b.env, createdAt: b.createdAt, by: b.by })); })(),
    };
    const badResults = {};
    for (const [k, buf] of Object.entries(bad)) badResults[k] = await storeB.accountSync.apply(aTok.id, buf, mtime, UID);
    t.ok('apply: 形の違う中身（JSON でない・決まった形でない・予約の名前・知らない欄・salt や値の欠け・秘密の値を変数へ戻す）は置かない',
      Object.values(badResults).every(r => r === false) && (await storeB.envFor(proj)).vars.TOKEN === A_SECRET
      && logs.some(l => l.includes('"reason":"kind"')) && logs.some(l => l.includes('"reason":"json"')), JSON.stringify(badResults));
    t.ok('apply を断ったログは理由だけ（中身を出さない）', logs.some(l => l.startsWith('secrets.sync_rejected')) && !leakIn(logs.join('\n')));
    {
      // すでにある項目の新しい版を受けて、台帳の保存に落ちたら、値も前の版に戻す（台帳と値を同じ版にそろえる）
      const next = tamper(b => { b.secret = SYNC_NEXT_SECRET; b.salt = crypto.randomBytes(16).toString('hex'); });
      const accFileB = path.join(dirB, 'secrets-account.json');
      const savedBytes = await fs.readFile(accFileB);
      await fs.rm(accFileB);
      await fs.mkdir(accFileB);   // 台帳のファイルの場所をフォルダーにして、置き換えを落とす
      const failed = await storeB.accountSync.apply(aTok.id, next, '2026-03-02T00:00:00.000Z', UID);
      await fs.rm(accFileB, { recursive: true });
      await fs.writeFile(accFileB, savedBytes);
      const afterFail = await storeB.accountSync.scan(UID);
      t.ok('apply: すでにある項目の台帳の保存に落ちたら、値も前の版に戻す（台帳と値が別の版にならない）',
        failed === false && (await storeB.envFor(proj)).vars.TOKEN === A_SECRET
        && afterFail.items.find(i => i.id === aTok.id)?.content.equals(tokItem.content) === true
        && logs.some(l => l.startsWith('secrets.sync_apply_failed')) && !leakIn(logs.join('\n')),
        JSON.stringify({ failed, held: afterFail.held.length }));
    }
    const hOnB = await storeB.create({ kind: 'var', label: 'LOCAL', value: 'v' });
    const asAccount = Buffer.from(JSON.stringify({ v: 1, kind: 'var', label: 'LOCAL', note: '', value: 'other', env: null, createdAt: mtime, by: 'human' }));
    t.ok('apply: この PC の層の id と同じ id は受けない（層をまたいで書き換えない）', (await storeB.accountSync.apply(hOnB.id, asAccount, mtime, UID)) === false
      && storeB.known(hOnB.id)?.layer === 'host' && storeB.known(hOnB.id)?.value === 'v');
    t.ok('remove: ほかの PC で消した項目を消し、値も消す', (await storeB.accountSync.remove(aTok.id, UID)) === true && storeB.known(aTok.id) === null
      && (await valuesB.get(`account:${aTok.id}`)) === undefined && (await storeB.accountSync.remove(aTok.id, UID)) === true);

    // ---- 暗号化できない起動（平文の置き場）では、受けた秘密の値を置かない
    const dirC = path.join(scratch, 'data-c');
    const valuesC = createSecretStore({ file: path.join(dirC, 'secret-values.json'), cipher: plainCipher });
    const storeC = createSecrets({ dataDir: dirC, values: valuesC, accountUid: () => UID, log });
    t.ok('暗号化できない起動では、受けた秘密の値を平文で置かない（apply は false・何も書かない）',
      (await storeC.accountSync.apply(aTok.id, tokItem.content, mtime, UID)) === false && storeC.known(aTok.id) === null
      && !(await exists(path.join(dirC, 'secret-values.json'))) && (await storeC.accountSync.scan(UID)).canApply === false);
    const varItem = scan1.items.find(i => i.id === aDbAll.id);
    t.ok('変数（秘密でない）は暗号化できない起動でも受ける', (await storeC.accountSync.apply(aDbAll.id, varItem.content, mtime, UID)) === true
      && (await storeC.envFor(proj)).vars.DB_URL === 'db-account-all');

    // ---- 値を読めない項目は上げない（held）
    cipher.on = false;
    const lockedScan = await store.accountSync.scan(UID);
    t.ok('暗号化した値を読めない起動では、秘密の値の項目を上げず held に入れる（変数だけ上げる）・受けた値も置けない',
      lockedScan.held.includes(aTok.id) && lockedScan.held.includes(aLogin.id) && lockedScan.items.every(i => [aDbAll.id, aDbSub.id].includes(i.id))
      && lockedScan.canApply === false, JSON.stringify({ held: lockedScan.held.length, items: lockedScan.items.length }));
    t.ok('読めない起動の env は値を渡さず、名前を unreadable に残す', (await store.envFor(proj)).unreadable.includes('TOKEN'));
    cipher.on = true;
    await values.delete(`account:${aLogin.id}`);
    t.ok('値の欠けた項目も held（消したのではないので、消した印を上げない）', (await store.accountSync.scan(UID)).held.includes(aLogin.id));

    // ================= 壊れた・空の・欠けた台帳 =================
    for (const [label, bytes] of [['壊れた', '{"version":1,"items":[{"id":'], ['空の（0 バイト）', '']]) {
      const d = path.join(scratch, `broken-${rand()}`);
      await fs.mkdir(d, { recursive: true });
      const file = path.join(d, 'secrets-account.json');
      await fs.writeFile(file, bytes);
      const v = createSecretStore({ file: path.join(d, 'secret-values.json'), cipher: testCipher() });
      const s = createSecrets({ dataDir: d, values: v, accountUid: () => UID, log });
      const l = await s.list();
      const h = await s.create({ kind: 'secret', label: 'HOST_OK', value: H_SECRET, env: { name: 'HOST_OK', scope: 'all' } });
      const noAcc = await rejects(s.create({ kind: 'var', label: 'X', value: 'x' }, { layer: 'account' }));
      const noMove = await rejects(s.update(h.id, { layer: 'account' }));
      const sc = await s.accountSync.scan(UID);
      const ap = await s.accountSync.apply(aDbAll.id, varItem.content, mtime, UID);
      t.ok(`${label}アカウントの層の台帳: 印を出し、この PC の層は動く・アカウントの層へは書かない（ACCOUNT_FILE_BROKEN）・移す元は残る・同期は全部止める`,
        l.account.broken === true && l.broken === false && (await s.envFor(proj)).vars.HOST_OK === H_SECRET
        && noAcc?.code === 'ACCOUNT_FILE_BROKEN' && noMove?.code === 'ACCOUNT_FILE_BROKEN' && s.known(h.id)?.layer === 'host'
        && sc.heldAll === true && ap === false, JSON.stringify({ broken: l.account, noAcc: noAcc?.code, noMove: noMove?.code, heldAll: sc.heldAll, ap }));
      t.ok(`${label}台帳は上書きしない（バイト列が同じ）`, (await fs.readFile(file, 'utf8')) === bytes);
    }
    {
      const d = path.join(scratch, `partial-${rand()}`);
      await fs.mkdir(d, { recursive: true });
      const good = { id: 'sec-aaaaaaaaaaaa', kind: 'var', label: 'GOOD', value: 'g', env: { name: 'GOOD', scope: 'all' }, createdAt: mtime, updatedAt: mtime, by: 'human' };
      await fs.writeFile(path.join(d, 'secrets-account.json'), JSON.stringify({ version: 1, owner: UID, items: [
        good, { id: 'bad-id', kind: 'var', label: 'X' }, { id: 'sec-bbbbbbbbbbbb', kind: 'weird', label: 'X' }, { ...good, label: 'DUP' },
        { id: 'sec-cccccccccccc', kind: 'var', label: 'BADENV', value: 'b', env: { name: 'PATH', scope: 'all' } }, null, 'text',
      ] }));
      const s = createSecrets({ dataDir: d, values: createSecretStore({ file: path.join(d, 'secret-values.json'), cipher: testCipher() }), accountUid: () => UID, log });
      const l = await s.list();
      const acc = l.rows.filter(r => r.layer === 'account');
      t.ok('欠けた・形の違う項目は読み飛ばし、読める項目は使う（同じ id は最初の 1 件・使えない名前の使い道は外す）',
        !l.account.broken && acc.length === 2 && acc.find(r => r.id === good.id)?.label === 'GOOD'
        && acc.find(r => r.id === 'sec-cccccccccccc')?.env === null && (await s.envFor(proj)).vars.GOOD === 'g', JSON.stringify(acc.map(r => r.id)));
    }

    // ================= 前の版へ戻しても読める形 =================
    const hostLedger = JSON.parse(await fs.readFile(store.file, 'utf8'));
    t.ok('この PC の層の台帳（secrets.json）は前の形のまま（version・items・keyUses だけ。項目に layer を書かない）',
      JSON.stringify(Object.keys(hostLedger).sort()) === JSON.stringify(['items', 'keyUses', 'version']) && hostLedger.items.every(i => !('layer' in i))
      && hostLedger.keyUses[keyId]?.env?.name === 'OPENROUTER_API_KEY');
    t.ok('API キーの台帳（api-keys.json）は秘密情報の操作のあともバイト列ごと同じ（通話の使い先を選んだ印・知らない印も残る）', (await fs.readFile(apiFile)).equals(apiBytes)
      && JSON.parse(apiBytes.toString('utf8')).voicePicked === true && JSON.parse(apiBytes.toString('utf8')).laterMark?.from === 'later-version');
    t.ok('API キーの値・名前・使い先はそのまま（通話の使い先が選ばれているので、Plus の既定は入れない）',
      (await apiKeys.keyValue(keyId)) === KEY && (await apiKeys.list()).keys.find(k => k.id === keyId)?.label === 'OpenRouter'
      && (await apiKeys.usesState()).voice === keyId && (await apiKeys.plusSignedIn()) === false);
    const valueKeys = Object.keys(JSON.parse(await fs.readFile(path.join(dataDir, 'secret-values.json'), 'utf8')).entries);
    t.ok('値の置き場の名前は item:（この PC）と account:（アカウント）だけ。前の版は account: を読まない',
      valueKeys.every(k => k.startsWith('item:') || k.startsWith('account:')) && valueKeys.some(k => k.startsWith('account:')));

    // ================= 値を出さない =================
    seen.push(JSON.stringify(await store.list()), JSON.stringify(await store.agentList()), JSON.stringify((await store.envFor(proj)).entries),
      JSON.stringify((await store.envFor(proj)).unreadable), JSON.stringify(changes), JSON.stringify(store.known(aTok.id)), JSON.stringify(await store.status()));
    t.ok('値は一覧・AI の一覧・env の説明・変更の知らせ・エラー文に出ない', !leakIn(seen.join('\n')), leakIn(seen.join('\n')) ?? '');
    t.ok('値はログに出ない', !leakIn(logs.join('\n')), leakIn(logs.join('\n')) ?? '');
    t.ok('値は台帳のファイルに出ない', !leakIn(await fs.readFile(store.file, 'utf8')) && !leakIn(await fs.readFile(store.accountFile, 'utf8')));
    t.ok('値の置き場は暗号化して置く（平文・base64 で出ない）', !leakIn(await fs.readFile(path.join(dataDir, 'secret-values.json'), 'utf8')));
    const masked = await store.maskValues();
    t.ok('伏せる値の一覧は両方の層と API キーを含む', [A_SECRET, IMPORT_SECRET, KEY].every(v => masked.includes(v)));
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
