// 自動先行版の判定とリリースノート断片: 番号の進め方・出荷物の範囲・断片の形と集約
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { parseArgs, latestReleaseVersion, nextBetaVersion, shippingChanges, UsageError } from '../../scripts/release-auto-beta.mjs';
import { aggregateNotes, isShippingPath, validateFragment } from '../../scripts/release-notes-fragments.mjs';

export const name = 'release-auto-beta';
export const title = '自動先行版: 最新の β は N+1・正式版の次は PATCH+1-beta.1・出荷物だけで起き、断片を機械的に集約する';

const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const visible = (extra = {}) => JSON.stringify({ section: '通話とチャット', items: ['通話を始められます。'], ...extra });
const internal = () => JSON.stringify({ visible: false });

export default async function (t) {
  const workflow = parse(await readFile(new URL('../../.github/workflows/auto-beta-release.yml', import.meta.url), 'utf8'));
  t.ok('main への反映と公開完了だけで起動する', JSON.stringify(workflow.on) === JSON.stringify({
    push: { branches: ['main'] }, workflow_run: { workflows: ['Evaluation release'], types: ['completed'] },
  }));
  const { release, push } = workflow.jobs;
  const steps = push.steps;
  const action = name => s => s.uses?.startsWith(`actions/${name}@`);
  const checkout = steps.find(action('checkout'));
  const setup = steps.find(action('setup-node'));
  const issue = steps.findIndex(action('create-github-app-token'));
  const restore = steps.findIndex(s => s.id === 'restore');
  const publish = steps.findIndex(s => s.env?.PLY_RELEASE_PUSH_TOKEN);
  t.ok('版番号が出た場合だけ別の仮想マシンで送る',
    push.needs === 'release' && push.if === "needs.release.outputs.version != ''" && push['runs-on'] === 'ubuntu-latest' &&
    release.outputs.version === '${{ steps.prepare.outputs.version }}' && steps[publish].env.VERSION === '${{ needs.release.outputs.version }}');
  t.ok('準備を含む送信以外のジョブには秘密鍵・発行処理・送信用トークンを置かない',
    Object.entries(workflow.jobs).every(([name, job]) => name === 'push' ||
      !/create-github-app-token|PLY_AUTO_RELEASE_APP_PRIVATE_KEY|PLY_RELEASE_PUSH_TOKEN/.test(JSON.stringify(job))));
  t.ok('送信ジョブでは依存の導入・npm の実行・キャッシュの復元をしない',
    !steps.some(s => /\b(?:npm|npx)\b|node_modules/.test(s.run ?? '') || action('cache')(s)) &&
    !setup.with.cache && setup.with['package-manager-cache'] === false);
  t.ok('両方の checkout は認証情報を残さず、送信時は準備前の main から始める',
    [release.steps.find(action('checkout')), checkout].every(s => s.with['persist-credentials'] === false && !s.with.token) &&
    checkout.with.ref === '${{ needs.release.outputs.base }}' && checkout.with['fetch-depth'] === 0);
  t.ok('作成元のジョブが渡した成果物だけを取り込み、検査を終えてから鍵を使う',
    release.steps.some(action('upload-artifact')) && steps.find(action('download-artifact')).with['artifact-ids'] === '${{ needs.release.outputs.bundle }}' &&
    restore >= 0 && restore < issue && issue < publish && steps.filter(action('create-github-app-token')).length === 1 &&
    steps[issue].if === "steps.restore.outputs.ready == 'true'" && steps[publish].if === steps[issue].if);
  t.ok('送信ステップは作成済みの版を送るコマンドだけで、npm や試験を直接呼ばない',
    steps[publish].run === 'node scripts/release-bump.mjs "$VERSION" --push-existing');
  t.ok('公開用トークンの受け渡しは送信ステップだけ',
    steps[publish].env.PLY_RELEASE_PUSH_TOKEN === '${{ steps.app-token.outputs.token }}' &&
    steps.every((s, i) => i === publish || !JSON.stringify(s).includes('steps.app-token.outputs.token')));

  // ---- 版の番号 ----
  t.ok('最新のタグは semver で選ぶ（beta.9 < beta.10。alpha-v は混ぜない）', latestReleaseVersion(['v0.1.0-beta.9', 'v0.1.0-beta.10', 'alpha-v0.1.1-alpha.3', 'v0.0.9']) === '0.1.0-beta.10');
  t.ok('正式版と β が並ぶときは semver の新しいほうを選ぶ', latestReleaseVersion(['v0.2.0-beta.3', 'v0.2.0']) === '0.2.0');
  t.ok('次の番号: β は N+1、正式版の次は PATCH+1-beta.1', nextBetaVersion('0.49.1-beta.31') === '0.49.1-beta.32' && nextBetaVersion('0.49.1') === '0.49.2-beta.1');
  t.ok('タグが無ければ null、形が違う版は次の番号を作らない', latestReleaseVersion(['alpha-v1.0.1-alpha.1']) === null && throws(() => nextBetaVersion('x')) !== null);

  // ---- 出荷物の範囲 ----
  t.ok('出荷物: core・web・desktop・mobile・relay・bin・packages・skills・配布の設定は対象', ['core/a.mjs', 'web/a.mjs', 'desktop/a.cjs', 'mobile/a.ts', 'relay/a.mjs', 'bin/pleiad.mjs', 'packages/design-tokens/tokens.json', 'skills/visualize/SKILL.md', 'electron-builder.yml', 'package.json'].every(isShippingPath));
  t.ok('出荷物ではない: docs・tests・.github・scripts・site・開発の手順だけ', ['docs/a.md', 'tests/a.mjs', '.github/workflows/test.yml', 'scripts/release-bump.mjs', 'site/a.js', 'AGENTS.md', 'releases/unreleased/x.json'].every((f) => !isShippingPath(f)));
  t.ok('shippingChanges は出荷物だけ残す', shippingChanges(['docs/a.md', 'core/a.mjs', 'tests/x.mjs', 'web/x.mjs']).join() === 'core/a.mjs,web/x.mjs');

  // ---- 断片の形 ----
  t.ok('断片: 見える変更は section と 1〜2 行の items で通る', validateFragment('a-pr.json', visible()).length === 0 && validateFragment('a-pr.json', visible({ items: ['1 行目', '2 行目'] })).length === 0);
  t.ok('断片: 見えない変更は visible:false だけで通る', validateFragment('a-pr.json', internal()).length === 0);
  const bad = [
    ['visible false に余計な項目', JSON.stringify({ visible: false, section: 'x' })],
    ['items が無い', JSON.stringify({ section: 'x' })],
    ['items が 3 行', visible({ items: ['a', 'b', 'c'] })],
    ['items が空', visible({ items: [] })],
    ['items に改行', visible({ items: ['a\nb'] })],
    ['section に改行', visible({ section: 'a\nb' })],
    ['余計な項目', visible({ title: 'x' })],
    ['JSON でない', '{'],
  ];
  t.ok('断片: 不正な形は全部止める', bad.every(([, text]) => validateFragment('a-pr.json', text).length > 0));
  t.ok('断片: ファイル名は小写字母・数字・ハイフンの .json', validateFragment('A_PR.json', visible()).length > 0 && validateFragment('ok-name-123.json', visible()).length === 0);

  // ---- 集約 ----
  const fragments = [
    { file: 'b.json', section: '通話とチャット', items: ['通話を始められます。', 'チャットに残ります。'] },
    { file: 'c.json', section: 'ワークスペース', items: ['表を直しました。'] },
    { file: 'd.json', section: '通話とチャット', items: ['通話を始められます。', '着信を直しました。'] },
    { file: 'e.json', visible: false },
  ];
  const two = aggregateNotes({ version: '1.0.1-beta.1', date: '2026-12-13', fragments });
  t.ok('集約: section ごとにまとめ、同じ項目は重複させない・visible:false は出さない', two.sections.length === 2 && two.sections[0].items.join() === '通話を始められます。,チャットに残ります。,着信を直しました。' && two.sections[1].items.join() === '表を直しました。', JSON.stringify(two.sections));
  t.ok('見出し: 1 つの節なら「<節>を変えた」、2 つなら「<節>と<節>を変えた」', aggregateNotes({ version: 'v', date: 'd', fragments: fragments.slice(0, 1) }).title === '通話とチャットを変えた' && two.title === '通話とチャットとワークスペースを変えた', two.title);
  const many = aggregateNotes({ version: 'v', date: 'd', fragments: [
    { section: 'A', items: ['a'] }, { section: 'B', items: ['b'] }, { section: 'C', items: ['c'] },
  ] });
  t.ok('見出し: 3 つ以上なら最初の 2 つに「など」を付ける', many.title === 'AとBなどを変えた', many.title);
  const duplicate = aggregateNotes({ version: 'v', date: 'd', fragments: [fragments[0], { ...fragments[0], section: '別の節' }] });
  t.ok('重複を除いた後に空の節を残さない', duplicate.sections.length === 1);
  const none = aggregateNotes({ version: 'v', date: 'd', fragments: [{ visible: false }] });
  t.ok('見える断片が無ければ、利用者に見える変更が無い 1 行の原稿にする', none.title === '内部の改善' && none.sections[0].items[0].includes('ありません'));

  // ---- CLI の引数 ----
  const sha = '0'.repeat(40);
  const ok = parseArgs(['--repo', 'o/r', '--sha', sha, '--wait-minutes', '3', '--interval-seconds', '5', '--dry-run']);
  t.ok('引数: repo・sha・待ちの時間・dry-run を読む', ok.repo === 'o/r' && ok.sha === sha && ok.waitMinutes === '3' && ok.intervalSeconds === '5' && ok.dryRun);
  t.ok('引数: repo・sha が無い/形が違う・知らないオプションは止める', [[], ['--repo', 'o/r'], ['--repo', 'bad', '--sha', sha], ['--repo', 'o/r', '--sha', 'abc'], ['--repo', 'o/r', '--sha', sha, '--wat']].every((a) => throws(() => parseArgs(a)) instanceof UsageError));
}
