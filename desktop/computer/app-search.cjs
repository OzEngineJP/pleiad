'use strict';

const norm = s => String(s ?? '').normalize('NFKC').toLowerCase().trim();

// 実行中とインストール済みで表示名が違うことがある。両方で照合し、起動には実行中の情報を優先する。
function rankApps(name, running, installed, basename, suffix) {
  const query = norm(name);
  const q = query.replace(suffix, '');
  if (!q) return [];
  const active = new Map(running.map(app => [app.id, app]));
  const hits = new Map();
  for (const app of [...running, ...installed]) {
    const label = norm(app.name), id = norm(app.aumid ?? app.bundleId);
    const files = [norm(app.executable), norm(basename(app.path || ''))].filter(Boolean);
    const bases = files.map(file => file.replace(suffix, ''));
    let score;
    if (query === norm(app.id) || files.includes(query) || query === label) score = 120;
    else if (q === label || bases.includes(q)) score = 110;
    else if (q === id) score = 100;
    else if (label.startsWith(q)) score = 80;
    else if (bases.some(base => base.startsWith(q))) score = 75;
    else if (label.includes(q)) score = 60;
    else if (bases.some(base => base.includes(q))) score = 55;
    else if (id.includes(q)) score = 40;
    else continue;
    if (active.has(app.id)) score += 5;
    if (!hits.has(app.id) || score > hits.get(app.id).score) hits.set(app.id, { app: active.get(app.id) ?? app, score });
  }
  return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, 10).map(hit => hit.app);
}

module.exports = { rankApps };
