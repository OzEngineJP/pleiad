// PR の Android ワークフロー（.github/workflows/android.yml）: Android の変更で JVM 試験と debug ビルドを回し、署名の秘密を使わない。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const name = 'android-pr-workflow';
export const title = 'PR の Android ワークフローは remote-core の試験と debug ビルドを、署名の秘密なしに回す';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const wf = parse(read('.github/workflows/android.yml'));
const release = parse(read('.github/workflows/android-release.yml'));
const steps = wf.jobs.test.steps;
const uses = steps.filter((s) => s.uses).map((s) => s.uses);

export default function (t) {
  t.ok('PR と手動だけで動く（main への push は release 側の仕事）',
    Object.keys(wf.on).sort().join(',') === 'pull_request,workflow_dispatch', JSON.stringify(Object.keys(wf.on)));
  const paths = wf.on.pull_request.paths;
  t.ok('mobile/android/** の変更で動く（試験の変更も外さない）',
    paths.includes('mobile/android/**') && !paths.includes('!mobile/android/**/src/test/**'), JSON.stringify(paths));
  t.ok('アプリに入る web 側とこのワークフロー自身の変更でも動く',
    paths.includes('mobile/www/**') && paths.includes('.github/workflows/android.yml'), JSON.stringify(paths));
  t.ok('書く権限を持たない（contents: read）', wf.permissions?.contents === 'read' && !wf.jobs.test.permissions,
    JSON.stringify(wf.permissions));
  t.ok('同じ PR では古い実行を止める', wf.concurrency?.group === 'android-${{ github.ref }}' && wf.concurrency?.['cancel-in-progress'] === true,
    JSON.stringify(wf.concurrency));
  const loose = uses.filter((u) => !/@[0-9a-f]{40}$/.test(u));
  t.ok('アクションはすべて commit の SHA で固定', loose.length === 0, JSON.stringify(loose));
  const releaseUses = new Map((release.jobs.release.steps ?? []).filter((s) => s.uses).map((s) => [s.uses.split('@')[0], s.uses]));
  const drift = uses.filter((u) => releaseUses.has(u.split('@')[0]) && releaseUses.get(u.split('@')[0]) !== u);
  t.ok('checkout・setup-java・setup-node は release の流れと同じ版', drift.length === 0, JSON.stringify(drift));
  const java = steps.find((s) => s.uses?.startsWith('actions/setup-java@'));
  t.ok('JDK 21（Temurin）で Gradle を蓄える', java?.with?.distribution === 'temurin' && java?.with?.['java-version'] === '21' && java?.with?.cache === 'gradle',
    JSON.stringify(java?.with));
  const node = steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
  t.ok('Node 24', node?.with?.['node-version'] === '24', JSON.stringify(node?.with));
  const names = steps.map((s) => s.name ?? s.uses);
  t.ok('Capacitor の同期のあとに試験と debug ビルド',
    names.indexOf('JVM tests and debug build') > names.indexOf('Install and sync')
      && /:remote-core:test assembleDebug/.test(steps.find((s) => s.name === 'JVM tests and debug build')?.run ?? ''),
    JSON.stringify(names));
  const text = read('.github/workflows/android.yml');
  t.ok('署名の Secrets・環境を使わない（debug だけ）', !/secrets\.|environment:|assembleRelease|bundleRelease/.test(text),
    text.match(/secrets\..*|environment:.*|assembleRelease.*|bundleRelease.*/)?.[0]);
}
