import { z } from 'zod';
import { defineOp, OpError } from '../ops/registry.mjs';

const ref = z.object({
  tenantId: z.uuid(), workspaceId: z.uuid(), databaseId: z.uuid(), viewId: z.uuid(),
});
const entry = ref.extend({ title: z.string(), viewName: z.string(), workspaceName: z.string().nullable() });
const catalog = z.object({ boards: z.array(entry) });
const target = ref.pick({ tenantId: true, workspaceId: true });
const targets = z.object({ targets: z.array(target.extend({ workspaceName: z.string() })) });
const createInput = target.extend({
  tenantId: target.shape.tenantId.describe('agent:ops.todoBoards.create.tenantId'),
  workspaceId: target.shape.workspaceId.describe('agent:ops.todoBoards.create.workspaceId'),
  title: z.string().trim().min(1).max(100).describe('agent:ops.todoBoards.create.title'),
});
const board = z.object({
  title: z.string(), viewName: z.string(),
  url: z.url({ protocol: /^https?$/ }),
  columns: z.array(z.object({ id: z.uuid(), label: z.string() })),
  conversation: z.boolean(),
  nextOffset: z.number().int().nonnegative().nullable(),
  rows: z.array(z.object({
    title: z.string(), columnId: z.uuid().nullable(),
    conversationStates: z.array(z.enum(['not_started', 'running', 'completed', 'failed'])),
  })),
});
const base = '/v1/todo-boards';
const unavailable = () => new OpError('TODO_BOARDS_UNAVAILABLE', 'Could not reach the Plus board service');

export function createTodoBoards(session) {
  async function request(method, path, schema, { body, isBoard = false } = {}) {
    const state = session.snapshot();
    if (!state.signedIn) throw new OpError(state.available ? 'TODO_BOARDS_SIGN_IN' : 'TODO_BOARDS_UNAVAILABLE', 'Plus sign-in is required');
    try {
      const value = await session.client.request(method, path, { body, redirect: 'error' });
      const latest = session.snapshot();
      // A response from the previous account must never reach the current screen.
      if (!latest.signedIn || latest.uid !== state.uid) throw unavailable();
      return schema.parse(value);
    } catch (error) {
      if (error.status === 401 || error.code === 'unauthenticated') throw new OpError('TODO_BOARDS_SIGN_IN', 'Plus sign-in is required');
      if (error.status === 403 || (error.status === 404 && isBoard && error.code === 'not_found')) {
        throw new OpError('TODO_BOARDS_FORBIDDEN', 'This Plus board cannot be opened');
      }
      throw unavailable();
    }
  }

  return {
    catalog: () => request('GET', base, catalog),
    targets: () => request('GET', `${base}/targets`, targets),
    create: args => request('POST', base, entry, { body: args }),
    board: ({ tenantId, workspaceId, databaseId, viewId, offset }) =>
      request('GET', `${base}/${tenantId}/${workspaceId}/${databaseId}/${viewId}?offset=${offset}`, board, { isBoard: true }),
  };
}

export const todoBoardOps = [
  defineOp({
    whenStopped: 'wake',
    id: 'todoBoards.targets', summary: 'agent:ops.todoBoards.targets.summary', risk: 'read',
    input: z.object({}), output: targets, surfaces: { ui: true, mcp: false, cli: false },
    handler: ctx => ctx.todoBoards.targets(),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'todoBoards.create', summary: 'agent:ops.todoBoards.create.summary', risk: 'write',
    riskReason: 'The signed-in user explicitly submits the new board form; creation leaves existing boards intact.',
    input: createInput, output: entry, surfaces: { ui: true, mcp: false, cli: false },
    handler: (ctx, args) => ctx.todoBoards.create(args),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'todoBoards.catalog', summary: 'agent:ops.todoBoards.catalog.summary', risk: 'read',
    input: z.object({}), output: catalog, surfaces: { ui: true, mcp: false, cli: false },
    handler: ctx => ctx.todoBoards.catalog(),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'todoBoards.read', summary: 'agent:ops.todoBoards.read.summary', risk: 'read',
    input: ref.extend({
      tenantId: ref.shape.tenantId.describe('agent:ops.todoBoards.read.tenantId'),
      workspaceId: ref.shape.workspaceId.describe('agent:ops.todoBoards.read.workspaceId'),
      databaseId: ref.shape.databaseId.describe('agent:ops.todoBoards.read.databaseId'),
      viewId: ref.shape.viewId.describe('agent:ops.todoBoards.read.viewId'),
      offset: z.number().int().min(0).max(2147483647).default(0).describe('agent:ops.todoBoards.read.offset'),
    }), output: board,
    surfaces: { ui: true, mcp: false, cli: false },
    handler: (ctx, args) => ctx.todoBoards.board(args),
  }),
];
