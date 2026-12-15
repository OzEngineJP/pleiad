// 置き場の直書きの lint（tests/lint-data-paths.mjs のラチェット）と、その自己診断。
// データ置き場・実行場所の既定の場所は core/paths.cjs だけが決める（#134）。
import { lintRepo, selftest, OWNER, EXCEPTIONS, ROOT } from '../lint-data-paths.mjs';
import { dataDir, runtimeCandidates, devDataDir, withDataDir, isDefaultDataDir } from '../../core/paths.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = 'data-paths-lint';
export const title = '置き場の既定は core/paths.cjs だけが決める';

export default async function (t) {
  const result = lintRepo();
  t.ok(`.pleiad・pleiad-runtime の直書きは ${OWNER} だけ`, result.problems.length === 0, result.problems.map((problem) => problem.message).join('\n'));
  t.ok('直書きの例外は無い', Object.keys(EXCEPTIONS).length === 0, Object.keys(EXCEPTIONS).join(' / '));
  const fails = selftest();
  t.ok('lint の自己診断', fails.length === 0, fails.join(' / '));

  const agentLocales = ['ja', 'en'].map(locale => JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'locales', locale, 'agent.json'), 'utf8')));
  t.ok('CLI の起動案内は新しい PLEIAD_DATA を示し、旧名を出さない', agentLocales.every(({ cli }) => cli.howToStart.includes('PLEIAD_DATA') && !cli.howToStart.includes('AGENT_HOST_DATA')));

  // 決め方そのもの。新名を先に読み、旧名は新名が無いときだけ。空は未設定
  const home = path.join(os.tmpdir(), 'pleiad-paths-home');
  t.ok('既定は <home>/.pleiad', dataDir({ env: {}, home }) === path.join(home, '.pleiad'));
  t.ok('PLEIAD_DATA が先', dataDir({ env: { AGENT_HOST_DATA: 'a', PLEIAD_DATA: 'b' }, home }) === 'b');
  t.ok('AGENT_HOST_DATA は新名が無いとき', dataDir({ env: { AGENT_HOST_DATA: 'b' }, home }) === 'b');
  t.ok('空は未設定', dataDir({ env: { AGENT_HOST_DATA: '' }, home }) === path.join(home, '.pleiad'));
  t.ok('absolute は path.resolve', dataDir({ env: { AGENT_HOST_DATA: 'rel' }, home, absolute: true }) === path.resolve('rel'));
  t.ok('absolute は env 未設定で相対の home でも path.resolve', dataDir({ env: {}, home: 'rel-home', absolute: true }) === path.resolve('rel-home', '.pleiad'));
  t.ok('開発版の既定は <home>/.pleiad-dev', devDataDir({ home }) === path.join(home, '.pleiad-dev'));
  t.ok('子へは両方の名前で渡す', (() => { const env = withDataDir({ X: '1' }, 'd'); return env.AGENT_HOST_DATA === 'd' && env.PLEIAD_DATA === 'd' && env.X === '1'; })());
  t.ok('既定の置き場か', isDefaultDataDir(path.join(home, '.pleiad'), { home }) && !isDefaultDataDir(path.join(home, 'other'), { home }));
  const local = path.join(os.tmpdir(), 'pleiad-paths-local');
  t.ok('実行場所の候補は本命と移し先の 2 つ', runtimeCandidates({ env: {}, localAppData: local }).length === 2);
  t.ok('実行場所の上書きは新名が先', runtimeCandidates({ env: { AGENT_HOST_RUNTIME_DIR: 'a', PLEIAD_RUNTIME_DIR: 'b' }, localAppData: local })[0] === path.resolve('b'));
  t.ok('実行場所の新名', runtimeCandidates({ env: { PLEIAD_RUNTIME_DIR: 'b' }, localAppData: local })[0] === path.resolve('b'));
  t.ok('LOCALAPPDATA が無ければ候補は空', runtimeCandidates({ env: {}, localAppData: undefined }).length === 0);
}
