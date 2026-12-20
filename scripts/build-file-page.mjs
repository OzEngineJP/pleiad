import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';
import ts from 'typescript';
import { referenceTargets } from '../core/static-bundle-omit.mjs';

// ページは主画面と別の文書。HTML から直接読む翻訳（辞書の相対 URL とホストの i18next を使う）
// とその依存先をたどり、ページの束でも同じ実体を使う。共有するファイル名の一覧は持たない。
export async function buildFilePage(web, outDir, watch) {
  const entry = 'file-page.mjs';
  const assets = path.join(outDir, 'assets');
  const raw = new Set();
  const generated = path.join(web, 'generated/assets', entry);
  async function visit(file) {
    if (file === generated || raw.has(file)) return;
    raw.add(file);
    watch(file);
    const source = await readFile(file, 'utf8');
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (fileName.startsWith('.')) await visit(path.resolve(path.dirname(file), fileName));
      else if (!fileName.startsWith('node:')) raw.add(fileURLToPath(import.meta.resolve(fileName)));
    }
  }
  const html = path.join(web, 'pages/index.html');
  watch(html);
  for (const url of referenceTargets('/pages/index.html', await readFile(html, 'utf8'))) {
    if (url.endsWith('.mjs')) await visit(path.join(web, url));
  }

  // 主画面の入口・共有 chunk を変えないよう、別にビルドする。
  await build({
    configFile: false, publicDir: false, base: './',
    plugins: [react(), {
      name: 'pleiad-file-page',
      enforce: 'pre',
      resolveId(id, importer) {
        if (!importer || !id.startsWith('.')) return;
        const target = path.resolve(path.dirname(importer), id);
        if (raw.has(target)) return { id: normalizePath(target), external: true };
      },
      generateBundle(_, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk') continue;
          for (const id of chunk.moduleIds) {
            if (id.startsWith('\0')) continue;
            const file = path.resolve(id.split('?')[0]);
            if (file.startsWith(web + path.sep)) watch(file);
            if (raw.has(file)) this.error(`Page module both bundled and served separately: ${path.relative(web, file)}`);
          }
        }
      },
    }],
    build: {
      outDir: assets, emptyOutDir: false, cssCodeSplit: false,
      rollupOptions: {
        input: path.join(web, 'ui/data/file-page-mount.mjs'),
        preserveEntrySignatures: 'strict', makeAbsoluteExternalsRelative: false,
        output: {
          entryFileNames: entry, chunkFileNames: 'file-page-[hash].mjs',
          assetFileNames: 'file-page[extname]',
          // 入口も chunk も generated/assets/。Plus の /_app/releases/<id>/ の中で相対解決する。
          paths: id => normalizePath(path.relative(path.dirname(generated), id)),
        },
      },
    },
  });
}
