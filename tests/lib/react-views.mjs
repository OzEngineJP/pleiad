import { createRequire } from 'node:module';

// react-dom が使うものと同じキューを参照する（依存が入れ子でも別の scheduler を使わない）。
const require = createRequire(import.meta.resolve('react-dom/client'));
const roots = new Map();
const problems = [];

export function createRoot(container, options) {
  const root = require('react-dom/client').createRoot(container, options);
  const unmount = root.unmount.bind(root);
  const site = new Error().stack?.split('\n').find(line => line.includes('/tests/') && !line.includes('react-views.mjs'));
  roots.set(root, site?.slice(site.lastIndexOf('/tests/') + 1).replace(/\)$/, ''));
  root.unmount = () => {
    unmount();
    roots.delete(root);
  };
  return root;
}

// window を戻す前と、試験が途中で止まった場合の最後の後始末で呼ぶ。
export async function settleReactViews({ suiteEnd = false } = {}) {
  const leaked = roots.size;
  for (const [root, site] of roots) {
    problems.push(`React root を破棄せずに残した ${site?.trim() ?? ''}`);
    try { root.unmount(); }
    catch (error) { problems.push(String(error)); }
    roots.delete(root);
  }
  if (!suiteEnd || leaked) {
    // アンマウント後の処理も window.event を読む。React が途中で処理を譲っても、
    // 同じ優先度の末尾に入れた処理まで待てば、先に window を消さずに済む。
    const scheduler = require('scheduler');
    await new Promise(resolve => scheduler.unstable_scheduleCallback(scheduler.unstable_NormalPriority, () => resolve()));
  }
  const { takeLanguageLeaksForTest } = await import('../../web/i18n.mjs');
  const count = takeLanguageLeaksForTest();
  if (count) problems.push(`言語の受け手が ${count} 件残った`);
}

export function consumeReactViewProblems() {
  return problems.splice(0);
}
