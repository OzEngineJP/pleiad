// 料金の宛て先（billing）が、バックエンドの内部呼び出しから Plus の接続の authorization まで届く（料金 v2）。
// 届かないと、組織の会話でも個人の券で払ってしまう。Pleiad Agent の実体（固定のモデル）を使い、Plus の接続だけ差し替える
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startPleiadAgentFixture } from '../lib/pleiad-agent-fixture.mjs';

export const name = 'plus-billing-passthrough';
export const title = '料金の宛て先が、内部呼び出し → Plus の接続の authorization まで届く';

export default async function (t) {
  const fixture = await startPleiadAgentFixture({ token: 'passthrough-key', reply: () => 'ok' });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-billing-'));
  const saved = {};
  for (const key of Object.keys(fixture.env)) saved[key] = process.env[key];
  try {
    Object.assign(process.env, fixture.env, { PLEIAD_AGENT_MODEL: '', PLEIAD_AGENT_BASE_URL: '', PLEIAD_AGENT_API_KEY: '' });
    const { backend } = await import('../../core/backends/pleiad-agent.mjs');
    const seen = [];
    const plus = {
      url: new URL(fixture.model.baseUrl + '/chat/completions'),
      async models() { return { fixture: { label: 'Fixture', vision: false, context: 32_000 } }; },
      async authorization(model, signal, billing) {
        seen.push({ model, billing });
        return { key: 'passthrough-key', headers: {} };
      },
    };
    backend.attachHost({ pleiadAgentPlus: plus, pleiadAgentModelKey: async () => null });

    const W = '44444444-4444-4444-8444-444444444444';
    const billing = { tenantId: W, purpose: 'title', source: 'internal' };
    const text = await backend.internalTurn({ prompt: 'hello', model: 'fixture', cwd: scratch, billing });
    assert.equal(text?.text ?? text, 'ok');
    assert.ok(seen.length >= 1);
    assert.deepEqual(seen[0].billing, billing);
    assert.equal(seen[0].model, 'fixture');
    t.ok('internalTurn に渡した billing が、そのまま Plus の接続の authorization に届く', true);

    seen.length = 0;
    await backend.internalTurn({ prompt: 'hello', model: 'fixture', cwd: scratch });
    assert.ok(seen.length >= 1);
    assert.equal(seen[0].billing, undefined);
    t.ok('billing の無い呼び出し（古い呼び元）は undefined のまま届き、接続側で個人になる', true);
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await fixture.close();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
