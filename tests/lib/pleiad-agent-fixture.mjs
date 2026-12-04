import { createRequire } from 'node:module';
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
