// PR の Android ワークフロー（.github/workflows/android.yml）: Android の変更で JVM 試験と debug ビルドを回し、署名の秘密を使わない。
// release の署名は、その実行の中だけで作る使い捨ての鍵で確かめる 1 手順（assembleRelease はそこだけ）に限る。この試験が、その範囲を守らせる。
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

const THROWAWAY = 'Release signing with a throwaway key';
// PR の Android ワークフローが署名に触れてよい範囲。実鍵（secrets・vars・環境）は使わず、bundleRelease・配布・アップロードも無し。
// assembleRelease は、使い捨ての鍵を作って署名を照合する手順（ちょうど 1 件）の中だけ。違反の一覧を返す。
function signingProblems(yamlText) {
  const w = parse(yamlText);
  const jobs = Object.values(w.jobs ?? {});
  const allSteps = jobs.flatMap((j) => j.steps ?? []);
  const json = JSON.stringify(w);
  const problems = [];
  if (/\b(secrets|vars)\s*[.[]/.test(json) || jobs.some((j) => j.secrets)) problems.push('secrets / vars を参照している');
  if (jobs.some((j) => j.environment)) problems.push('環境（environment）を使っている');
  if (/bundleRelease|upload-google-play|gh release|upload-artifact/.test(json)) problems.push('bundleRelease・配布・アップロードがある');
  const own = allSteps.filter((s) => s.name === THROWAWAY);
  if (own.length !== 1) problems.push(`使い捨ての鍵の手順が ${own.length} 件（1 件だけ許す）`);
  const outside = allSteps.filter((s) => s.name !== THROWAWAY && /assembleRelease/.test(JSON.stringify(s)));
  if (outside.length) problems.push(`assembleRelease が使い捨ての鍵の手順の外にある: ${outside.map((s) => s.name ?? s.uses).join(', ')}`);
  const run = own[0]?.run ?? '';
  const missing = ['keytool -genkeypair', 'PLEIAD_ANDROID_KEYSTORE="$store"', '::add-mask::',
    'PLEIAD_ANDROID_KEY_ALIAS=partial ./gradlew assembleDebug', 'if PLEIAD_ANDROID_KEY_ALIAS=partial ./gradlew assembleRelease',
    './gradlew assembleRelease', 'apksigner', '"$actual" = "$expected"'].filter((x) => !run.includes(x));
  if (own.length === 1 && missing.length) problems.push(`使い捨ての鍵の手順に無い: ${missing.join(' | ')}`);
  return problems;
}

export default function (t) {
  t.ok('PR と手動だけで動く',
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
  const problems = signingProblems(text);
  t.ok('署名は使い捨ての鍵の手順だけ: Secrets・環境を使わず、assembleRelease はその手順の中だけ、bundleRelease・配布は無し。その手順は一部指定の debug 通過・release 失敗と、署名の照合をする',
    problems.length === 0, problems.join(' / '));
  t.ok('使い捨ての鍵の手順は debug ビルドのあと', names.indexOf(THROWAWAY) > names.indexOf('JVM tests and debug build'), JSON.stringify(names));
  const selfCheck = steps.find((s) => s.run?.trim() === 'node tests/run.mjs android-pr-workflow');
  t.ok('このワークフロー自身の試験を、ルートの依存と web のビルドのあと・Gradle の前に流す（署名の矛盾を早く見つける）',
    !!selfCheck && names.indexOf(selfCheck.name) > names.indexOf('Build web') && names.indexOf(selfCheck.name) < names.indexOf('Install and sync')
      && !selfCheck.env && !selfCheck.uses, JSON.stringify(names));
  // 検査自身が、実鍵の参照・別の手順での assembleRelease・配布の混入を、それぞれ別の理由で拒む
  const ALIAS = 'PLEIAD_ANDROID_KEY_ALIAS=throwaway';
  const BUILD = './gradlew :remote-core:test assembleDebug';
  const ROOT_INSTALL = '      - name: Install root dependencies';
  const reject = (label, from, to, expected) => {
    const got = text.includes(from) ? signingProblems(text.replace(from, to)) : ['(差し替え元が無い)'];
    t.ok(`検査は拒む: ${label}`, got.some((p) => p.includes(expected)), got.join(' / '));
  };
  reject('secrets を参照する', ALIAS, 'PLEIAD_ANDROID_KEY_ALIAS=${{ secrets.EXAMPLE_KEY }}', 'secrets / vars');
  reject('vars を参照する', ALIAS, 'PLEIAD_ANDROID_KEY_ALIAS=${{ vars.EXAMPLE_NAME }}', 'secrets / vars');
  reject('環境（environment）を付ける', '    runs-on: ubuntu-latest', '    environment: release\n    runs-on: ubuntu-latest', '環境');
  reject('JVM 試験の手順に assembleRelease を混ぜる', BUILD, `${BUILD} assembleRelease`, '手順の外にある');
  reject('JVM 試験の手順に bundleRelease を混ぜる', BUILD, `${BUILD} bundleRelease`, 'bundleRelease');
  reject('Play へのアップロードを足す', ROOT_INSTALL, `      - uses: r0adkll/upload-google-play@v1\n${ROOT_INSTALL}`, '配布');
  reject('同じ名前の手順をもう 1 つ足して assembleRelease を通す', ROOT_INSTALL,
    `      - name: ${THROWAWAY}\n        run: ./gradlew assembleRelease\n${ROOT_INSTALL}`, '2 件');
  reject('使い捨ての鍵の手順をやめて別の名前にする', `name: ${THROWAWAY}`, 'name: Release build', '0 件');
  reject('使い捨ての鍵の手順から署名の照合を外す', '"$actual" = "$expected"', 'true', '使い捨ての鍵の手順に無い');
}
