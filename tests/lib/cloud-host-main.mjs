import { registerHooks } from 'node:module';

// 組織のクラウドのホスト（PLEIAD_KIND=cloud）の入口。本番の cloud は Pleiad Agent だけを使えるので、
// 試験では fake を Pleiad Agent の名で差し込む（managed-host.mjs と同じ。環境変数の操作や meta の書き込みはしない）。
const fakeModule = new URL('../../core/backends/fake.mjs', import.meta.url).href;
const source = `import { backend as fake } from ${JSON.stringify(fakeModule)};
export const backend = { ...fake, id: 'pleiad-agent', label: 'Pleiad Agent' };`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './pleiad-agent.mjs' && context.parentURL?.endsWith('/core/backends/index.mjs')) {
      return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

await import('../../core/server.mjs');
