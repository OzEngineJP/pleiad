import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function loadReactView(url) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(url)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    write: false,
    plugins: [{
      name: 'share-web-modules',
      setup(build) {
        build.onResolve({ filter: /^\.{1,2}\/.*\.mjs$/ }, args => ({
          path: new URL(args.path, pathToFileURL(args.importer)).href, external: true,
        }));
        build.onResolve({ filter: /^(react|react-dom)(\/|$)/ }, args => ({
          path: import.meta.resolve(args.path), external: true,
        }));
      },
    }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}
