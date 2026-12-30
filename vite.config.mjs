import { fileURLToPath } from 'node:url';
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { copiedToStandalone, SHARED_BROWSER_MODULES } from './core/published-web.mjs';
import { buildFilePage } from './scripts/build-file-page.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const source = path.join(root, 'web');
// 束ねずに web/ のファイルをそのまま読むモジュール（理由は core/published-web.mjs）
const browserModules = new Set(SHARED_BROWSER_MODULES);
const hostEntries = {
  react: 'web/ui/entry.tsx',
  client: 'web/client.mjs',
  'client-conversation': 'web/ui/data/client-conversation.mjs',
  store: 'web/ui/data/ui-store.mjs',
  query: 'web/ui/data/query-engine.mjs',
  // プレビューの OS の窓（web/preview-window.html）。窓の分だけの小さい束で、react.mjs の全体は読まない
  'preview-window': 'web/ui/data/preview-window-mount.mjs',
};

export default defineConfig(({ mode }) => {
  const distribution = path.resolve(root, process.env.PLEIAD_WEB_OUTPUT ?? (mode === 'watch' ? 'temporary/react-web/web' : 'web'));
  const outDir = path.join(distribution, 'generated');
  const entries = distribution === source ? hostEntries : { ...hostEntries, workspace: 'web/ui/data/plus-workspace.mjs' };
  return {
    test: {
      css: { include: /data-location\.css/ },
      setupFiles: ['./tests/lib/source-read-guard.cjs', './tests/lib/testing-library-setup.cjs'],
      // Testing Library の待ち（5 秒）を何度か並べても切れないよう、試験全体は十分に長く取る
      testTimeout: 30_000,
    },
  base: './',
  publicDir: false,
  plugins: [
    react(),
    {
      name: 'pleiad-shared-browser-modules',
      apply: 'build',
      enforce: 'pre',
      resolveId(id, importer) {
        if (!importer || !id.startsWith('.')) return;
        const target = path.resolve(path.dirname(importer), id);
        const generated = path.relative(source, target).split(path.sep).join('/');
        const entries = {
          'generated/react.mjs': 'ui/entry.tsx',
          'generated/store.mjs': 'ui/data/ui-store.mjs',
          'generated/client-conversation.mjs': 'ui/data/client-conversation.mjs',
          'generated/workspace.mjs': 'ui/data/plus-workspace.mjs',
        };
        // 入口の id（Vite が / 区切りに直したもの）と食い違わないよう、ここでも / 区切りで返す。
        // Windows で \ のまま返すと、react.mjs 経由の import が入力の入口と別のモジュールになり、
        // 画面と registerPlusSettingsContract などが別々の状態を持つ束が 2 つできる
        if (entries[generated]) return path.join(source, entries[generated]).split(path.sep).join('/');
        const relative = path.relative(source, target);
        if (browserModules.has(relative)) return { id: `/${relative}`, external: true };
      },
      renderChunk(code, chunk) {
        // 下の output.paths は assets/ の中の chunk（generated/assets/*.mjs）を前提に ../../ と書く。
        // generated/ の直下に出す入口（store.mjs）は 1 つ浅いので ../ にする。../../ のままだと、
        // /_app/releases/<id>/ の下で配る Plus の画面では release の外（/_app/releases/i18n.mjs）を読んで 404 になる
        // （ふつうのホストは URL が根で止まるので、気づかずに動く）
        if (chunk.fileName.includes('/')) return null;
        const shared = [...browserModules].map(file => file.replace(/\./g, '\\.')).join('|');
        return { code: code.replace(new RegExp(`(["'])\\.\\./\\.\\./(${shared})\\1`, 'g'), '$1../$2$1'), map: null };
      },
      async buildStart() {
        if (distribution === source) return;
        for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
          const file = path.join(entry.parentPath, entry.name);
          if (entry.isFile() && copiedToStandalone(path.relative(source, file))) this.addWatchFile(file);
        }
      },
      async writeBundle(_options, bundle) {
        await buildFilePage(source, outDir, file => this.addWatchFile(file));
        // 束ねた web/ の元ファイルの一覧。Plus へ配る束（core/static-bundle-omit.mjs）が、画面が元のファイルとして読まないものを外す根拠にする。
        // web/generated/ の直下に置く（web/generated/.vite は配布物に入らない）。ui/ の元ソースも含む（配らないので外す対象にならないだけ）
        const bundled = new Set();
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk') continue;
          for (const id of Object.keys(chunk.modules)) {
            if (id.startsWith('\0')) continue;
            const relative = path.relative(source, id.split('?')[0]).split(path.sep).join('/');
            if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) bundled.add(relative);
          }
        }
        await writeFile(path.join(outDir, 'bundled-sources.json'), JSON.stringify([...bundled].sort(), null, 1) + '\n');
        const manifest = JSON.parse(await readFile(path.join(outDir, '.vite/manifest.json'), 'utf8'));
        const css = new Set();
        const seen = new Set();
        function collect(key) {
          if (seen.has(key)) return;
          seen.add(key);
          const entry = manifest[key];
          for (const child of entry.imports ?? []) collect(child);
          for (const file of entry.css ?? []) css.add(file);
        }
        for (const [name, key] of Object.entries(entries)) {
          collect(key);
          const stableFile = name + '.mjs';
          if (manifest[key].file !== stableFile) {
            await writeFile(path.join(outDir, stableFile), `export * from './${manifest[key].file}';\n`);
          }
        }
        const styles = [...css].map(file => `<link rel="stylesheet" href="/generated/${file}">`).join('\n');
        await writeFile(path.join(outDir, 'styles.links'), styles);
        if (distribution === source) {
          // Preload the entry's static imports only. Dynamic imports still wait for their caller.
          const imported = new Set();
          function collectImports(file) {
            if (imported.has(file)) return;
            if (!file.startsWith('/') && bundle[file]?.type !== 'chunk') return;
            imported.add(file);
            for (const dep of bundle[file]?.imports ?? []) collectImports(dep);
          }
          collectImports(manifest[entries.client].file);
          const startup = [...imported].map(file => file.startsWith('/') ? file : '/generated/' + file)
            .map(href => `<link rel="modulepreload" href="${href}">`).join('\n');
          await writeFile(path.join(outDir, 'startup.links'), startup);
        }
        if (distribution !== source) {
          await cp(source, distribution, {
            recursive: true,
            filter: file => copiedToStandalone(path.relative(source, file)),
          });
          // The desktop server supplies these package files at runtime. A
          // standalone distribution must carry them at the same relative URLs.
          await cp(fileURLToPath(import.meta.resolve('i18next')), path.join(distribution, 'vendor/i18next.mjs'));
          const pdf = path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
          for (const file of ['build/pdf.mjs', 'build/pdf.worker.mjs', 'cmaps', 'standard_fonts', 'wasm']) {
            await cp(path.join(pdf, file), path.join(distribution, 'vendor/pdfjs', file), { recursive: true });
          }
        }
      },
    },
  ],
  build: {
    outDir,
    emptyOutDir: true,
    manifest: true,
    rollupOptions: {
      makeAbsoluteExternalsRelative: false,
      input: Object.fromEntries(Object.entries(entries).map(([name, file]) => [name, path.join(root, file)])),
      preserveEntrySignatures: 'strict',
      output: {
        // Shared modules live beside generated/ in the host, iframe and pinned release.
        paths: id => browserModules.has(id.slice(1)) ? `../../${id.slice(1)}` : id,
        // The client imports the store at boot. Serve its entry directly so
        // Chromium can fetch it without a second module request.
        entryFileNames: ({ name }) => name === 'store' ? 'store.mjs' : 'assets/[name]-[hash].mjs',
        chunkFileNames: 'assets/[name]-[hash].mjs',
      },
    },
  },
  };
});
