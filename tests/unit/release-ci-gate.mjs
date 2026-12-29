import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { TEST_JOB_MATRIXES } from '../../scripts/verified-main.mjs';

export const name = 'release-ci-gate';
export const title = '配布する commit の全統合試験と署名・公開の条件';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export default async function (t) {
  const testYml = parse(await fs.readFile(path.join(ROOT, '.github/workflows/test.yml'), 'utf8'));
  {
    const ui = testYml.jobs.ui;
    t.ok('ui は定期実行以外で Web の検査とブラウザー操作を同じ実行機で行う',
      ui.needs === 'decision-ledger'
      && ui.steps.some(step => step.run === 'npm run test:web')
      && ui.steps.some(step => step.run?.includes('node tests/run-browser.mjs --list pr'))
      && ui.steps.some(step => step.run?.includes('node tests/browser/session-open.mjs')));
    const installer = testYml.jobs['windows-installers'];
    t.ok('Windows では更新と旧版への復元の両方が成功する必要がある',
      installer?.['runs-on'] === 'windows-latest' && ['forward', 'revert'].every(dir =>
        installer.steps.some(step => step.run === `node scripts/zero-downtime/${dir}/run.mjs --work temporary/${dir}`
          && !step.if && !step['continue-on-error'])));
    const ledger = testYml.jobs['decision-ledger'];
    t.ok('文書と履歴の検査は全イベントで他のジョブを待たずに走る', ledger?.if == null && ledger?.needs == null &&
      ledger?.steps.some(step => step.run?.includes('lint:decisions -- --range')));
    const testJobs = Object.entries(testYml.jobs).filter(([id]) => id !== 'decision-ledger' && id !== 'test-summary');
    t.ok('全ての試験ジョブは文書と履歴の検査が通ってから走る', testJobs.length > 0 &&
      testJobs.every(([, job]) => job.needs === 'decision-ledger' || job.needs?.includes('decision-ledger')),
    JSON.stringify(testJobs.map(([id, job]) => [id, job.needs])));
    const summary = testYml.jobs['test-summary'];
    const review = summary.steps.find(step => step.run === 'node scripts/devin-review.mjs');
    t.ok('Devin の検査は main 向けの PR だけで必須にする',
      review?.if === "github.event_name == 'pull_request' && github.base_ref == 'main'" && !review['continue-on-error']);
    const checkoutIndex = summary.steps.findIndex(step => step.uses?.startsWith('actions/checkout@'));
    const runIndex = summary.steps.findIndex(step => step.run === 'node scripts/ci-summary.mjs');
    t.ok('test-summary は集計スクリプトの実行前に checkout する', checkoutIndex >= 0 && checkoutIndex < runIndex);
    const call = testYml.on.workflow_call;
    const verified = summary.steps.find(step => step.id === 'verified');
    const fullJobs = ['decision-ledger', 'test', 'ui', 'browser', 'safe-storage', 'windows-installers'];
    t.ok('配布時は全試験と集計で呼び元が指定したコミットを取得する',
      call.inputs.source_sha.required && call.inputs.source_sha.type === 'string' &&
      !call.secrets && fullJobs.every(id => summary.needs.includes(id)) &&
      [...fullJobs, 'test-summary'].every(id => {
        const checkout = testYml.jobs[id].steps.find(step => step.uses?.startsWith('actions/checkout@'));
        return checkout?.with?.ref === '${{ inputs.source_sha }}' && checkout.with['persist-credentials'] === false;
      }));
    t.ok('集計成功後に実際のコミットを照合して呼び元へ返す',
      !summary.steps[runIndex]['continue-on-error'] && summary.steps.indexOf(verified) > runIndex &&
      verified.if.includes('success() && inputs.source_sha') &&
      verified.run.includes('test "$(git rev-parse HEAD)" = "$SOURCE_SHA"') &&
      verified.env.SOURCE_SHA === '${{ inputs.source_sha }}' &&
      summary.outputs.verified_sha === '${{ steps.verified.outputs.sha }}' &&
      call.outputs.verified_sha.value === '${{ jobs.test-summary.outputs.verified_sha }}');

    // 毎晩の画面計測は、直前版の決定・3 つの shard の測定・判定の 3 つのジョブが同じ cron で走る。スレッドの画面試験（ui-thread-deck）も同じ cron
    const schedules = new Map([['safe-storage-macos', '17 21 * * 0'], ['ui-perf-reference', '47 21 * * *'], ['ui-perf-measure', '47 21 * * *'], ['ui-perf', '47 21 * * *'], ['ui-thread-deck', '47 21 * * *']]);
    const triggers = testYml.on.schedule.map(entry => entry.cron).sort();
    t.ok('週次の鍵束検査と毎晩の画面計測は別々に起動する', JSON.stringify(triggers) === JSON.stringify([...new Set(schedules.values())].sort()), triggers.join(' | '));
    // 毎晩の画面計測（compare:web）は、block を 3 つの shard に分けて測り、そろってから 1 本と同じ判定をする。直前版は 1 回だけ決めて全部に渡す。
    // 直前版を探す ui-perf-reference は、判定のジョブの名前（ui-perf）が通った定期実行を探す
    {
      const reference = testYml.jobs['ui-perf-reference'];
      const measure = testYml.jobs['ui-perf-measure'];
      const judge = testYml.jobs['ui-perf'];
      const perfRun = job => job?.steps?.find(s => /node scripts\/compare-react-perf\.mjs/.test(s.run ?? ''));
      const shardRun = perfRun(measure);
      const judgeRun = perfRun(judge);
      const download = judge?.steps?.find(s => String(s.uses ?? '').startsWith('actions/download-artifact'));
      const upload = measure?.steps?.find(s => String(s.uses ?? '').startsWith('actions/upload-artifact'));
      const lookup = reference?.steps?.find(s => s.id === 'perf-reference')?.run ?? '';
      t.ok('毎晩の画面計測は 3 つの shard（1/3・2/3・3/3）で測り、名前に matrix の式を入れない',
        JSON.stringify(measure?.strategy?.matrix?.shard) === JSON.stringify(['1/3', '2/3', '3/3']) && measure.name === 'ui-perf-measure'
        && shardRun?.run === 'node scripts/compare-react-perf.mjs "$PERF_REFERENCE" --shard ${{ matrix.shard }}' && shardRun.env?.PERF_REFERENCE === '${{ needs.ui-perf-reference.outputs.sha }}'
        && upload?.if === 'always()' && upload.with?.name === 'react-ui-shard-${{ strategy.job-index }}', JSON.stringify([measure?.strategy, measure?.name, shardRun, upload]));
      t.ok('毎晩の画面計測の判定は、3 つの shard と同じ直前版で、集めた測定だけを読んで判定する',
        JSON.stringify(judge?.needs) === JSON.stringify(['decision-ledger', 'ui-perf-reference', 'ui-perf-measure']) && JSON.stringify(measure?.needs) === JSON.stringify(['decision-ledger', 'ui-perf-reference'])
        && judgeRun?.run === 'node scripts/compare-react-perf.mjs "$PERF_REFERENCE" --judge' && judgeRun.env?.PERF_REFERENCE === '${{ needs.ui-perf-reference.outputs.sha }}'
        && download?.with?.pattern === 'react-ui-shard-*' && download.with['merge-multiple'] === true && download.with.path === 'temporary/react-perf/comparison'
        && judge.steps.indexOf(download) < judge.steps.indexOf(judgeRun), JSON.stringify([judge?.needs, judgeRun, download]));
      // 長い返事の重さ（perf:stream-reply）は分ける前と同じく ui-perf の中で、判定が落ちても走る。ui-perf の成功は両方が通ったこと
      const stream = judge?.steps?.find(s => s.run === 'npm run perf:stream-reply');
      const setup = judge?.steps?.filter(s => s.run === 'npm ci' || s.uses === './.github/actions/install-chromium') ?? [];
      t.ok('長い返事の重さの検査は判定のジョブの中で、判定の後に always() で走る（画面を組むので npm ci と Chromium を入れる）',
        stream?.if === 'always()' && judge.steps.indexOf(judgeRun) < judge.steps.indexOf(stream) && setup.length === 2
        && setup.every(s => judge.steps.indexOf(s) < judge.steps.indexOf(stream)), JSON.stringify([stream, setup]));
      t.ok('直前版は、判定のジョブ（ui-perf）が通った定期実行から 1 回だけ決める', reference?.outputs?.sha === '${{ steps.perf-reference.outputs.sha }}'
        && lookup.includes('select(.name == "ui-perf" and .conclusion == "success")') && (judge?.name ?? 'ui-perf') === 'ui-perf'
        && JSON.stringify(reference.permissions) === JSON.stringify({ actions: 'read' }), lookup);
    }
    // npm test の shard は (os, node) ごとに 1..N が欠けず・重ならず揃う（全 suite がちょうど 1 つの shard に入ることは runner-contract が確かめる。ここは matrix の書き間違いを防ぐ）
    const groups = new Map();
    for (const m of testYml.jobs.test.strategy.matrix.include) groups.set(`${m.os} / node ${m.node}`, [...(groups.get(`${m.os} / node ${m.node}`) ?? []), m]);
    const broken = [...groups].filter(([, ms]) => ms.some(m => m.shards !== ms.length) || JSON.stringify(ms.map(m => m.shard).sort((a, b) => a - b)) !== JSON.stringify(ms.map((_, i) => i + 1))).map(([k]) => k);
    t.ok('test の shard は (os, node) ごとに 1..shards が揃い、重ならない', groups.size > 0 && broken.length === 0, broken.join(', ') || [...groups.keys()].join(' | '));
    const testSteps = testYml.jobs.test.steps.map(s => s.run).filter(Boolean);
    t.ok('test.yml の npm test の脚は、落ちた suite だけを 1 回流し直す（--retry-failed 1）', testSteps.some(r => /^node tests\/run\.mjs.*--retry-failed 1/.test(r)), testSteps.join(' | '));
    t.ok('test.yml の npm test の脚は、自分の shard だけを走らせる（--shard matrix.shard/matrix.shards）', testSteps.some(r => /^node tests\/run\.mjs .*--shard \$\{\{ matrix\.shard \}\}\/\$\{\{ matrix\.shards \}\}/.test(r)), testSteps.join(' | '));
    const linux = testYml.jobs.test.steps.find(step => step.if === "runner.os == 'Linux'")?.run ?? '';
    const linux24 = groups.get('ubuntu-latest / node 24') ?? [];
    const timingUpload = testYml.jobs.test.steps.find(step => step.name === 'Upload test timings')?.with?.path ?? '';
    t.ok('Linux は Node.js 24 の 2 台で全試験を 4 組に分け、偶数の 2 組だけ日本時間で流す',
      !groups.has('ubuntu-latest / node 22.16') && linux24.length === 2
      && linux24.every(m => m.shards === 2)
      && linux.includes('parallel_shards ${{ matrix.shard }} ${{ matrix.shards }} 2')
      && linux.includes('--retry-failed 1 --shard "$1/$2"')
      && linux.includes("matrix.node }}' == 24 ]] && (( $1 % 2 == 0 )); then export TZ=Asia/Tokyo")
      && !linux.includes('--covered-by')
      && [1, 2, 3, 4].every(n => timingUpload.includes(`temporary/test-timings-${n}.json`)), JSON.stringify({ linux24, timingUpload }));
    const workflowTestNames = testYml.jobs.test.strategy.matrix.include.map(m => `test (${m.os}, ${m.node}, ${m.shard}/${m.shards})`).sort();
    t.ok('verified-main が今の test matrix の job 名をそのまま確かめる',
      JSON.stringify(workflowTestNames) === JSON.stringify([...TEST_JOB_MATRIXES[0].names].sort()), workflowTestNames.join(' | '));
    const lintBase = testYml.env.PLEIAD_TEST_UI_LINT_BASE;
    t.ok('PR の lint はマージ結果の第 1 親と比べ、before は push だけで使う',
      !lintBase.includes('pull_request.base.sha') && lintBase.includes("github.event_name == 'push' && github.event.before")
      && lintBase.endsWith("|| 'HEAD^1' }}"), lintBase);
    const prSteps = testYml.jobs['test-pr'].steps.map(step => step.run).filter(Boolean);
    const web = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).scripts['test:web'];
    t.ok('画面検査の 2 本は ui が流し、PR は別手順の分だけを --covered-by pr で外す',
      web.includes('node tests/run.mjs react-ui-lint react-stage1-sync')
      && ui.steps.some(s => s.run === 'npm run test:web' && s.env?.PLEIAD_TEST_UI_LINT_BASE)
      && !linux.includes('--covered-by')
      && !testSteps.some(r => r.startsWith('node tests/run.mjs') && r.includes('--covered-by'))
      && prSteps.some(r => r.includes('--shard 1/6') && r.includes('--covered-by pr'))
      && ['wait-text-lint', 'data-writes'].every(n => prSteps.includes('node tests/run.mjs --jobs 1 ' + n)));
    const storage = testYml.jobs['safe-storage'];
    const browser = testYml.jobs.browser;
    const testRunners = testYml.jobs.test.strategy.matrix.include.length;
    const browserRunners = browser.strategy.matrix.shard.length;
    const storageRunners = storage.strategy.matrix.include.length;
    t.ok('統合試験の各組はほかの組が失敗しても最後まで走る',
      [testYml.jobs.test, browser, storage].every(job => job.strategy['fail-fast'] === false));
    const peakRunners = testRunners + Math.max(browserRunners, storageRunners) + 1;
    t.ok('統合試験の同時実行機は最大 9 台（test 5 台に、browser と ui の枠を後続へ順に渡す）',
      peakRunners === 9 && testRunners === 5 && browserRunners === 3 && storageRunners === 2 && !ui.strategy && !installer.strategy,
      JSON.stringify({ testRunners, browserRunners, storageRunners, peakRunners }));
    const withoutKeyring = storage.steps.findIndex(s => s.name === 'Smoke (no keyring)');
    const withKeyring = storage.steps.findIndex(s => s.name === 'Smoke (gnome-keyring)');
    t.ok('Linux は鍵束なしを先に確認し、同じ実行機で鍵束ありも確認する',
      withoutKeyring >= 0 && withoutKeyring < withKeyring
      && [withoutKeyring, withKeyring].every(i => storage.steps[i].if === "runner.os == 'Linux'")
      && storage.steps[withoutKeyring].env?.SMOKE_EXPECT_ENCRYPTED === '0'
      && storage.env?.SMOKE_EXPECT_ENCRYPTED === '${{ matrix.expect }}'
      && storage.strategy.matrix.include.some(m => m.os === 'ubuntu-latest' && m.expect === '1'));
  }

  {
    const rel = parse(await fs.readFile(path.join(ROOT, '.github/workflows/evaluation-release.yml'), 'utf8'));
    const integration = rel.jobs.integration;
    const windows = rel.jobs.windows;
    const publishJob = rel.jobs.publish;
    const mac = rel.jobs.mac;
    const sourceJob = rel.jobs.source;
    const planJob = rel.jobs.plan;
    // サイトの組み直し（site/README.md）は秘密を使うので、書く権限を持つ publish から分け、publish が通ったときだけ走る
    const siteRebuild = rel.jobs['site-rebuild'];
    const SITE_REBUILD_IF = `\${{ !cancelled() && needs.publish.result == 'success' && needs.publish.outputs.published != 'false' }}`;
    // Plus への通知（docs/desktop-releases.md）もサイトの組み直しと同じ形: publish の後、秘密 1 つ、権限なし。
    // ただし正式版だけ（β・α のタグには - が入る）。Plus が配るのは正式版だけ（docs/desktop-releases.md）
    const plusRelease = rel.jobs['plus-app-release'];
    const PLUS_RELEASE_IF = `\${{ !cancelled() && needs.publish.result == 'success' && needs.publish.outputs.published != 'false' && !contains(needs.source.outputs.tag, '-') }}`;
    t.ok('タグ・正式版・α の公開の全統合試験は読み取り専用で秘密を渡さず、確定した commit で一度だけ呼ぶ。新しい先行版（auto）は merge queue の結果を使うので流さない',
      integration.needs === 'source' && integration.uses === './.github/workflows/test.yml'
      && JSON.stringify(integration.with) === JSON.stringify({ source_sha: '${{ needs.source.outputs.sha }}' })
      && !('secrets' in integration) && integration.if === "needs.source.outputs.mode != 'auto'"
      && Object.values(rel.jobs).filter(job => job.uses === integration.uses).length === 1);
    t.ok('配布ジョブに過去の試験結果を使う経路や部分試験の代替経路がない',
      Object.keys(rel.jobs).sort().join() === 'arm64,integration,mac,plan,plus-app-release,preview-smoke,publish,rearm,retry,site-rebuild,source,windows');
    t.ok('新しい先行版は main から、許可リストの人か Evaluation release gate の自動の起動（github-actions[bot]・タグなし・sha 付きの dispatch）だけ。タグのときは持ち主も許可',
      planJob.if === "(github.event_name == 'push' || github.ref == 'refs/heads/main') && (contains(fromJSON(vars.PLEIAD_RELEASE_ACTORS || '[]'), github.actor) || (github.actor == github.repository_owner && (github.event_name == 'push' || inputs.tag != '')) || (github.event_name == 'workflow_dispatch' && github.actor == 'github-actions[bot]' && inputs.tag == '' && inputs.sha != ''))");
    t.ok('出荷変更がなければ全統合試験と全ビルドを飛ばす',
      sourceJob.needs === 'plan' && sourceJob.if === "needs.plan.outputs.release == 'true'" && !windows.if
      && [windows, mac].every(job => job.needs === 'source')
      && mac.if === "vars.PLEIAD_MAC_RELEASE == 'on'");
    t.ok('公開には全統合試験の成功と対象 commit の一致（タグ等は integration、先行版は source が確かめた merge queue の結果）、各ビルドの成功が必要',
      publishJob.needs.join() === 'source,integration,windows,mac,arm64'
      && publishJob.if === "${{ !cancelled() && needs.source.result == 'success' && ((needs.integration.result == 'success' && needs.integration.outputs.verified_sha == needs.source.outputs.sha) || (needs.source.outputs.mode == 'auto' && needs.integration.result == 'skipped' && needs.source.outputs.verified_sha == needs.source.outputs.sha)) && needs.windows.result == 'success' && (needs.mac.result == 'skipped' || (needs.mac.result == 'success' && (contains(needs.source.outputs.tag, '-') || (needs.arm64.result == 'success' && needs.arm64.outputs.verified_sha == needs.source.outputs.sha)))) }}");
    t.ok('公開後だけ通知する', siteRebuild.if === SITE_REBUILD_IF && plusRelease.if === PLUS_RELEASE_IF);
    t.ok('Plus への通知は publish（と source のタグ）だけを待ち、権限を何も持たず、checkout せず、使う秘密は PLUS_ACTIONS_TOKEN だけ（publish と同じ release の環境）', JSON.stringify(plusRelease?.needs) === JSON.stringify(['publish', 'source']) && JSON.stringify(plusRelease.permissions) === '{}' && !plusRelease.steps.some(s => String(s.uses ?? '').startsWith('actions/checkout'))
      && JSON.stringify(JSON.stringify(plusRelease).match(/secrets\.\w+/g)) === JSON.stringify(['secrets.PLUS_ACTIONS_TOKEN']) && plusRelease.environment === publishJob.environment, JSON.stringify(plusRelease));
    t.ok('Plus への通知は起こせなくても公開を失敗にしない（警告だけ）', /::warning::PLUS_ACTIONS_TOKEN/.test(plusRelease?.steps?.[0]?.run ?? '') && !/exit 1/.test(plusRelease?.steps?.[0]?.run ?? ''));
    t.ok('mac は CPU ごとに 1 台で、片方が落ちたらもう片方も止める',
      JSON.stringify(mac.strategy?.matrix?.arch) === JSON.stringify(['x64', 'arm64']) && mac.strategy['fail-fast'] === true && mac.env.PLY_MAC_ARCH === '${{ matrix.arch }}');
    t.ok('書く権限は publish だけ。統合試験は読み取りだけ', JSON.stringify(publishJob.permissions) === JSON.stringify({ contents: 'write' }) &&
      Object.values(integration.permissions).every(level => level === 'read') &&
      JSON.stringify(sourceJob.permissions) === JSON.stringify({ contents: 'read', actions: 'read' }) &&
      [windows, mac].every(job => JSON.stringify(job.permissions) === JSON.stringify({ contents: 'read' })));
    t.ok('秘密を使うのはビルド（windows・mac）だけ。タグの解決・全統合試験は秘密を使わない（release の環境も持たない）', [sourceJob, integration].every(job => !JSON.stringify(job).includes('secrets.') && job.environment == null) && windows.environment === 'release' && mac.environment === 'release');
    t.ok('publish が使う秘密は、タグを作る App の鍵（PLEIAD_AUTO_RELEASE_APP_PRIVATE_KEY）だけ', [...JSON.stringify(publishJob).matchAll(/secrets\.[A-Z0-9_]+/g)].map(m => m[0]).every(n => n === 'secrets.PLEIAD_AUTO_RELEASE_APP_PRIVATE_KEY'));
    t.ok('publish は release の環境だけから新名の鍵（PLEIAD_AUTO_RELEASE_APP_PRIVATE_KEY）を読み、旧名（PLY_）の秘密は読まない', publishJob.environment === 'release' && !/secrets\.PLY_/.test(JSON.stringify(rel)) && JSON.stringify(publishJob).includes('secrets.PLEIAD_AUTO_RELEASE_APP_PRIVATE_KEY'));
    t.ok('サイトの組み直しは publish だけを待ち、権限を何も持たず、checkout しない', siteRebuild?.needs === 'publish' && JSON.stringify(siteRebuild.permissions) === '{}' && !siteRebuild.steps.some(s => String(s.uses ?? '').startsWith('actions/checkout')), JSON.stringify(siteRebuild));
    t.ok('サイトの組み直しが使う秘密は CF_SITE_DEPLOY_HOOK だけ（publish と同じ release の環境）', JSON.stringify(JSON.stringify(siteRebuild).match(/secrets\.\w+/g)) === JSON.stringify(['secrets.CF_SITE_DEPLOY_HOOK']) && siteRebuild.environment === publishJob.environment, JSON.stringify(siteRebuild?.environment));
    const pubSteps = publishJob.steps;
    const merge = pubSteps.findIndex(s => /release-mac-merge\.mjs/.test(s.run ?? ''));
    const pub = pubSteps.findIndex(s => /publish-evaluation\.ps1 -Tag/.test(s.run ?? ''));
    t.ok('publish は macOS の CPU ごとの配布物をまとめてから、windows の配布物と一緒に公開する', merge >= 0 && merge < pub && /mac-x64/.test(pubSteps[merge].run) && /mac-arm64/.test(pubSteps[merge].run)
      && /windows-release/.test(pubSteps[pub].env.PLY_WINDOWS_ASSETS) && !/-BuildOnly/.test(pubSteps[pub].run));
    t.ok('publish の Windows の署名の別は、windows のジョブと同じ変数から決める', pubSteps[pub].env.PLEIAD_WINDOWS_SIGNING === "${{ vars.PLEIAD_WINDOWS_SIGNING == 'none' && 'none' || '' }}");
    // 配布用の変数は新名（PLEIAD_*）だけを読む。旧タグの scripts/ は旧名（PLY_*）の環境変数を読むので、同じ値を旧名でも渡す
    t.ok('publish は旧タグの scripts/ のために、署名の別を旧名でも同じ値で渡す', pubSteps[pub].env.PLY_WINDOWS_SIGNING === pubSteps[pub].env.PLEIAD_WINDOWS_SIGNING && pubSteps[pub].env.PLEIAD_WINDOWS_SIGNING.includes('vars.PLEIAD_WINDOWS_SIGNING'));
    {
      const signed = windows.steps.find(s => s.name === 'Sign, verify and build');
      const unsigned = windows.steps.find(s => s.name === 'Verify and build unsigned');
      t.ok('windows の署名ありのビルドは、発行元と指紋を新名の変数から読み、旧タグの scripts/ のために旧名の環境変数にも同じ値を渡す',
        signed?.env?.PLEIAD_WIN_PUBLISHER === '${{ vars.PLEIAD_WIN_PUBLISHER }}' && signed.env.PLY_WIN_PUBLISHER === signed.env.PLEIAD_WIN_PUBLISHER
        && signed.env.PLEIAD_WIN_CERTIFICATE_SHA1 === '${{ vars.PLEIAD_WIN_CERTIFICATE_SHA1 }}' && signed.env.PLY_WIN_CERTIFICATE_SHA1 === signed.env.PLEIAD_WIN_CERTIFICATE_SHA1
        && signed.if === "vars.PLEIAD_WINDOWS_SIGNING != 'none'");
      t.ok('windows の無署名のビルドは、新名と旧名の両方に none を渡す', unsigned?.if === "vars.PLEIAD_WINDOWS_SIGNING == 'none'" && unsigned.env.PLEIAD_WINDOWS_SIGNING === 'none' && unsigned.env.PLY_WINDOWS_SIGNING === 'none');
      const desktop = parse(await fs.readFile(path.join(ROOT, '.github/workflows/desktop-release.yml'), 'utf8')).jobs.package.env;
      t.ok('desktop-release は、署名の方式・発行元・指紋を新名の変数だけから読み、旧タグの再ビルドのために旧名の環境変数にも同じ値を渡す',
        desktop.PLEIAD_WINDOWS_SIGNING === "${{ vars.PLEIAD_WINDOWS_SIGNING || 'pfx' }}" && desktop.PLY_WINDOWS_SIGNING === desktop.PLEIAD_WINDOWS_SIGNING
        && desktop.PLEIAD_WIN_PUBLISHER === '${{ vars.PLEIAD_WIN_PUBLISHER }}' && desktop.PLY_WIN_PUBLISHER === desktop.PLEIAD_WIN_PUBLISHER
        && desktop.PLEIAD_WIN_CERTIFICATE_SHA1 === '${{ vars.PLEIAD_WIN_CERTIFICATE_SHA1 }}' && desktop.PLY_WIN_CERTIFICATE_SHA1 === desktop.PLEIAD_WIN_CERTIFICATE_SHA1);
      const dir = path.join(ROOT, '.github/workflows');
      const oldVars = [];
      for (const file of (await fs.readdir(dir)).filter(f => /\.ya?ml$/.test(f))) {
        const text = await fs.readFile(path.join(dir, file), 'utf8');
        for (const m of text.matchAll(/vars\.PLY_\w+/g)) oldVars.push(`${file}: ${m[0]}`);
      }
      t.ok('ワークフローは旧名（vars.PLY_*）の変数を読まない（読むのは新名 vars.PLEIAD_* だけ。旧名は環境変数として旧タグに渡すだけ）', oldVars.length === 0, oldVars.join(', '));
    }
    const steps = windows.steps;
    const smoke = steps.findIndex(s => /Release environment smoke/.test(s.name ?? ''));
    const builds = steps.map((s, i) => /publish-evaluation\.ps1 -Tag \$env:RELEASE_TAG -BuildOnly/.test(s.run ?? '') ? i : -1).filter(i => i >= 0);
    t.ok('windows のジョブは署名あり・無署名のどちらでも、公開せずにビルドだけをする', builds.length === 2 && !steps.some(s => /publish-evaluation\.ps1/.test(s.run ?? '') && !/-BuildOnly/.test(s.run)));
    t.ok('windows のジョブは全部のテストを回さず、release の環境の短い検査だけを毎回ビルドの前に回す', !steps.some(s => /tests\/run\.mjs --jobs 2 --retry-failed 1/.test(s.run ?? '')) && smoke >= 0 && steps[smoke].if == null && /require\('koffi'\)/.test(steps[smoke].run) && builds.every(i => smoke < i));
    const arm = parse(await fs.readFile(path.join(ROOT, '.github/workflows/arm64-smoke.yml'), 'utf8'));
    const native = arm.jobs.smoke;
    t.ok('正式版だけ実機を待ち、先行版は同じ検査を独立して起動する',
      rel.jobs.arm64.uses === './.github/workflows/arm64-smoke.yml'
      && rel.jobs.arm64.if === "needs.mac.result == 'success' && !contains(needs.source.outputs.tag, '-')"
      && rel.jobs['preview-smoke'].if === "needs.mac.result == 'success' && contains(needs.source.outputs.tag, '-')"
      && rel.jobs['preview-smoke'].steps[0].run.includes('gh workflow run arm64-smoke.yml')
      && arm.jobs.report.if === 'always()' && arm.jobs.report['runs-on'] === 'ubuntu-latest');
    t.ok('macos-26 は署名せず同じ commit の配布物で環境・キーチェーン・画面を検査する',
      native['runs-on'] === 'macos-26' && !native.environment && !JSON.stringify(native).includes('secrets.')
      && native.steps.some(s => s.with?.name === 'mac-arm64' && s.with['run-id'] === '${{ inputs.release_id }}')
      && native.steps.some(s => s.run?.includes('cat source-commit.txt') && s.run.includes('ditto -x -k'))
      && native.steps.some(s => s.run?.includes('node tests/run.mjs --jobs 2'))
      && native.steps.some(s => s.run === 'npm run test:safe-storage' && s.env.SMOKE_EXPECT_ENCRYPTED === '1')
      && native.steps.at(-2).run === 'node scripts/release-ui-smoke.mjs' && native.steps.at(-1).id === 'verified');
    t.ok('両 CPU とも Intel と Xcode 16.4 で組む',
      mac['runs-on'] === 'macos-15-intel' && mac.steps.some(s => s.run?.includes('Xcode_16.4.app'))
      && !mac.steps.some(s => String(s.uses ?? '').startsWith('actions/setup-node') && s.with?.architecture != null));
    t.ok('Swift の生成物を別の実行から持ち込まず beforePack のビルドと検証を維持する',
      !mac.steps.some(s => s.name === 'Cache Swift helper') && !/PLY_COMPUTER_HELPER_PREBUILT/.test(JSON.stringify(mac)));
    const packagedSmoke = mac.steps.find(s => s.name === 'Packaged UI startup smoke');
    t.ok('Packaged UI startup smoke は 5 分で、タグ側の scripts/release-ui-smoke.mjs をそのまま使う',
      packagedSmoke?.['timeout-minutes'] === 5 && packagedSmoke.if === "matrix.arch == 'x64'" && packagedSmoke.run === 'node scripts/release-ui-smoke.mjs', JSON.stringify(packagedSmoke));
    t.ok('publish の準備は、履歴だけ全部（blob は checkout する commit の分だけ）取り、npm ci をせず yaml だけを入れる（setup-node の npm キャッシュも使わない）',
      publishJob.steps.some(s => String(s.uses ?? '').startsWith('actions/checkout') && s.with?.['fetch-depth'] === 0 && s.with?.filter === 'blob:none')
      && !publishJob.steps.some(s => /npm ci/.test(s.run ?? '') || s.with?.cache === 'npm')
      && publishJob.steps.some(s => /npm install --prefix \$deps[^\n]*--ignore-scripts[^\n]*"yaml@\$version"/.test(s.run ?? '')));
    const web = mac.steps.findIndex(s => s.run === 'npm run build:web');
    const envTest = mac.steps.findIndex(s => s.run?.includes('node tests/run.mjs'));
    const storage = mac.steps.findIndex(s => s.run === 'npm run test:safe-storage');
    const key = mac.steps.findIndex(s => s.name === 'Prepare notarization key');
    const probe = mac.steps[envTest];
    const swap = mac.steps.findIndex(s => s.run === 'bash release-prep/scripts/prepare-mac-arm64.sh');
    t.ok('arm64 用の差し替えは Intel の試験後・公証鍵の前に行い、同梱ファイルを検査する',
      storage < swap && swap < key && mac.steps[swap].if === "matrix.arch == 'arm64'"
      && mac.steps.some(s => s.run?.includes('release-prep/scripts/verify-mac-arm64.py')));
    t.ok('mac は画面を作り、環境と Keychain の検査に通ってから公証鍵を用意する',
      web >= 0 && web < envTest && envTest < storage && storage < key
      && key < mac.steps.findIndex(s => s.name === 'Build, sign and notarize')
      && !/secrets\./.test(JSON.stringify([mac.env, mac.steps.slice(0, key)]))
      && mac.steps[storage].env?.SMOKE_EXPECT_ENCRYPTED === '1'
      && [web, envTest, storage].every(i => mac.steps[i].if == null && !mac.steps[i]['continue-on-error']));
    t.ok('mac は環境試験と Swift の両方の結果を待ち、どちらの失敗も伝える',
      probe?.['timeout-minutes'] === 15 && probe.run.includes("require('node-pty')")
      && probe.run.includes('set -e') && probe.run.includes('node scripts/build-computer-mac.cjs &')
      && probe.run.includes('helper_pid=$!') && probe.run.includes('node tests/run.mjs --jobs 2 ')
      && probe.run.includes('|| smoke_status=$?') && probe.run.includes('wait "$helper_pid"')
      && probe.run.indexOf('wait "$helper_pid"') < probe.run.indexOf('exit "$smoke_status"'));
    const signing = mac.steps.find(s => s.name === 'Build, sign and notarize');
    const notarizationKey = mac.steps.find(s => s.name === 'Prepare notarization key');
    const verifyMac = mac.steps.find(s => s.name === 'Verify macOS signature and notarization');
    t.ok(' macOS のネイティブ依存、署名、公証の検証を省かない',
      verifyMac != null && verifyMac.if == null && !verifyMac['continue-on-error']
      && /codesign --verify/.test(verifyMac.run) && /stapler validate/.test(verifyMac.run));
    t.ok('macOS の公開ビルドに署名証明書と App Store Connect の公証資格情報を渡す',
      signing?.env?.CSC_LINK === '${{ secrets.MAC_CSC_LINK }}'
      && signing.env.CSC_KEY_PASSWORD === '${{ secrets.MAC_CSC_KEY_PASSWORD }}'
      && signing.env.APPLE_API_KEY_ID === '${{ secrets.APPLE_API_KEY_ID }}'
      && signing.env.APPLE_API_ISSUER === '${{ secrets.APPLE_API_ISSUER }}'
      && notarizationKey?.env?.APPLE_API_KEY_P8 === '${{ secrets.APPLE_API_KEY }}'
      && /APPLE_API_KEY=\$key.*GITHUB_ENV/.test(notarizationKey.run)
      && mac.steps.indexOf(notarizationKey) < mac.steps.indexOf(signing));
    // タグを commit に解くのは source のジョブの 1 回だけ（途中でタグが動いても、別の commit を組んだり公開したりしない）。
    // ほかのジョブはその commit（needs.source.outputs.sha）で checkout し、checkout とタグの両方がまだその commit かを確かめる。push でも手動実行でも同じ
    const validateRun = job => job.steps.find(s => s.name === 'Validate release source')?.run ?? '';
    const resolveRun = sourceJob?.steps?.find(s => s.id === 'resolve')?.run ?? '';
    t.ok('source のジョブはタグを 1 回だけ commit に解いて outputs.sha に出し、タグの push のときは github.sha とも照らす', sourceJob?.outputs?.sha === '${{ steps.resolve.outputs.sha }}' && /rev-parse --verify --quiet "refs\/tags\/\$RELEASE_TAG\^\{commit\}"/.test(resolveRun) && /GITHUB_EVENT_NAME.*push.*GITHUB_SHA\^\{commit\}/.test(resolveRun) && /sha=\$sha.*GITHUB_OUTPUT/.test(resolveRun) && /Expected release tag/.test(resolveRun), resolveRun);
    const pinnedJobs = [windows, mac, publishJob];
    t.ok('ほかのジョブはどれも source の commit を SOURCE_SHA で受け取る', pinnedJobs.every(job => job.env?.SOURCE_SHA === '${{ needs.source.outputs.sha }}'), JSON.stringify(pinnedJobs.map(job => job.env?.SOURCE_SHA)));
    t.ok('github.sha でタグを照らすのは source だけ（ほかのジョブは SOURCE_SHA に揃える。plan は 選択した commit を版の計算に渡すだけ）', Object.entries(rel.jobs).every(([id, job]) => id === 'source' || id === 'plan' || !/GITHUB_SHA|github\.sha/.test(JSON.stringify(job))));
    t.ok('ビルド・検査・公開の「Validate release source」は、checkout とタグの両方が source の commit と同じかを確かめる', pinnedJobs.every(job => {
      const text = validateRun(job);
      const powershell = text.includes('(git rev-parse HEAD) -cne $env:SOURCE_SHA') && text.includes('(git rev-parse "refs/tags/$($env:RELEASE_TAG)^{commit}") -cne $env:SOURCE_SHA');
      const bash = text.includes('[ "$(git rev-parse HEAD)" = "$SOURCE_SHA" ]') && text.includes('[ "$(git rev-parse "refs/tags/$RELEASE_TAG^{commit}")" = "$SOURCE_SHA" ]');
      return powershell || bash;
    }));
    t.ok('ビルド・macOS の検査は照合（CI_SHA）を待たない', [windows, mac].every(job => !/CI_SHA/.test(JSON.stringify(job))));
    t.ok('公開時にも検証済みの commit を照合する（integration、または source が merge queue の結果で確かめた commit）', publishJob.env.CI_SHA === '${{ needs.integration.outputs.verified_sha || needs.source.outputs.verified_sha }}');
    t.ok('公開のジョブは、照合した commit が source の commit と同じかも確かめる', /\$env:CI_SHA -cne \$env:SOURCE_SHA/.test(validateRun(publishJob)));
    // 配布物に付けた「組んだ commit」の印（source-commit.txt）を、publish が source の commit と照らしてから公開する
    const recordStep = job => job.steps.findIndex(s => s.name === 'Record build commit');
    const uploadStep = job => job.steps.findIndex(s => String(s.uses ?? '').startsWith('actions/upload-artifact'));
    t.ok('windows と mac は、配布物を上げる直前に組んだ commit の印（source-commit.txt）を書く', [windows, mac].every(job => recordStep(job) >= 0 && recordStep(job) < uploadStep(job) && /git rev-parse HEAD/.test(job.steps[recordStep(job)].run) && /source-commit\.txt/.test(job.steps[recordStep(job)].run))
      && /release-assets\/source-commit\.txt/.test(windows.steps[recordStep(windows)].run) && /dist-desktop\/source-commit\.txt/.test(mac.steps[uploadStep(mac)].with.path));
    const verifyBuilt = pubSteps.findIndex(s => s.name === 'Verify build commits');
    const downloads = pubSteps.map((s, i) => String(s.uses ?? '').startsWith('actions/download-artifact') ? i : -1).filter(i => i >= 0);
    t.ok('publish は配布物を落とした後・まとめる前に、windows と（mac を作ったときは）mac の両 CPU の印が source の commit と同じかを確かめ、違えば止める', verifyBuilt >= 0 && downloads.length === 2 && downloads.every(i => i < verifyBuilt) && verifyBuilt < merge && verifyBuilt < pub && pubSteps[verifyBuilt].if == null
      && /windows-release\/source-commit\.txt/.test(pubSteps[verifyBuilt].run) && /mac-x64/.test(pubSteps[verifyBuilt].run) && /mac-arm64/.test(pubSteps[verifyBuilt].run) && /-cne \$env:SOURCE_SHA/.test(pubSteps[verifyBuilt].run) && /throw/.test(pubSteps[verifyBuilt].run)
      && pubSteps[verifyBuilt].env?.MAC_RESULT === '${{ needs.mac.result }}');
    // α は source のジョブで、GitHub の守りとデータの形式の番号を確かめる（scripts/release-alpha-guard.mjs。読むだけの権限・秘密なし）
    const alphaGuard = sourceJob?.steps?.find(s => /release-alpha-guard\.mjs/.test(s.run ?? ''));
    t.ok('source のジョブは α のタグのときだけ release-alpha-guard.mjs を、source の commit と origin/main で回す', alphaGuard?.if === "startsWith(env.RELEASE_TAG, 'alpha-')" && /--tag "\$RELEASE_TAG" --sha "\$SOURCE_SHA" --repo "\$GITHUB_REPOSITORY" --base origin\/main/.test(alphaGuard.run) && alphaGuard.env?.GITHUB_TOKEN === '${{ github.token }}' && alphaGuard.env?.SOURCE_SHA === '${{ steps.resolve.outputs.sha }}', JSON.stringify(alphaGuard));
    // α（docs/desktop-releases.md）: v のタグは今までどおり main にある commit だけ。alpha-v のタグは main からの手動実行だけで、
    // origin の integ/* にある commit、かつ α を知るソース（desktop/release-channel.cjs がタグと package.json の版を照らす）だけ
    const cut = parse(await fs.readFile(path.join(ROOT, '.github/workflows/release-cut.yml'), 'utf8')).jobs.cut;
    t.ok('切り出しと既存タグを含む β 公開は排他し、各段階でブランチを照合する',
      cut.concurrency.group === 'desktop-publish-beta' && cut.concurrency['cancel-in-progress'] === false
      && publishJob.concurrency.group.includes("contains(needs.source.outputs.tag, '-beta.')")
      && resolveRun.includes('release-branch.mjs check') && pinnedJobs.every(job => validateRun(job).includes('release-branch.mjs check')));
    t.ok('どの「Validate release source」も、alpha-v のタグは手動実行（workflow_dispatch）・origin の integ/* にある commit・release-channel.cjs の照合を求め、ほかの形は止める', pinnedJobs.every(job => {
      const text = validateRun(job);
      return /\^alpha-v(\\d|\[0-9\])\+.*-alpha\\\.(\\d|\[0-9\])\+\$/.test(text) && /workflow_dispatch/.test(text) && /branch -r --contains HEAD/.test(text) && /origin\/integ\//.test(text) && /node desktop\/release-channel\.cjs/.test(text) && /Expected release tag/.test(text);
    }), JSON.stringify(pinnedJobs.map(validateRun)));
    t.ok('全部の履歴を取り（integ/* のブランチも見えるように fetch-depth: 0）、source が解いた commit を checkout する', pinnedJobs.every(job => job.steps.some(s => String(s.uses ?? '').startsWith('actions/checkout') && s.with?.['fetch-depth'] === 0 && s.with?.ref === '${{ needs.source.outputs.sha }}')));
    t.ok('source のジョブはワークフローの commit を全部の履歴とタグごと取る（タグと origin/main を読む）', sourceJob?.steps?.some(s => String(s.uses ?? '').startsWith('actions/checkout') && s.with?.['fetch-depth'] === 0 && s.with?.ref == null));
    t.ok('タグの push の起動は正式版の v のタグだけ（先行版のタグは App のトークンで作るので、除かないと 2 本目が走る。alpha-v でも起きない）', JSON.stringify(rel.on.push.tags) === JSON.stringify(['v[0-9]*', '!v[0-9]*-beta.*']), JSON.stringify(rel.on.push));
    const plan = planJob.steps.find(step => step.id === 'plan');
    t.ok('main の push では起動せず、タグなしの手動実行だけ「全統合試験が緑の main の版」から版を決める（sha の指定が無ければ緑の最新）',
      !rel.on.push.branches && rel.on.workflow_dispatch.inputs.tag.required === false && rel.on.workflow_dispatch.inputs.sha.required === false
      && plan.env.INPUT_TAG === "${{ github.event_name == 'push' && github.ref_name || inputs.tag }}"
      && plan.env.INPUT_SHA === '${{ inputs.sha }}'
      && plan.run.includes('if [ "$GITHUB_EVENT_NAME" = workflow_dispatch ] && [ -z "$INPUT_TAG" ]; then')
      && plan.run.includes('node scripts/verified-main.mjs latest-verified --repo "$GITHUB_REPOSITORY"')
      && plan.run.includes('echo "sha=$sha" >> "$GITHUB_OUTPUT"')
      && planJob.outputs.sha === '${{ steps.plan.outputs.sha }}');
    t.ok('先行版（auto）は plan が選んだ commit を source が解き、main にあることと全統合試験が緑であること（merge queue の merge_group の run）を確かめてからビルドへ進む',
      sourceJob.env.PLAN_SHA === '${{ needs.plan.outputs.sha }}'
      && resolveRun.includes('git rev-parse --verify --quiet "$PLAN_SHA^{commit}"')
      && resolveRun.includes('git merge-base --is-ancestor "$sha" origin/main')
      && resolveRun.includes('node scripts/verified-main.mjs verify --repo "$GITHUB_REPOSITORY" --sha "$sha"')
      && resolveRun.indexOf('verified-main.mjs verify') < resolveRun.indexOf('verified_sha=$sha')
      && sourceJob.outputs.verified_sha === '${{ steps.resolve.outputs.verified_sha }}', resolveRun);
    t.ok('実行中の配布は取り消さない', rel.concurrency['cancel-in-progress'] === false);
    t.ok('plan は読み取り権限だけ（contents と actions）で、履歴とタグを全部取り、タグなしの手動実行で選んだ commit から版を決める', JSON.stringify(planJob.permissions) === JSON.stringify({ contents: 'read', actions: 'read' }) && planJob.steps.some(st => String(st.uses ?? '').startsWith('actions/checkout') && st.with?.['fetch-depth'] === 0 && st.with?.['persist-credentials'] === false) && planJob.steps.some(st => /release-version\.mjs plan --sha "\$sha".*--repo "\$GITHUB_REPOSITORY"/.test(st.run ?? '')), JSON.stringify(planJob.permissions));
    t.ok('plan から進行中の実行を取り消さない', !planJob.steps.some(st => /cancel-older|gh run cancel/.test(st.run ?? '')));
    const stampSteps = Object.entries(rel.jobs).filter(([, job]) => (job.steps ?? []).some(st => /release-version\.mjs stamp/.test(st.run ?? ''))).map(([id]) => id).sort();
    t.ok('版を書くのは各ビルド・検査・公開でタグと版を検証する前', stampSteps.join() === 'mac,publish,windows'
      && stampSteps.every(id => { const names = rel.jobs[id].steps.map(st => st.name); return names.indexOf('Stamp beta version') >= 0 && names.indexOf('Stamp beta version') < names.indexOf('Validate release source') && rel.jobs[id].steps[names.indexOf('Stamp beta version')].if === "env.RELEASE_MODE == 'auto'"; }), JSON.stringify(stampSteps));
    t.ok('どのジョブの RELEASE_TAG も plan が決めた値（source の outputs）で、inputs.tag・github.ref_name・inputs.sha を直接読むのは plan だけ', Object.entries(rel.jobs).every(([id, job]) => id === 'plan' || !/inputs\.sha/.test(JSON.stringify(job))) &&Object.entries(rel.jobs).every(([id, job]) => id === 'plan' || !/inputs\.tag|github\.ref_name/.test(JSON.stringify(job))) && Object.entries(rel.jobs).filter(([id]) => !['plan', 'source', 'integration', 'plus-app-release', 'site-rebuild', 'retry', 'rearm'].includes(id)).every(([id, job]) =>
        (id === 'arm64' ? job.with.tag : id === 'preview-smoke' ? job.steps[0].env.RELEASE_TAG : job.env?.RELEASE_TAG) === '${{ needs.source.outputs.tag }}'));
    const guardIdx = publishJob.steps.findIndex(st => st.id === 'guard');
    const publishIdx = publishJob.steps.findIndex(st => st.name === 'Verify and publish');
    t.ok('publish は、先行版（auto）だけ公開の直前に publish-guard を回し、公開済みの先行版が同じか新しければ公開しない（後続の通知も出さない）', guardIdx >= 0 && guardIdx < publishIdx && publishJob.steps[guardIdx].if === "env.RELEASE_MODE == 'auto'" && /release-version\.mjs publish-guard --tag "\$RELEASE_TAG" --sha "\$SOURCE_SHA" --repo "\$GITHUB_REPOSITORY"/.test(publishJob.steps[guardIdx].run) && publishJob.steps[publishIdx].if === "steps.guard.outputs.skip != 'true'" && /published/.test(JSON.stringify(publishJob.outputs)), JSON.stringify([publishJob.steps[guardIdx], publishJob.outputs]));
    t.ok('先行版の公開は 1 本ずつ（待ちは最新の 1 本）。取り消しで公開の途中を切らない', /desktop-publish-beta/.test(String(publishJob.concurrency?.group)) && publishJob.concurrency['cancel-in-progress'] === false, JSON.stringify(publishJob.concurrency));
    // タグの作成は守り（ruleset release tags）が App と管理者にしか許さない。App のトークンは publish のタグ作成だけに渡す
    const appStep = publishJob.steps.find(st => st.id === 'app-token');
    const appUsers = Object.entries(rel.jobs).flatMap(([id, job]) => (job.steps ?? []).filter(st => /PLY_AUTO_RELEASE_APP|app-token|RELEASE_TAG_TOKEN/.test(JSON.stringify(st))).map(st => `${id}/${st.name ?? st.id}`)).sort();
    t.ok('先行版のタグは publish の App のトークンだけで作る（auto のときだけ・contents と workflows: write・SHA 固定）。トークンを受けるのは publish-guard の 1 step だけで、Release の作成・draft の掃除は GITHUB_TOKEN',
      appStep?.if === "env.RELEASE_MODE == 'auto'" && /^actions\/create-github-app-token@[0-9a-f]{40}( |$)/.test(String(appStep.uses))
      && appStep.with?.['client-id'] === '${{ vars.PLEIAD_AUTO_RELEASE_APP_CLIENT_ID }}' && appStep.with?.['private-key'] === '${{ secrets.PLEIAD_AUTO_RELEASE_APP_PRIVATE_KEY }}' && appStep.with?.['permission-contents'] === 'write' && appStep.with?.['permission-workflows'] === 'write'
      && Object.keys(appStep.with).sort().join() === 'client-id,permission-contents,permission-workflows,private-key'
      && publishJob.environment === 'release' && publishJob.steps.findIndex(st => st.id === 'app-token') < guardIdx
      && publishJob.steps[guardIdx].env?.RELEASE_TAG_TOKEN === '${{ steps.app-token.outputs.token }}' && publishJob.steps[guardIdx].env?.GITHUB_TOKEN === '${{ github.token }}'
      && JSON.stringify(appUsers) === JSON.stringify([`publish/${appStep.name}`, `publish/${publishJob.steps[guardIdx].name}`].sort()),
      JSON.stringify([appStep, appUsers, publishJob.environment]));
    // 見える変更が無い先行版の原稿は前の版と同じ「内部の改善」になる。auto は --require-new-notes で止めない（手動の正式版・α は止める）
    const notesRuns = Object.entries(rel.jobs).flatMap(([id, job]) => (job.steps ?? []).filter(st => /release-info\.mjs/.test(st.run ?? '')).map(st => [id, st.run]));
    t.ok('原稿の検査（--require-new-notes）は、auto のときは掛けない（見えない断片だけの先行版を止めない）。手動のときは掛ける',
      notesRuns.length >= 2 && notesRuns.every(([, run]) => /RELEASE_MODE -eq 'auto'/.test(run) && /else\s*\{\s*node scripts\/release-info\.mjs --require-new-notes/.test(run) && /if \(\$env:RELEASE_MODE -eq 'auto'\) \{ node scripts\/release-info\.mjs \}/.test(run)), JSON.stringify(notesRuns));
    const macArtifacts = mac.steps.find(s => String(s.uses ?? '').startsWith('actions/upload-artifact'))?.with?.path ?? '';
    t.ok('mac の配布物は、版の種類のフィード（latest-mac.yml か alpha-mac.yml）を *-mac.yml で拾う', /dist-desktop\/\*-mac\.yml/.test(macArtifacts) && !/latest-mac\.yml/.test(macArtifacts) && /compgen -G 'dist-desktop\/\*-mac\.yml'/.test(verifyMac.run), macArtifacts);
    const winNode = testYml.jobs.test.strategy.matrix.include.find(m => m.os === 'windows-latest').node;
    const nodeOf = job => job.steps.find(s => String(s.uses).startsWith('actions/setup-node'))?.with?.['node-version'];
    t.ok('release の Node は test.yml の Windows と同じ版', String(nodeOf(windows)) === String(winNode));
  }

  // main の全統合試験は merge queue（merge_group）で流し、自動の先行版は merge queue で緑になった main の版から起こす（docs/release-ci-reuse.md）
  {
    const testYml = parse(await fs.readFile(path.join(ROOT, '.github/workflows/test.yml'), 'utf8'));
    const queueJobs = ['test', 'browser', 'safe-storage', 'windows-installers'];
    t.ok('merge queue（merge_group）でも全統合試験の組（test・browser・safe-storage・windows-installers）を流す',
      queueJobs.every(id => String(testYml.jobs[id].if).includes("github.event_name == 'merge_group'"))
      && String(testYml.jobs['test-pr'].if).includes("github.event_name == 'pull_request'")
      && !String(testYml.jobs['test-pr'].if).includes('merge_group')
      && testYml.jobs['test-summary'].if === "${{ !cancelled() && github.event_name != 'schedule' }}",
    JSON.stringify(queueJobs.map(id => [id, testYml.jobs[id].if])));
    const dir = path.join(ROOT, '.github/workflows');
    const removed = ['.github/workflows/main-integration.yml', '.github/workflows/main-integration-gate.yml', 'scripts/main-integration.mjs'];
    let allGone = true;
    for (const file of removed) { try { await fs.access(path.join(ROOT, file)); allGone = false; } catch { /* 無いのが正しい */ } }
    t.ok('main に入った後に全統合試験を流し直す main-integration の workflow とスクリプトは置かない（二重に流さない）', allGone, removed.join(', '));
    const gate = parse(await fs.readFile(path.join(dir, 'evaluation-release-gate.yml'), 'utf8'));
    const decide = gate.jobs.decide;
    const decideStep = decide.steps.find(s => s.id === 'decide');
    const startStep = decide.steps.find(s => /gh workflow run evaluation-release\.yml/.test(s.run ?? ''));
    t.ok('自動の先行版の判定は main の push・先行版終了時の dispatch（after_run）・予備の 15 分ごとの cron で起き、ubuntu-latest 1 台に concurrency で絞り、試験もビルドも流さない',
      JSON.stringify(gate.on.push) === JSON.stringify({ branches: ['main'] })
      && gate.on.workflow_run === undefined
      && gate.on.workflow_dispatch?.inputs?.after_run?.required === false
      && gate.on.schedule.length === 1 && /^(\*\/(5|10|15)|\d+(,\d+){3}) \* \* \* \*$/.test(gate.on.schedule[0].cron)
      && decide['runs-on'] === 'ubuntu-latest' && decide['timeout-minutes'] === 40
      && !decide.steps.some(s => /uses: .*test\.yml/.test(JSON.stringify(s))) && !('uses' in decide)
      && gate.concurrency.group === 'evaluation-release-gate' && gate.concurrency['cancel-in-progress'] === false,
    JSON.stringify([gate.on, gate.concurrency, decide['runs-on'], decide['timeout-minutes']]));
    t.ok('判定の job は変数 PLEIAD_AUTO_BETA が off なら走らず、actions: write と contents: read だけで、間隔は変数 PLEIAD_BETA_INTERVAL_MINUTES（未設定は scripts の既定 30 分）と after_run を渡し、dispatch は緑の 40 桁の sha で main に対して行う',
      decide.if === "vars.PLEIAD_AUTO_BETA != 'off'"
      && JSON.stringify(decide.permissions) === JSON.stringify({ contents: 'read', actions: 'write' })
      && decideStep?.env?.INTERVAL_MINUTES === '${{ vars.PLEIAD_BETA_INTERVAL_MINUTES }}'
      && decideStep?.env?.AFTER_RUN_ID === '${{ inputs.after_run }}'
      && decideStep.run === 'node scripts/verified-main.mjs decide --repo "$GITHUB_REPOSITORY"'
      && startStep?.if === "steps.decide.outputs.start == 'true'" && startStep.env?.GREEN_SHA === '${{ steps.decide.outputs.sha }}'
      && /--ref main -f "sha=\$GREEN_SHA"/.test(startStep.run) && !JSON.stringify(gate).includes('secrets.'),
    JSON.stringify([decide.if, decide.permissions, decideStep, startStep]));
    const gateUses = Object.values(gate.jobs).flatMap(j => (j.steps ?? []).map(s => s.uses).filter(Boolean));
    t.ok('判定の workflow が使う action は commit の SHA で固定', gateUses.length > 0 && gateUses.every(u => /@[0-9a-f]{40}$/.test(u)), gateUses.join(' | '));
    const release = parse(await fs.readFile(path.join(ROOT, '.github/workflows/evaluation-release.yml'), 'utf8'));
    t.ok('Evaluation release の自動起動は、plan の if の bot の枝だけで通す。main の ref の条件と許可リストの条件は残し、bot の枝は main の手動起動（dispatch）・タグなし・sha 付きに限る',
      release.jobs.plan.if.startsWith("(github.event_name == 'push' || github.ref == 'refs/heads/main') && (contains(fromJSON(vars.PLEIAD_RELEASE_ACTORS || '[]'), github.actor)")
      && release.jobs.plan.if.endsWith("|| (github.event_name == 'workflow_dispatch' && github.actor == 'github-actions[bot]' && inputs.tag == '' && inputs.sha != ''))"));
    const rearm = release.jobs.rearm;
    const mainJobs = Object.keys(release.jobs).filter(id => !['retry', 'rearm', 'arm64', 'preview-smoke'].includes(id));
    const rearmStep = rearm?.steps?.find(s => typeof s.run === 'string' && s.run.includes('evaluation-release-gate.yml'));
    t.ok('Evaluation release の最後の rearm job が、bot の自動先行版が失敗・取り消し無く終わったときに after_run 付きで gate を起こし直す',
      rearm
      && mainJobs.every(id => rearm.needs.includes(id)) && rearm.needs.length === mainJobs.length
      && String(rearm.if).includes("vars.PLEIAD_AUTO_BETA != 'off'")
      && String(rearm.if).includes("github.event_name == 'workflow_dispatch'")
      && String(rearm.if).includes("github.actor == 'github-actions[bot]'")
      && String(rearm.if).includes("needs.plan.result == 'success' && needs.publish.result == 'success' &&")
      && String(rearm.if).includes("!contains(needs.*.result, 'failure')")
      && String(rearm.if).includes("!contains(needs.*.result, 'cancelled')")
      && rearmStep?.run === 'gh workflow run evaluation-release-gate.yml --repo "$GITHUB_REPOSITORY" --ref main -f "after_run=$GITHUB_RUN_ID"'
      && JSON.stringify(rearm.permissions) === JSON.stringify({ contents: 'read', actions: 'write' }),
    JSON.stringify({ needs: rearm?.needs, if: rearm?.if, step: rearmStep }));
  }
}
