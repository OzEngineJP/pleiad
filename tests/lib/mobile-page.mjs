import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

export async function mobilePage() {
  const root = new URL('../../mobile/www/', import.meta.url);
  const dom = new JSDOM(readFileSync(new URL('index.html', root)), {
    runScripts: 'outside-only', url: 'https://localhost/',
  });
  const w = dom.window;
  const calls = [];
  const remote = {
    addListener() {}, info: async () => ({}), takePairLink: async () => ({}), takeOpenPair: async () => ({}),
    boot: async () => ({ status: 'signed-out' }),
  };
  for (const name of ['list', 'rename', 'remove']) remote[name] = async () => { calls.push(name); return []; };
  w.Capacitor = { Plugins: { PleiadRemote: remote } };
  w.matchMedia = () => ({ matches: true, addEventListener() {} });
  for (const script of w.document.querySelectorAll('script[src]')) {
    w.eval(readFileSync(new URL(script.getAttribute('src'), root), 'utf8'));
  }
  await new Promise(resolve => setImmediate(resolve));
  return { window: w, calls };
}
