import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { registry } from '../../core/ops/index.mjs';
import { createDefaultPlace } from '../../core/plus/default-place.mjs';
import { createWorkspaceOperations } from '../../core/plus/workspace.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';

export const name = 'default-place';
export const title = '新しいページの置き場所の既定: ホストが覚える・画面と AI が同じ値を見る・別の端末からも同じ';

const mode = async () => ({ scope: 'workspace', autonomy: 'ask' });
const own = { by: 'agent', via: 'mcp', sessionId: 'own' };

/** The screen's POST /workspace-data/<operation> */
async function httpCall(handle, operation, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json' };
  let status;
  let text = '';
  const res = { writeHead(code) { status = code; }, end(value) { text = value ?? ''; }, setHeader() {} };
  await handle(req, res, '/workspace-data/' + operation);
  return { status, body: text ? JSON.parse(text) : null };
}

/** An AI workspace call that needs approval: shows the card, then proceeds as the person approving it */
async function approved(actor, op, input, deps) {
  let card;
  const pending = await registry.invoke(actor, op, input, { ...deps, approve: async request => {
    card = request;
    return { pending: true, requestId: 'approval' };
  } });
  if (!pending.pending) return { ...pending, card };
  return { ...await card.proceed(), card };
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'default-place-'));
  try {
    const file = path.join(root, 'page-default-place.json');
    const remembered = createDefaultPlace({ file });
    t.ok('決めていないうちは undefined', remembered.get() === undefined);
    remembered.set('pc');
    t.ok('決めた値を同じ起動で返す', remembered.get() === 'pc');
    t.ok('ホストを立て直しても残る（ファイルから読む）', createDefaultPlace({ file }).get() === 'pc');
    t.ok('pc と plus 以外は決められない', (() => { try { remembered.set('cloud'); return false; } catch { return true; } })() &&
      createDefaultPlace({ file }).get() === 'pc');
    fs.writeFileSync(file, '{broken');
    t.ok('壊れたファイルは「決めていない」として扱う', createDefaultPlace({ file }).get() === undefined);
    fs.rmSync(file);

    // The screen's route and the AI read the host's one value
    const dir = path.join(root, 'pc');
    fs.mkdirSync(dir);
    const personal = randomUUID();
    const session = {
      status: async () => ({ signedIn: true, uid: 'user' }),
      client: { async request(method, p) {
        if (method === 'GET' && p === '/v1/tenants') return { tenants: [{ id: personal, kind: 'personal', own: true, name: 'Mine', role: 'owner' }] };
        if (p.endsWith('/grant')) return { tenantId: personal, ticket: 'opaque' };
        throw Object.assign(new Error('not found'), { status: 404 });
      } },
    };
    const hostValue = createDefaultPlace({ file });
    const device = () => makeWorkspaceDataHttp(dir, { authorize: () => true, local: true, defaultPlace: hostValue });
    const phone = device();
    const desktop = device();
    const workspace = createWorkspaceOperations({ session, workspaceOf: async id => id === 'own' ? 'personal' : null,
      local: () => openWorkspaceStore(dir), defaultPlace: async () => hostValue.get() });
    const deps = { workspace, modeOf: mode };

    t.ok('決めていないうちは、画面に null を返す', (await httpCall(desktop, 'defaultPlace', {})).body?.value === null);
    t.ok('決めていないうちの AI の既定は Plus（Plus の人）',
      (await registry.invoke(own, 'workspace.listWorkspaces', {}, deps)).result.defaultPlace === 'plus');

    const chosen = await httpCall(desktop, 'defaultPlace', { value: 'pc' });
    t.ok('画面で選んだ置き場所が、次の既定になる', chosen.status === 200 && chosen.body.value === 'pc' &&
      (await httpCall(desktop, 'defaultPlace', {})).body.value === 'pc');
    t.ok('ほかの端末の画面から見ても同じ値になる', (await httpCall(phone, 'defaultPlace', {})).body.value === 'pc');
    t.ok('AI の既定（listWorkspaces）も同じ値になる',
      (await registry.invoke(own, 'workspace.listWorkspaces', {}, deps)).result.defaultPlace === 'pc');
    const created = await approved(own, 'workspace.edit',
      { action: { operation: 'createPage', title: '既定で作る', requestId: randomUUID() } }, deps);
    t.ok('AI が親の無いページを作ると、画面で選んだ置き場所（この PC）に作る', created.ok &&
      created.card.change.rows.some(row => row.path === 'workspace.place' && row.after === '"pc"') &&
      (() => { const store = openWorkspaceStore(dir); try { return store.listPages({ all: true, showInternal: true }).some(page => page.title === '既定で作る'); } finally { store.close(); } })());

    await httpCall(phone, 'defaultPlace', { value: 'plus' });
    t.ok('別の端末で選び直すと、元の端末の画面と AI も追いかける',
      (await httpCall(desktop, 'defaultPlace', {})).body.value === 'plus' &&
      (await registry.invoke(own, 'workspace.listWorkspaces', {}, deps)).result.defaultPlace === 'plus');
    t.ok('再起動したホストも同じ値を答える',
      (await httpCall(makeWorkspaceDataHttp(dir, { authorize: () => true, local: true,
        defaultPlace: createDefaultPlace({ file }) }), 'defaultPlace', {})).body.value === 'plus');

    t.ok('pc と plus 以外は 400（値は変わらない）', (await httpCall(desktop, 'defaultPlace', { value: 'cloud' })).status === 400 &&
      (await httpCall(desktop, 'defaultPlace', {})).body.value === 'plus');
    t.ok('覚えを持たないホストでは 404',
      (await httpCall(makeWorkspaceDataHttp(dir, { authorize: () => true, local: true }), 'defaultPlace', {})).status === 404);
    t.ok('ログインしていない画面は 401',
      (await httpCall(makeWorkspaceDataHttp(dir, { authorize: () => false, local: true, defaultPlace: hostValue }), 'defaultPlace', { value: 'pc' })).status === 401 &&
      hostValue.get() === 'plus');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
