// Pleiad Plus のモデル接続（core/plus/model-connection.mjs）の一覧: Plus に /v1/models が無い（404・405）ときは
// 組み込みの一覧を出し、ほかの誤りは隠さない。Plus が一覧を返すときはそちらを使う。
import assert from 'node:assert/strict';
import { createPlusModelConnection } from '../../core/plus/model-connection.mjs';

export const name = 'plus-model-connection';
export const title = 'Plus のモデル一覧: /v1/models が無いときは組み込み（Qwen・DeepSeek V4.1 Flash）、ほかの誤りは投げる、返った一覧を使う';

const fail = status => Object.assign(new Error(`HTTP ${status}`), { status });
const connection = request => createPlusModelConnection({ apiBase: 'https://api.example', client: { request } });

export default async function (t) {
  const calls = [];
  const builtIn = await connection(async (method, resource, options) => {
    calls.push([method, resource, options.auth]);
    throw fail(404);
  }).models();
  assert.deepEqual(calls, [['GET', '/v1/models', false]]);
  assert.deepEqual(Object.keys(builtIn), ['qwen/qwen3.8-27b', 'deepseek/deepseek-v4.1-flash-1017']);
  for (const model of Object.values(builtIn)) assert.deepEqual(model.efforts, ['low', 'medium', 'high']);
  assert.equal(builtIn['deepseek/deepseek-v4.1-flash-1017'].label, 'DeepSeek V4.1 Flash');
  assert.equal(builtIn['qwen/qwen3.8-27b'].label, 'Qwen3.8 27B');
  t.ok('/v1/models が 404 なら組み込みの Qwen と DeepSeek V4.1 Flash を、推論の強さ low・medium・high と名前付きで出す', true);

  assert.deepEqual(Object.keys(await connection(async () => { throw fail(405); }).models()),
    ['qwen/qwen3.8-27b', 'deepseek/deepseek-v4.1-flash-1017']);
  t.ok('405 も組み込みの一覧', true);

  await assert.rejects(connection(async () => { throw fail(500); }).models(), /HTTP 500/);
  t.ok('500 は組み込みに逃げずに投げる', true);

  const served = await connection(async () => ({ data: [{ id: 'vendor/model-a', name: 'Model A', reasoning_efforts: ['high'] }] })).models();
  assert.deepEqual(served, { 'vendor/model-a': { name: 'Model A', label: 'Model A', efforts: ['high'] } });
  t.ok('Plus が一覧を返せば組み込みは混ぜない', true);
}
