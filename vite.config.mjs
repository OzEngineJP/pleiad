import { fileURLToPath } from 'node:url';
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const root = fileURLToPath(new URL('.', import.meta.url));
const source = path.join(root, 'web');
const browserModules = new Set([
  'chrome-control.mjs', 'folder-upload.mjs', 'i18n.mjs', 'md-render.mjs', 'render.mjs',
  'present-lazy.mjs', 'server-clock.mjs', 'settings-trace.mjs', 'system-messages.mjs',
  'user-message.mjs', 'visualize-frame.mjs',
]);
const entries = {
  react: 'web/ui/entry.tsx',
  store: 'web/ui/data/ui-store.mjs',
  query: 'web/ui/data/query-engine.mjs',
};

export default defineConfig(({ mode }) => {
  const distribution = path.resolve(root, process.env.PLEIAD_WEB_OUTPUT ?? (mode === 'watch' ? 'temporary/react-web/web' : 'web'));
  const outDir = path.join(distribution, 'generated');
  return {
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
        const relative = path.relative(source, path.resolve(path.dirname(importer), id));
        if (browserModules.has(relative)) return { id: `/${relative}`, external: true };
      },
    },
    {
      name: 'pleiad-web-entries',
      apply: 'build',
      enforce: 'pre',
      resolveId(id, importer) {
        // The page and the legacy client share the same initialized language and dictionaries.
        if (importer && id.startsWith('.') && path.resolve(path.dirname(importer), id) === path.join(source, 'i18n.mjs')) {
          return { id: '/i18n.mjs', external: 'absolute' };
        }
      },
      async buildStart() {
        if (distribution === source) return;
        for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
          const file = path.join(entry.parentPath, entry.name);
          if (entry.isFile() && !/^(ui|generated)[\\/]/.test(path.relative(source, file))) this.addWatchFile(file);
        }
      },
      async writeBundle() {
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
        if (distribution !== source) {
          await cp(source, distribution, {
            recursive: true,
            filter: file => !/^(ui|generated)([\\/]|$)/.test(path.relative(source, file)),
          });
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
        // The read-only iframe serves the same chunks under /_pleiad/assets/.
        // Resolve shared modules from the deployed web root in either listener.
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
