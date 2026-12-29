import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createRoot, settleReactViews } from './react-views.mjs';
export { flushSync } from 'react-dom';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderToolCall as createToolRow } from '../../web/render.mjs';

let presentation;
let current;

async function loadPresentation() {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../../web/ui/history/HistoryBodies.tsx', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    write: false,
    plugins: [{
      name: 'share-history-modules',
      setup(build) {
        build.onResolve({ filter: /\.mjs$/ }, args => ({
          path: new URL(args.path, pathToFileURL(args.importer)).href, external: true,
        }));
        build.onResolve({ filter: /^(react|react-dom)(\/|$)/ }, args => ({
          path: import.meta.resolve(args.path), external: true,
        }));
      },
    }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

export function withReactHistory(run) {
  return async t => {
    const { createHistoryBodies } = await (presentation ??= loadPresentation());
    const dom = new JSDOM('<main></main>', { url: 'http://localhost/', pretendToBeVisual: true });
    const globals = ['window', 'document', 'MutationObserver', 'Event', 'KeyboardEvent', 'MouseEvent',
      'HTMLElement', 'Node', 'CustomEvent', 'AbortController', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'];
    const saved = globals.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
    for (const name of globals) {
      const value = name === 'window' ? dom.window : dom.window[name];
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }
    const thread = document.querySelector('main');
    const bodies = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
    current = { thread, bodies };
    try {
      return await run(t);
    } finally {
      current = undefined;
      bodies.dispose();
      // HistoryBodies.release は取り外した行のアンマウントを setTimeout に積む。
      await new Promise(resolve => setTimeout(resolve, 0));
      await settleReactViews();
      dom.window.close();
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    }
  };
}

export function renderToolCall(name, input, options) {
  const { thread, bodies } = current;
  const card = createToolRow(name, input, { ...options, projectTool: bodies });
  thread.append(card);
  return card;
}

export const historyBodies = () => current.bodies;
