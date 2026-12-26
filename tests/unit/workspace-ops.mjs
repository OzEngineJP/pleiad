import { randomUUID } from 'node:crypto';
import { registry } from '../../core/ops/index.mjs';
import { receiptOf } from '../../core/ops/registry.mjs';
import { createWorkspaceOperations } from '../../core/plus/workspace.mjs';
import { PlusError } from '../../core/plus/client.mjs';

export const name = 'workspace-ops';
export const title = 'ワークスペース操作の所属と承認';

export default async function (t) {
  const pageId = randomUUID();
  const blockId = randomUUID();
  let tenantId = randomUUID();
  const organization = randomUUID();
  const nonMember = randomUUID();
  const scheduled = randomUUID();
  let signedIn = true;
  let card;
  const calls = [];
  const workspace = createWorkspaceOperations({
    placeStatus: () => ({ current: { kind: 'plus' } }),
    workspaceOf: async (id) => id === 'own' ? 'personal' : null,
    session: {
      status: async () => ({ signedIn, uid: 'user' }),
      client: { async request(_method, path, { body, headers }) {
        if (path === '/v1/tenants?personalRead=1') return { tenants: [organization, scheduled].map(id => ({ id, kind: 'organization', name: 'Org', role: 'member' })) };
        calls.push({ path, body, headers });
        if (path.endsWith('/grant') && body.workspace === nonMember) throw new PlusError({ status: 403, code: 'forbidden' });
        if (path.endsWith('/grant') && body.workspace === organization && body.op === 'writePage') throw new PlusError({ status: 403, code: 'forbidden' });
        if (path.endsWith('/grant') && body.workspace === scheduled && body.op !== 'readPage') throw new PlusError({ status: 409, code: 'conflict', message: 'workspace_read_only' });
        if (path.endsWith('/grant')) return { tenantId, ticket: 'opaque' };
        if (path.endsWith('/search')) return { pages: [], more: false };
        return { pageId, blockId, version: '1:1' };
      } },
    },
  });
  const actor = { by: 'agent', via: 'mcp', sessionId: 'own' };
  const deps = { workspace, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }),
    approve: async (request) => { card = request; return { pending: true, requestId: 'approval-request' }; } };
  const input = { pageId, baseVersion: '1:0', requestId: randomUUID(), change: { kind: 'appendMarkdown', markdown: 'task' } };
  t.ok('MCP lists workspace discovery and the screen operations', ['listWorkspaces', 'get', 'edit'].every(name =>
    registry.list(actor).some(({ id }) => id === 'workspace.' + name)));
  const pending = await registry.invoke(actor, 'workspace.writePage', input, deps);
  t.ok('The write stops at approval and its content stays on the host', pending.pending && calls.length === 1 &&
    calls[0].path.endsWith('/grant') && !JSON.stringify(calls[0].body).includes('task') && calls[0].body.targetId === pageId);
  t.ok('The approval card includes the requested change', card.change.rows.some(row =>
    row.path === 'workspace.change' && JSON.parse(row.after).markdown === input.change.markdown));
  t.ok('The approval receipt binds the request and change', card.receipt === receiptOf(card.op, input, card.change.before) &&
    card.receipt !== receiptOf(card.op, { ...input, requestId: randomUUID() }, card.change.before) &&
    card.receipt !== receiptOf(card.op, { ...input, change: { ...input.change, markdown: 'different' } }, card.change.before));
  tenantId = randomUUID();
  const renewed = await card.proceed();
  t.ok('A different tenant requires a new approval', renewed.pending && calls.every(({ path }) => path.endsWith('/grant')));
  const executed = await card.proceed();
  t.ok('Approval sends exactly one scoped write', executed.ok && executed.result?.version === '1:1' &&
    calls.filter(({ headers }) => headers?.['x-pleiad-workspace-grant'] === 'opaque').length === 1 &&
    calls.at(-1).path.includes(tenantId) && calls[0].body.expectedUid === 'user' && calls[0].body.workspace === 'personal');
  t.ok('The server receives blocks while the grant digest and the write use the same body',
    executed.ok && calls.at(-1).body.change.kind === 'appendBlocks' && calls.at(-1).body.change.blocks[0].type === 'paragraph' &&
    calls.at(-1).body.baseVersion === '1:0' && calls.at(-1).body.requestId === input.requestId && !Object.hasOwn(calls.at(-1).body.change, 'markdown'));
  // Writes Markdown through the same approval path and returns the blocks the server received.
  const written = async markdown => {
    const before = calls.length;
    const pending = await registry.invoke(actor, 'workspace.writePage',
      { ...input, requestId: randomUUID(), change: { kind: 'appendMarkdown', markdown } }, deps);
    if (!pending.pending) return pending;
    const done = await card.proceed();
    return done.ok ? { ok: true, body: calls.slice(before).find(({ headers }) => headers?.['x-pleiad-workspace-grant']).body } : done;
  };
  const rich = await written('# Plan\n\n| Name | Count |\n| :--- | ---: |\n| a | 1 |\n| b \\| c | 2 |\n\n- one\n- [x] two\n\n```js\nlet a = 1;\n```\n\nline one\nline two');
  const types = rich.body?.change.blocks.map(block => block.type);
  t.ok('Markdown becomes heading, table, list, checklist, code and paragraph blocks',
    JSON.stringify(types) === JSON.stringify(['heading', 'markdownTable', 'bulletList', 'checklistItem', 'codeBlock', 'paragraph']));
  const [, tableBlock] = rich.body?.change.blocks ?? [];
  t.ok('A Markdown table becomes a markdownTable block with header, align and rows', JSON.stringify(tableBlock?.attrs) ===
    JSON.stringify({ header: ['Name', 'Count'], align: ['left', 'right'], rows: [['a', '1'], ['b | c', '2']] }));
  t.ok('Text with line breaks is accepted', rich.body?.change.blocks.at(-1).content.map(node => node.text).join('') === 'line one\nline two');
  const deep = await written('###### Small');
  t.ok('Headings deeper than level 3 are written as level 3', deep.body?.change.blocks[0].attrs.level === 3);
  const image = await registry.invoke(actor, 'workspace.writePage',
    { ...input, requestId: randomUUID(), change: { kind: 'appendMarkdown', markdown: '![x](https://example.com/a.png)' } }, deps);
  t.ok('Images are refused instead of being embedded', image.code === 'INVALID');
  t.ok('appendParagraph is gone', (await registry.invoke(actor, 'workspace.writePage',
    { ...input, change: { kind: 'appendParagraph', text: 'x' } }, deps)).code === 'INVALID');
  t.ok('Replacing text still needs a block ID and keeps its shape', (await registry.invoke(actor, 'workspace.writePage',
    { ...input, change: { kind: 'replaceText', text: 'x' } }, deps)).code === 'INVALID');
  t.ok('Agents cannot use a different conversation', (await registry.invoke(actor, 'workspace.search', { sessionId: 'another' }, deps)).code === 'WORKSPACE_CONVERSATION_REQUIRED');
  t.ok('MCP calls require a bound conversation', (await registry.invoke({ by: 'agent', via: 'mcp' }, 'workspace.search', { sessionId: 'own' }, deps)).code === 'WORKSPACE_CONVERSATION_REQUIRED');
  t.ok('Read-only mode denies writes', (await registry.invoke(actor, 'workspace.writePage', input,
    { ...deps, modeOf: async () => ({ scope: 'readonly', autonomy: 'ask' }) })).code === 'READ_ONLY_MODE');
  const search = await registry.invoke(actor, 'workspace.search', { workspaceId: organization }, deps);
  t.ok('An existing conversation can explicitly target an organization', search.ok &&
    calls.at(-2).body.workspace === organization && !Object.hasOwn(calls.at(-1).body, 'workspaceId'));
  t.ok('An explicit non-member organization is denied without falling back to personal',
    (await registry.invoke(actor, 'workspace.search', { workspaceId: nonMember }, deps)).code === 'WORKSPACE_FORBIDDEN' &&
    !calls.some(call => call.body.workspace === nonMember));
  t.ok('Plus denies an organization write when the member has only view access',
    (await registry.invoke(actor, 'workspace.writePage', { ...input, workspaceId: organization }, deps)).code === 'WORKSPACE_FORBIDDEN');
  // A workspace scheduled for deletion refuses every write, and says so as its own answer (not a conflict to retry)
  const refused = await registry.invoke(actor, 'workspace.writePage', { ...input, workspaceId: scheduled }, deps);
  t.ok('A workspace scheduled for deletion refuses a write with WORKSPACE_READ_ONLY', refused.code === 'WORKSPACE_READ_ONLY');
  signedIn = false;
  t.ok('Signed-out users get a sign-in reason for reads and writes',
    (await registry.invoke(actor, 'workspace.search', {}, deps)).code === 'WORKSPACE_SIGN_IN_REQUIRED' &&
    (await registry.invoke(actor, 'workspace.writePage', input, deps)).code === 'WORKSPACE_SIGN_IN_REQUIRED');
}
