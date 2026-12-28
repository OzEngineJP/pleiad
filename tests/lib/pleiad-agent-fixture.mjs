import { createRequire } from 'node:module';
import { installFakePlusModels, startFakePlus } from './fake-plus.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

export async function startPleiadAgentFixture(options, { packagedRoot } = {}) {
  const cli = packagedRoot
    ? createRequire(path.join(packagedRoot, 'package.json')).resolve('pleiad-agent/cli')
    : process.env.PLEIAD_AGENT_BIN || require.resolve('pleiad-agent/cli');
  const fixture = path.resolve(path.dirname(cli), 'adapters/stdio/fixtures/model.mjs');
  const { startScriptedModel } = await import(pathToFileURL(fixture).href);
  const model = await startScriptedModel(options);
  return {
    model,
    close: model.close,
    env: {
      PLEIAD_BACKENDS: 'pleiad-agent',
      PLEIAD_AGENT_BIN: packagedRoot ? '' : cli,
      PLEIAD_AGENT_PROVIDER: 'openai',
      PLEIAD_AGENT_MODEL: 'fixture',
      PLEIAD_AGENT_BASE_URL: model.baseUrl,
      PLEIAD_AGENT_KEY_ID: '',
      PLEIAD_AGENT_API_KEY: options?.token ?? '',
    },
  };
}

export async function cloudModel(baseUrl, key, modelOptions = {}) {
  const plus = await startFakePlus();
  const runtime = { tenantId: '11111111-1111-4111-8111-111111111111',
    cloudHostId: '22222222-2222-4222-8222-222222222222', generation: 2, token: 'r'.repeat(43) };
  const completions = installFakePlusModels(plus, { upstream: baseUrl + '/chat/completions', upstreamKey: key, runtime, ...modelOptions });
  return { close: plus.close, completions, env: {
    PLEIAD_KIND: 'cloud', PLEIAD_PLUS_API: plus.url,
    PLEIAD_CLOUD_RUNTIME_TOKEN: runtime.token, PLEIAD_CLOUD_TENANT_ID: runtime.tenantId,
    PLEIAD_CLOUD_HOST_ID: runtime.cloudHostId, PLEIAD_CLOUD_GENERATION: String(runtime.generation),
  } };
}
