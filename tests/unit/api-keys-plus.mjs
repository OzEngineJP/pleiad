// 仮想のキー「Pleiad Plus」（core/api-keys.mjs の plus）。
// 値を持たない・judge:routing・voice・computer:decider（wait_until の問い）に選べる・useEndpoint の表・ログイン時の自動の選択・中継の credit_exhausted の記憶。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApiKeys, ApiKeyError } from '../../core/api-keys.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';

export const name = 'api-keys-plus';
export const title = '仮想のキー Pleiad Plus: 選べる使い道・useEndpoint・秘密に書かない・ログインの自動選択・credit_exhausted';

const A = 'sk-or-v1-' + 'a'.repeat(24);
const API = 'https://plus.test';
const rejects = async (p) => { try { await p; return null; } catch (e) { return e; } };

/** Pleiad Plus のセッションの身代わり。snapshot の中身は set() で変える */
function fakeSession(over = {}) {
  const snap = { signedIn: true, available: true, state: 'on', uid: 'u-1', account: { status: 'plus', usage: { credits: 10 }, limits: { creditsPerMonth: 100 } }, ...over };
  const calls = { token: 0, forced: 0, status: 0 };
  return {
    snapshot: () => snap,
    getIdToken: async ({ force } = {}) => { calls.token++; if (force) calls.forced++; return `tok-${calls.token}`; },
    status: async () => { calls.status++; return snap; },
    set: (o) => Object.assign(snap, o),
    calls,
  };
}

function wire(dir, { session, apiBase = API, env = {}, events = [] } = {}) {
  const secrets = createSecretStore({ file: path.join(dir, 'api-key-secrets.json'), cipher: plainCipher });
  const apiKeys = createApiKeys({ dataDir: dir, secrets, env,
    plus: session === undefined ? null : { apiBase: () => apiBase, session: () => session },
    onChange: (c) => events.push(c) });
  return { apiKeys, secrets, events };
}

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-apikeys-plus-'));
  let n = 0;
  const fresh = async () => { const d = path.join(root, `d${++n}`); await fs.mkdir(d, { recursive: true }); return d; };
  try {
    // ---- 選べる使い道
    {
      const d = await fresh();
      const session = fakeSession();
      const { apiKeys, secrets } = wire(d, { session });
      await apiKeys.init();
      t.ok('judge:routing と voice に plus を選べる', (await apiKeys.setUse('judge:routing', 'plus')).id === 'plus' && (await apiKeys.setUse('voice', 'plus')).id === 'plus');
      t.ok('computer:decider（wait_until の問い）にも plus を選べる（2026-11-13）', (await apiKeys.setUse('computer:decider', 'plus')).id === 'plus' && (await apiKeys.usesState())['computer:decider'] === 'plus');
      await apiKeys.setUse('computer:decider', null);
      const list = await apiKeys.list();
      const v = list.virtual?.[0];
      t.ok('一覧に { id:"plus", provider:"plus", label:"Pleiad Plus", virtual:true } が出る（値を持たないことが分かる）',
        v && v.id === 'plus' && v.provider === 'plus' && v.label === 'Pleiad Plus' && v.virtual === true && v.uses.length === 2);   // この時点で plus を選んでいるのは judge:routing と voice
      t.ok('秘密の置き場に plus の値は書かれない', !(await secrets.keys('key:')).includes('key:plus') && (await apiKeys.useKey('voice')) === null);
      t.ok('削除・値の確認・probe の対象にしない',
        (await rejects(apiKeys.remove('plus')))?.code === 'NOT_FOUND' && (await rejects(apiKeys.replace('plus', A)))?.code === 'NOT_FOUND' && (await rejects(apiKeys.check('plus')))?.code === 'NOT_FOUND');
      // id が plus の実のキーは読み込みで捨てず、仮想のキーとは別に扱う
      const d2 = await fresh();
      await fs.writeFile(path.join(d2, 'api-keys.json'), JSON.stringify({ version: 1, migration: { done: true },
        keys: [{ id: 'plus', provider: 'openrouter', label: 'id がぶつかった実のキー' }], uses: { voice: 'plus' } }));
      const w2 = wire(d2, { session });
      await w2.apiKeys.init();
      t.ok('台帳に id=plus の実のキーがあっても捨てない（仮想のキーと id はぶつからない）', (await w2.apiKeys.list()).keys.some((k) => k.id === 'plus' && k.provider === 'openrouter'));
    }

    // ---- useEndpoint の表
    {
      const d = await fresh();
      const session = fakeSession();
      const { apiKeys } = wire(d, { session, env: { PLEIAD_OPENROUTER_API: 'https://or.test/api' } });
      await apiKeys.init();
      const { id } = await apiKeys.add({ provider: 'openrouter', label: 'x', key: A });
      t.ok('選んでいなければ useEndpoint は null', (await apiKeys.useEndpoint('judge:routing')) === null && (await apiKeys.useEndpoint('voice')) === null);
      await apiKeys.setUse('judge:routing', id);
      const ep = await apiKeys.useEndpoint('judge:routing');
      t.ok('OpenRouter のキー（judge:routing）: kind=openrouter・PLEIAD_OPENROUTER_API の送り先・キーの Bearer',
        ep.kind === 'openrouter' && ep.baseUrl === 'https://or.test/api' && (await ep.authorization()) === `Bearer ${A}`);
      await apiKeys.setUse('voice', id);
      const vep = await apiKeys.useEndpoint('voice');
      t.ok('OpenRouter のキー（voice）: kind=openrouter・voice の送り先・キーの Bearer',
        vep.kind === 'openrouter' && vep.baseUrl === 'https://openrouter.ai/api/v1' && (await vep.authorization()) === `Bearer ${A}`);
      await apiKeys.setUse('judge:routing', 'plus');
      await apiKeys.setUse('voice', 'plus');
      const jep = await apiKeys.useEndpoint('judge:routing'), pep = await apiKeys.useEndpoint('voice');
      t.ok('plus（judge:routing）: kind=plus・<PLUS_API>/v1/proxy/openrouter・ID トークンの Bearer',
        jep.kind === 'plus' && jep.baseUrl === `${API}/v1/proxy/openrouter` && (await jep.authorization()) === 'Bearer tok-1');
      t.ok('plus（voice）: <PLUS_API>/v1/proxy/voice。PLEIAD_OPENROUTER_API は効かない',
        pep.baseUrl === `${API}/v1/proxy/voice` && !pep.baseUrl.includes('or.test'));
      t.ok('authorization は呼ぶたびに ID トークンを取る（force で取り直し）', (await jep.authorization({ force: true })) === 'Bearer tok-2' && session.calls.forced === 1);
      t.ok('hasUse は endpoint があるときだけ true（値は読まない）', (await apiKeys.hasUse('voice')) === true && (await apiKeys.hasUse('judge:routing')) === true);

      for (const [label, over] of [
        ['ログアウト', { signedIn: false }],
        ['status free', { account: { status: 'free' } }],
        ['status disabled', { account: { status: 'disabled' } }],
        ['state off', { state: 'off', available: false }],
        ['maintenance', { state: 'maintenance' }],
      ]) {
        session.set(over);
        t.ok(`${label} なら useEndpoint は null（キーが無いのと同じ扱い）`, (await apiKeys.useEndpoint('judge:routing')) === null && (await apiKeys.hasUse('judge:routing')) === false);
        session.set({ signedIn: true, available: true, state: 'on', account: { status: 'plus' } });
      }
      const failing = fakeSession();
      failing.getIdToken = async () => { throw new Error('x'); };
      const w3 = wire(await fresh(), { session: failing });
      await w3.apiKeys.init();
      await w3.apiKeys.setUse('voice', 'plus');
      const fep = await w3.apiKeys.useEndpoint('voice');
      const err = await rejects(fep.authorization());
      t.ok('ID トークンを取れなければ authorization は PLUS_SIGNED_OUT（null ではなく投げる）', err instanceof ApiKeyError && err.code === 'PLUS_SIGNED_OUT');
    }

    // ---- useRoute（wait_until の問いが、送る前に使えない理由を知るための口）
    {
      const d = await fresh();
      const session = fakeSession();
      const { apiKeys } = wire(d, { session });
      await apiKeys.init();
      t.ok('選んでいなければ via は null', (await apiKeys.useRoute('computer:decider')).via === null);
      const { id } = await apiKeys.add({ provider: 'openrouter', label: 'x', key: A });
      await apiKeys.setUse('computer:decider', id);
      const k = await apiKeys.useRoute('computer:decider');
      t.ok('OpenRouter のキー: via=key・endpoint は openrouter・理由なし', k.via === 'key' && k.endpoint.kind === 'openrouter' && k.reason === null);
      await apiKeys.setUse('computer:decider', 'plus');
      const ok = await apiKeys.useRoute('computer:decider');
      t.ok('plus が使える: via=plus・endpoint は <PLUS_API>/v1/proxy/openrouter', ok.via === 'plus' && ok.endpoint.baseUrl === `${API}/v1/proxy/openrouter` && ok.reason === null);
      for (const [reason, over] of [['logged_out', { signedIn: false }], ['not_plus', { account: { status: 'free' } }], ['not_plus', { account: { status: 'disabled' } }],
        ['maintenance', { state: 'maintenance' }], ['maintenance', { state: 'off', available: false }]]) {
        session.set(over);
        const r = await apiKeys.useRoute('computer:decider');
        t.ok(`plus を選んだまま ${JSON.stringify(over)}: via=plus・endpoint なし・理由 ${reason}（OpenRouter のキーへは落とさない）`, r.via === 'plus' && r.endpoint === null && r.reason === reason && (await apiKeys.useEndpoint('computer:decider')) === null);
        session.set({ signedIn: true, available: true, state: 'on', account: { status: 'plus' } });
      }
      const ep = (await apiKeys.useRoute('computer:decider')).endpoint;
      ep.noteCredit('2099-12-01T00:00:00Z');
      const blocked = await apiKeys.useRoute('computer:decider');
      t.ok('今月の上限は endpoint.creditBlocked() で分かる（endpoint は返る）', blocked.via === 'plus' && blocked.endpoint.creditBlocked() === true && blocked.reason === null);
    }

    // ---- ログイン時の自動の選択
    {
      const d = await fresh();
      const session = fakeSession();
      const events = [];
      const { apiKeys } = wire(d, { session, events });
      await apiKeys.init();
      t.ok('両方とも「使わない」でログイン → 両方に plus を選び { uses, autoPlus } を出す',
        (await apiKeys.plusSignedIn()) === true && (await apiKeys.list()).uses['judge:routing'] === 'plus' && (await apiKeys.list()).uses.voice === 'plus'
          && events.some((c) => c.autoPlus === true && c.uses?.join() === 'judge:routing,voice'));
      t.ok('もう選んでいるなら何もしない（2 回目は emit しない）', (await apiKeys.plusSignedIn()) === false);
      const dJudge = await fresh();
      const wJudge = wire(dJudge, { session });
      await wJudge.apiKeys.init();
      const { id: judgeKey } = await wJudge.apiKeys.add({ provider: 'openrouter', label: 'judge', key: A });
      await wJudge.apiKeys.setUse('judge:routing', judgeKey);
      t.ok('委譲先の自動選択にキーがあっても、通話が「使わない」なら通話だけ plus にする',
        (await wJudge.apiKeys.plusSignedIn()) === true && (await wJudge.apiKeys.list()).uses.voice === 'plus' && (await wJudge.apiKeys.list()).uses['judge:routing'] === judgeKey
          && wJudge.events.some((c) => c.autoPlus === true && c.uses?.join() === 'voice'));
      const d2 = await fresh();
      const w2 = wire(d2, { session });
      await w2.apiKeys.init();
      const { id } = await w2.apiKeys.add({ provider: 'openrouter', label: 'x', key: A });
      await w2.apiKeys.setUse('voice', id);
      t.ok('通話にキーを選んでいれば、ログインで勝手に plus へ替えない', (await w2.apiKeys.plusSignedIn()) === false && (await w2.apiKeys.list()).uses.voice === id && (await w2.apiKeys.list()).uses['judge:routing'] === null);
      const d3 = await fresh();
      const w3 = wire(d3, { session });
      await w3.apiKeys.init();
      await w3.apiKeys.setUse('voice', 'plus');
      session.set({ signedIn: false });
      t.ok('ログアウトしても通話の plus の選択は消えない', (await w3.apiKeys.list()).uses.voice === 'plus' && (await w3.apiKeys.useEndpoint('voice')) === null);
      // 台帳に残る: 読み込み直しても plus のまま
      const w4 = wire(d3, { session });
      await w4.apiKeys.init();
      t.ok('plus の選択は api-keys.json に残り、読み込み直しても続く', JSON.parse(await fs.readFile(path.join(d3, 'api-keys.json'), 'utf8')).uses.voice === 'plus'
        && (await w4.apiKeys.list()).uses.voice === 'plus');
    }

    // ---- 人が選んだ「使わない」は、ログインでも起動でも変えない（まだ選んでいない人にだけ plus を既定で入れる）
    {
      const session = fakeSession();
      const picked = async (dir) => JSON.parse(await fs.readFile(path.join(dir, 'api-keys.json'), 'utf8')).voicePicked;
      const d = await fresh();
      const w = wire(d, { session });
      await w.apiKeys.init();
      await w.apiKeys.setUse('voice', null);
      t.ok('通話を「使わない」と選んだ人は、ログインしても plus に替えない', (await w.apiKeys.plusSignedIn()) === false && (await w.apiKeys.list()).uses.voice === null);
      const w2 = wire(d, { session });
      await w2.apiKeys.init();
      t.ok('読み込み直した起動のときも「使わない」の選びを守る（台帳に印が残る）', (await w2.apiKeys.plusSignedIn()) === false && (await w2.apiKeys.list()).uses.voice === null && (await picked(d)) === true);
      // 自動で入った plus は人の選びではない。そのあと人が「使わない」へ替えたら、それは守る
      const d3 = await fresh();
      const w3 = wire(d3, { session });
      await w3.apiKeys.init();
      await w3.apiKeys.plusSignedIn();
      t.ok('自動で入った plus には「人が選んだ」印を付けない', (await w3.apiKeys.list()).uses.voice === 'plus' && (await picked(d3)) === false);
      await w3.apiKeys.setUse('voice', null);
      t.ok('人が plus から「使わない」へ替えたら、次のログインでも戻さない', (await w3.apiKeys.plusSignedIn()) === false && (await w3.apiKeys.list()).uses.voice === null && (await picked(d3)) === true);
      // 選んだキーを消したら「使わない」の選びではない（plus が既定で入る）
      const d4 = await fresh();
      const w4 = wire(d4, { session });
      await w4.apiKeys.init();
      const { id } = await w4.apiKeys.add({ provider: 'openrouter', label: 'x', key: A });
      await w4.apiKeys.setUse('voice', id);
      await w4.apiKeys.remove(id);
      t.ok('通話に選んだキーを消したあとは、選んでいない扱いに戻り、ログインで plus が入る', (await picked(d4)) === false && (await w4.apiKeys.plusSignedIn()) === true && (await w4.apiKeys.list()).uses.voice === 'plus');
      // 前の版の台帳（印が無い）で通話が「使わない」の人: 選んだかどうかは分からないので、選んでいない扱いにして、ログインで plus を入れる（移行の扱い）
      const d5 = await fresh();
      await fs.writeFile(path.join(d5, 'api-keys.json'), JSON.stringify({ version: 1, migration: { done: true }, keys: [], uses: { voice: null, 'judge:routing': null, 'computer:decider': null }, guide: null }), 'utf8');
      const w5 = wire(d5, { session });
      await w5.apiKeys.init();
      t.ok('前の版の台帳（印なし）で通話が未選択なら、選んでいない扱いで plus を既定にする。そのあとは人の選びを守る',
        (await w5.apiKeys.plusSignedIn()) === true && (await w5.apiKeys.list()).uses.voice === 'plus' && (await w5.apiKeys.setUse('voice', null)).id === null && (await w5.apiKeys.plusSignedIn()) === false);
    }

    // ---- 通話の既定の組み合わせ（ログイン中・ログアウト × 通話にキーあり・なし × 委譲先の自動選択 ON・OFF）
    {
      const outcomes = [];
      for (const signedIn of [true, false]) for (const voiceKey of [true, false]) for (const judgeOn of [true, false]) {
        const d = await fresh();
        const session = fakeSession();
        session.set({ signedIn });
        const { apiKeys } = wire(d, { session });
        await apiKeys.init();
        const { id } = await apiKeys.add({ provider: 'openrouter', label: 'k', key: A });
        if (voiceKey) await apiKeys.setUse('voice', id);
        if (judgeOn) await apiKeys.setUse('judge:routing', 'plus');
        // ログインの出来事でも起動のときでも、同じ口を当てる（2 回目は何もしない）
        const first = signedIn ? await apiKeys.plusSignedIn() : false;
        const second = signedIn ? await apiKeys.plusSignedIn() : false;
        const uses = (await apiKeys.list()).uses;
        const want = signedIn && !voiceKey ? 'plus' : voiceKey ? id : null;
        outcomes.push({ ok: uses.voice === want && first === (signedIn && !voiceKey) && second === false
          && uses['judge:routing'] === (judgeOn ? 'plus' : (signedIn && !voiceKey ? 'plus' : null)), name: `signedIn=${signedIn} voiceKey=${voiceKey} judgeOn=${judgeOn} → voice=${uses.voice}` });
      }
      t.ok('通話の既定: ログイン中でキーなしなら plus、キーありなら変えない、ログアウトなら何もしない（自動の選択の ON・OFF によらない）',
        outcomes.every((o) => o.ok), outcomes.filter((o) => !o.ok).map((o) => o.name).join(' / '));
    }

    // ---- credit_exhausted の記憶（判定と通話で共有）
    {
      const session = fakeSession();
      const { apiKeys } = wire(await fresh(), { session });
      await apiKeys.init();
      await apiKeys.setUse('judge:routing', 'plus');
      const ep = await apiKeys.useEndpoint('judge:routing');
      // 中継が credit_exhausted を返した直後は、アカウントもその月の枠を使い切った表示になっている
      session.set({ account: { status: 'plus', usage: { credits: 100 }, limits: { creditsPerMonth: 100 } } });
      const future = new Date(Date.now() + 86400_000).toISOString();
      ep.noteCredit(future);
      t.ok('credit_exhausted の resetAt を覚えている間は blocked（送らない）', ep.creditBlocked() === true && (await apiKeys.plusCredit())?.resetAt === future);
      session.set({ account: { status: 'plus', usage: { credits: 5 }, limits: { creditsPerMonth: 100 } } });
      t.ok('アカウントの読み直しが上限未満を示したら解ける', ep.creditBlocked() === false && (await apiKeys.plusCredit()) === null);
      ep.noteCredit(new Date(Date.now() - 1000).toISOString());
      t.ok('resetAt を過ぎていれば解ける', ep.creditBlocked() === false);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
