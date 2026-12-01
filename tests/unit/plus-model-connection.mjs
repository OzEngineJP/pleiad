// Pleiad Plus のモデル接続（core/plus/model-connection.mjs）の一覧: Plus に /v1/models が無い（404・405）ときは
// 組み込みの一覧を出し、ほかの誤りは隠さない。Plus が一覧を返すときはそちらを使う。
import assert from 'node:assert/strict';
import { createPlusModelConnection } from '../../core/plus/model-connection.mjs';

export const name = 'plus-model-connection';
export const title = 'Plus のモデル一覧: /v1/models が無いときは組み込み（Qwen・DeepSeek V4.1 Flash・GLM 5.3 Flash）、ほかの誤りは投げる、返った一覧を使う';

const fail = status => Object.assign(new Error(`HTTP ${status}`), { status });
const connection = request => createPlusModelConnection({ apiBase: 'https://api.example', client: { request } });
const BUILT_IN = ['qwen/qwen3.8-27b', 'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash'];

export default async function (t) {
  const calls = [];
  const builtIn = await connection(async (method, resource, options) => {
    calls.push([method, resource, options.auth]);
    throw fail(404);
  }).models();
  assert.deepEqual(calls, [['GET', '/v1/models', false]]);
  assert.deepEqual(Object.keys(builtIn), BUILT_IN);
  for (const model of Object.values(builtIn)) assert.deepEqual(model.efforts, ['low', 'medium', 'high']);
  assert.equal(builtIn['deepseek/deepseek-v4.1-flash-1017'].label, 'DeepSeek V4.1 Flash');
  assert.equal(builtIn['qwen/qwen3.8-27b'].label, 'Qwen3.8 27B');
  assert.equal(builtIn['z-ai/glm-5.3-flash'].label, 'GLM 5.3 Flash');
  t.ok('/v1/models が 404 なら組み込みの Qwen・DeepSeek V4.1 Flash・GLM 5.3 Flash を、推論の強さ low・medium・high と名前付きで出す', true);

  assert.deepEqual(Object.keys(await connection(async () => { throw fail(405); }).models()), BUILT_IN);
  t.ok('405 も組み込みの一覧', true);

  await assert.rejects(connection(async () => { throw fail(500); }).models(), /HTTP 500/);
  t.ok('500 は組み込みに逃げずに投げる', true);

  const served = await connection(async () => ({ data: [{ id: 'vendor/model-a', name: 'Model A', reasoning_efforts: ['high'] }] })).models();
  assert.deepEqual(served, { 'vendor/model-a': { name: 'Model A', label: 'Model A', efforts: ['high'] } });
  t.ok('Plus が一覧を返せば組み込みは混ぜない', true);

  // Plus API の GET /v1/models の形（料金の目安と先に試す提供元も付く）。名前と推論の強さだけを使う。
  const plus = await connection(async () => ({
    object: 'list',
    data: [
      { id: 'vendor/model-b', object: 'model', name: 'Model B', reasoning_efforts: ['low', 'medium', 'high'],
        pricing: { unit: 'credits_per_million_tokens', input: 0.3, output: 1 }, provider_order: ['example'] },
      { id: 'vendor/model-c', object: 'model', name: 'vendor/model-c', reasoning_efforts: [],
        pricing: { unit: 'credits_per_million_tokens', input: 2, output: 4 }, provider_order: [] },
    ],
  })).models();
  assert.deepEqual(plus, {
    'vendor/model-b': { name: 'Model B', label: 'Model B', efforts: ['low', 'medium', 'high'] },
    'vendor/model-c': { label: 'vendor/model-c', efforts: [] },
  });
  t.ok('Plus API の一覧の形（pricing・provider_order 付き）から名前と推論の強さを読む（名前が ID と同じなら ID を出す）', true);
}
