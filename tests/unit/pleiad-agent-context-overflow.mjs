import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { cloudModel, startPleiadAgentFixture } from '../lib/pleiad-agent-fixture.mjs';

export const name = 'pleiad-agent-context-overflow';
export const title = 'モデルが長すぎると断った回を、Pleiad Agent が圧縮して 1 回やり直す（Plus の 413・自分の接続先の 400）';

async function startOverflowOnceModel({ token, status, body, trigger }) {
  const fixture = await startPleiadAgentFixture({ token, reply: () => 'ok' });
  const upstream = fixture.model.baseUrl + '/chat/completions';
  const calls = [];
  let overflows = 0;
  const server = http.createServer(async (request, response) => {
    if (request.method !== 'POST' || new URL(request.url, 'http://x').pathname !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const parsed = JSON.parse(text);
    calls.push(parsed);
    const last = parsed.messages.at(-1)?.content;
    const lastText = typeof last === 'string' ? last : JSON.stringify(last);
    if (!overflows && lastText.includes(trigger)) {
      overflows++;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
      return;
    }
    try {
      const upstreamResponse = await fetch(upstream, { method: 'POST',
        headers: { authorization: request.headers.authorization ?? '', 'content-type': 'application/json' }, body: text });
      response.writeHead(upstreamResponse.status, { 'content-type': upstreamResponse.headers.get('content-type') ?? 'application/json' });
      if (upstreamResponse.body) for await (const chunk of upstreamResponse.body) response.write(chunk);
      response.end();
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    fixture,
    calls,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    overflowed: () => overflows,
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
      await fixture.close();
    },
  };
}

function checkTurn(t, { label, model, trigger, turn, events }) {
  const withTrigger = model.calls.filter(call => call.messages.some(message => message.role === 'user' && message.content === trigger));
  const first = withTrigger[0];
  const retried = withTrigger.at(-1);
  t.ok(`${label}でもターンは成功し、断られたのは 1 回`,
    turn.outcome === 'ok' && model.overflowed() === 1,
    JSON.stringify({ outcome: turn.outcome, overflows: model.overflowed(), results: events.filter(event => event.type === 'turnResult') }));
  t.ok('やり直しの前に会話が圧縮される',
    events.some(event => event.type === 'compaction' && event.phase === 'complete') &&
    withTrigger.length === 2 && retried.messages.length < first.messages.length,
    JSON.stringify({ events: events.filter(event => event.type === 'compaction'), requests: withTrigger.map(call => call.messages.length) }));
}

async function runManagedScenario(t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-overflow-managed-'));
  const token = 'overflow-managed-key';
  const trigger = '[overflow-managed]';
  const body = { error: { code: 'too_large', message: 'proxy byte limit; managed-secret-never-send' } };
  const model = await startOverflowOnceModel({ token, status: 413, body, trigger });
  const cloud = await cloudModel(model.baseUrl, token);
  let server, client;
  try {
    server = await startServer({ dataDir: path.join(scratch, 'data'), env: {
      ...model.fixture.env,
      ...cloud.env,
      PLEIAD_AGENT_BASE_URL: 'http://127.0.0.1:1/v1',
    } });
    client = await open(server);
    const { sessionId } = await client.cmd('newSession', { backend: 'pleiad-agent', cwd: scratch });
    await client.cmd('setTurnSettings', { sessionId, model: 'fixture' });
    for (let index = 0; index < 6; index++) {
      const seed = await client.runTurn({ sessionId, prompt: `seed ${index}` }, { ms: 20_000 });
      assert.equal(seed.outcome, 'ok', `seed ${index}: ${JSON.stringify(seed.events.filter(event => event.type === 'turnResult'))}`);
    }
    const mark = client.mark();
    const turn = await client.runTurn({ sessionId, prompt: trigger }, { ms: 30_000 });
    checkTurn(t, { label: 'Plus の 413 too_large', model, trigger, turn, events: client.since(mark) });
  } finally {
    client?.close();
    await server?.stop();
    await cloud.close();
    await model.close();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

async function runDirectScenario(t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-overflow-direct-'));
  const token = 'overflow-direct-key';
  const trigger = '[overflow-direct]';
  const body = { error: { message: 'maximum context length is 4 tokens; direct-secret-never-send' } };
  const model = await startOverflowOnceModel({ token, status: 400, body, trigger });
  const saved = {};
  for (const key of Object.keys(model.fixture.env)) saved[key] = process.env[key];
  try {
    Object.assign(process.env, model.fixture.env, { PLEIAD_AGENT_BASE_URL: model.baseUrl });
    const { backend } = await import('../../core/backends/pleiad-agent.mjs');
    let sessionId = null;
    const run = async prompt => {
      const events = [];
      await backend.runTurn({ ...(sessionId ? { sessionId } : {}), messageId: randomUUID(), prompt, cwd: scratch, model: 'fixture', mode: 'bypass', emit: event => {
        events.push(event);
        if (event.type === 'session') sessionId = event.sessionId;
      } });
      return { events, outcome: events.find(event => event.type === 'turnResult')?.outcome ?? null };
    };
    for (let index = 0; index < 6; index++) {
      const seed = await run(`seed ${index}`);
      assert.equal(seed.outcome, 'ok', `seed ${index}: ${JSON.stringify(seed.events.filter(event => event.type === 'turnResult'))}`);
    }
    const turn = await run(trigger);
    checkTurn(t, { label: '自分の接続先の 400 maximum context length', model, trigger, turn, events: turn.events });
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await model.close();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

export default async function (t) {
  await runManagedScenario(t);
  await runDirectScenario(t);
}
