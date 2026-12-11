// 共有ホスト: 組織ワークスペースの会話の AI は、登録した秘密情報・API キーの id だけを ops で扱える。
// ops の一覧（registry）から secrets.*・apiKeys.* で id を受ける口を全部拾い、登録外の id がどれも「無い」（NOT_FOUND）で断られ、
// 本体も承認カードも動かず、中身（名前）が漏れないことを確かめる。新しく増えた口は自動で対象になり、id を受けない口は一覧に足すまで落ちる。
import { registry } from '../../core/ops/index.mjs';

export const name = 'shared-host-secret-ops';
export const title = '共有ホスト: secrets.*・apiKeys.* の id を受ける口を全部、登録外の id は断る（一覧・変更・削除・確認。画面は絞らない）';

// id を受けない口（読み取りの一覧と、人に値を頼むカード）。ここに無い id なしの口が増えたら、絞りが要るか決めてここへ足す
const NO_ID_OPS = new Set(['secrets.list', 'secrets.request', 'apiKeys.list']);
const REGISTERED = ['item-ok', 'key-okokokokokok'];
const UNREGISTERED = ['item-other', 'key-otherotherxx'];
const LEAK = 'LEAK-LABEL';

const isIdKey = (k) => k === 'id' || /Id$/.test(k);

function makeDeps({ only }) {
  const calls = [];
  const approvals = [];
  const item = (id, over = {}) => ({ id, kind: 'var', label: id.endsWith('other') || id === 'key-otherotherxx' ? LEAK : 'OK_LABEL', by: 'ai', layer: 'host', env: { name: 'X_VAR', scope: 'all' }, sites: [], ...over });
  const items = new Map([...REGISTERED, ...UNREGISTERED].map((id) => [id, item(id)]));
  const rec = (op, id) => { calls.push(`${op}:${id}`); };
  const store = {
    known: (id) => items.get(id) ?? null,
    checkAiEnv: async () => {},
    update: async (id) => { rec('update', id); return { item: items.get(id) }; },
    remove: async (id) => { rec('remove', id); },
    create: async () => { rec('create', ''); return { id: 'item-new', item: item('item-new') }; },
    setKeyUse: async (id) => { rec('setKeyUse', id); return { use: null }; },
    agentList: async ({ only: o } = {}) => ({ items: [...items.values()].filter((x) => !o || o.has(x.id)) }),
    list: async () => ({ items: [...items.values()] }),
  };
  const deps = {
    locale: 'ja',
    modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }),
    audit: () => {},
    // 承認カードが出たら記録する（登録外の項目では出してはいけない: カードに名前が載る）
    approve: ({ change, proceed }) => { approvals.push(JSON.stringify(change)); void proceed; return { pending: true, requestId: 'req-1' }; },
    sharedSecretsOnly: async () => only,
    secrets: { store, keyUse: async (id) => (items.has(id) ? { id, kind: 'apiKey', label: items.get(id).label, env: null, sites: [] } : null), request: async () => ({ requested: true }) },
    apiKeys: {
      list: async () => ({ migration: {}, storage: null, keys: [...items.values()].filter((x) => x.id.startsWith('key-')), uses: {}, guide: null, virtual: [], plus: {} }),
      check: async (id) => { rec('check', id); return { id, ok: true }; },
    },
  };
  return { deps, calls, approvals };
}

/** 入力の形から、id の欄に id を入れた最小の引数を組む（組めない必須の欄があれば null） */
function argsFor(op, idValue) {
  const shape = op.input.shape ?? {};
  const out = {};
  for (const [key, field] of Object.entries(shape)) {
    if (isIdKey(key)) { out[key] = idValue; continue; }
    if (field.isOptional()) continue;
    const choices = [...(field.options ?? []).slice(0, 1), 'x', 1, true, [], {}];
    const found = choices.find((c) => field.safeParse(c).success);
    if (found === undefined) return null;
    out[key] = found;
  }
  return out;
}

export default async function (t) {
  const AGENT = { by: 'agent', via: 'mcp', sessionId: 'org-session' };
  const HUMAN = { by: 'human', via: 'ui', local: true };
  const only = new Set(REGISTERED);
  const ops = registry.ops.filter((op) => /^(secrets|apiKeys)\./.test(op.id));
  t.ok('列挙: secrets.*・apiKeys.* の口が ops の一覧から拾えている', ops.length >= 8 && ['secrets.setVariable', 'secrets.setUses', 'secrets.delete', 'secrets.create', 'apiKeys.check'].every((id) => ops.some((o) => o.id === id)),
    ops.map((o) => o.id).join());

  for (const op of ops) {
    // 人だけの口は、AI からは「無い」と同じに見える
    if (op.risk === 'human-only') {
      const { deps, calls } = makeDeps({ only });
      const r = await registry.invoke(AGENT, op.id, argsFor(op, 'item-other') ?? {}, deps);
      t.ok(`${op.id}: 人だけの口は AI からは無いのと同じ（NOT_FOUND）で何も動かない`, r.ok === false && r.code === 'NOT_FOUND' && calls.length === 0, JSON.stringify(r));
      continue;
    }
    const idKeys = Object.keys(op.input.shape ?? {}).filter(isIdKey);
    if (!idKeys.length) {
      t.ok(`${op.id}: id を受けない口（一覧・人に頼むカード）として分類されている`, NO_ID_OPS.has(op.id), '新しい口。id を受けないなら NO_ID_OPS へ、受けるなら入力の欄を id か …Id にする');
      continue;
    }
    for (const id of UNREGISTERED) {
      const { deps, calls, approvals } = makeDeps({ only });
      const args = argsFor(op, id);
      if (!args) { t.ok(`${op.id}: 試験の引数を組める`, false, '必須の欄を組めない'); continue; }
      const r = await registry.invoke(AGENT, op.id, args, deps);
      t.ok(`${op.id}(${id}): 組織の会話の AI が登録外の id を渡すと NOT_FOUND で断る`, r.ok === false && r.code === 'NOT_FOUND', JSON.stringify(r));
      t.ok(`${op.id}(${id}): 本体は動かず、承認カードも出ず、名前も漏れない`,
        calls.length === 0 && approvals.length === 0 && !JSON.stringify(r).includes(LEAK), JSON.stringify({ calls, approvals, r }));
    }
    for (const id of REGISTERED) {
      const { deps } = makeDeps({ only });
      const r = await registry.invoke(AGENT, op.id, argsFor(op, id), deps);
      t.ok(`${op.id}(${id}): 登録した id は断らない`, !(r.ok === false && r.code === 'NOT_FOUND'), JSON.stringify(r));
    }
    {
      // 絞りが掛からない呼び出し（宣言が OFF・個人のワークスペースの会話）は今までどおり
      const { deps } = makeDeps({ only: null });
      const r = await registry.invoke(AGENT, op.id, argsFor(op, 'item-other'), deps);
      t.ok(`${op.id}: 絞りが掛からない会話は登録外も今までどおり`, !(r.ok === false && r.code === 'NOT_FOUND'), JSON.stringify(r));
    }
    {
      // 画面（人）の呼び出しは絞らない
      const { deps } = makeDeps({ only });
      const r = await registry.invoke(HUMAN, op.id, argsFor(op, 'item-other'), deps);
      t.ok(`${op.id}: 画面（人）の呼び出しは登録外の id も絞らない`, !(r.ok === false && r.code === 'NOT_FOUND'), JSON.stringify(r));
    }
  }

  // 一覧の口: 登録外の名前が出ない
  for (const id of ['secrets.list', 'apiKeys.list']) {
    const { deps } = makeDeps({ only });
    const r = await registry.invoke(AGENT, id, {}, deps);
    t.ok(`${id}: 組織の会話の AI には登録外の名前を返さない`, r.ok === true && !JSON.stringify(r).includes(LEAK) && JSON.stringify(r).includes('OK_LABEL'), JSON.stringify(r));
  }
}
