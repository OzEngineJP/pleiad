// Google Play へ上げるワークフロー（.github/workflows/android-play.yml、docs/android-releases.md）。
// android-release.yml が新しい版の後に呼ぶ形と、GitHub Release へ APK を出す android-release.yml と、版の決め方・署名鍵・アクションの版がずれていないことを突き合わせ、
// 入力と Secrets を確かめる手順（Check inputs and secrets）を bash で実際に流す。Play も GitHub も呼ばない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const name = 'android-play-workflow';
export const title = 'Play へ上げるワークフローは APK と同じ版・同じ鍵で、入力と Secrets が足りなければ何も作らずに止まる';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const PLAY = parse(read('.github/workflows/android-play.yml'));
const APK = parse(read('.github/workflows/android-release.yml'));
const playSteps = PLAY.jobs.upload.steps;
const apkSteps = APK.jobs.release.steps;
const step = (steps, n) => steps.find((s) => s.name === n);
const uses = (steps) => steps.filter((s) => s.uses).map((s) => s.uses);

/** Git for Windows の bash（Windows の PATH の bash は WSL のことがある）。無ければ null */
function findBash() {
  if (process.platform !== 'win32') return 'bash';
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
    const bash = path.resolve(exec, '../../../bin/bash.exe');
    return fs.existsSync(bash) ? bash : null;
  } catch { return null; }
}

const SA = JSON.stringify({ type: 'service_account', client_email: 'ci@example.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n' });
const APP_KEY = { KEYSTORE_BASE64: 'AAAA', KEYSTORE_PASSWORD: 'p', KEY_ALIAS: 'a', KEY_PASSWORD: 'k', CERT_SHA256: 'AB:CD' };
const UPLOAD_KEY = { UPLOAD_KEYSTORE_BASE64: 'BBBB', UPLOAD_KEYSTORE_PASSWORD: 'p', UPLOAD_KEY_ALIAS: 'u', UPLOAD_KEY_PASSWORD: 'k', UPLOAD_CERT_SHA256: 'EF:01' };
const BASE = { REF: 'refs/heads/main', TRACK: 'internal', STATUS: 'draft', FRACTION: '', PLAY_JSON: SA, ...APP_KEY };

export default async function (t) {
  // ===== 形: 手動と APK の流れからの呼び出し・版の固定・APK の流れとの突き合わせ =====
  t.ok('起動は workflow_dispatch と workflow_call だけ（push では直に動かない）', Object.keys(PLAY.on).sort().join(',') === 'workflow_call,workflow_dispatch', JSON.stringify(PLAY.on));
  t.ok('APK の配布は手動だけ', Object.keys(APK.on).join() === 'workflow_dispatch');
  const main = "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'";
  const verified = "needs.integration.result == 'success' && needs.integration.outputs.verified_sha == github.sha";
  for (const [wf, job] of [[APK, APK.jobs.release], [PLAY, PLAY.jobs.upload]]) {
    const check = wf.jobs.integration;
    t.ok(wf.name + ' は main の起動時点のコミットを読み取り専用で全試験に渡す',
      check?.uses === './.github/workflows/test.yml' && !check.secrets &&
      check.if === main + (wf === PLAY ? ' && !inputs.verified_sha' : '') &&
      JSON.stringify(check.permissions) === '{"contents":"read","actions":"read"}' && check.with.source_sha === '${{ github.sha }}');
    t.ok(wf.name + ' は試験と同じコミットを取得する', job.needs === 'integration' &&
      job.steps.find((s) => s.uses?.startsWith('actions/checkout@'))?.with?.ref === '${{ github.sha }}');
  }
  t.ok('APK は全試験合格とコミットの一致が必要', APK.jobs.release.if === verified);
  t.ok('Play は自身の合格か、同じ main の APK 公開から渡された合格結果だけを使う',
    PLAY.jobs.upload.if.replace(/\s+/g, ' ') === "!cancelled() && " + main + " && ((" + verified + ") || (needs.integration.result == 'skipped' && " +
    "github.workflow_ref == format('{0}/.github/workflows/android-release.yml@refs/heads/main', github.repository) && inputs.verified_sha == github.sha))");
  const inputs = PLAY.on.workflow_dispatch.inputs;
  const called = PLAY.on.workflow_call.inputs;
  t.ok('合格コミットは呼び出し専用の必須入力', !inputs.verified_sha && called.verified_sha?.required === true &&
    called.verified_sha.type === 'string' && Object.keys(called).sort().join() === [...Object.keys(inputs), 'verified_sha'].sort().join());
  t.ok('1 つずつ順に走る（呼び出しでも効くようにジョブの単位）', PLAY.jobs.upload.concurrency?.group === 'android-play' && PLAY.jobs.upload.concurrency?.['cancel-in-progress'] === false && !PLAY.concurrency,
    JSON.stringify(PLAY.jobs.upload.concurrency));

  // APK の流れは、新しい版を出したときだけ同じコミットの AAB を内部テストへ上げてすぐ公開する
  const play = APK.jobs.play;
  t.ok('android-release.yml は新しい版を出したときだけ android-play.yml を呼ぶ', play?.uses === './.github/workflows/android-play.yml' && play?.needs?.join() === 'integration,release'
    && play?.with?.verified_sha === '${{ needs.integration.outputs.verified_sha }}'
    && play?.if === verified + " && needs.release.outputs.released == 'true'" && play?.secrets === 'inherit', JSON.stringify(play));
  t.ok('自動の行き先は内部テストにすぐ公開（internal・completed）', play?.with?.track === 'internal' && play?.with?.status === 'completed', JSON.stringify(play?.with));
  t.ok('呼び出しには読む権限だけを渡す', JSON.stringify(play?.permissions) === '{"contents":"read","actions":"read"}', JSON.stringify(play?.permissions));
  const publish = step(apkSteps, 'Create release');
  t.ok('released はリリースを作れた後にだけ立つ', APK.jobs.release.outputs?.released === '${{ steps.publish.outputs.released }}' && publish?.id === 'publish'
    && /gh release create[\s\S]*\n\s*echo "released=true" >> "\$GITHUB_OUTPUT"\s*$/.test(publish.run), publish?.run?.split('\n').slice(-3).join(' / '));
  t.ok('入力は track・status・user_fraction・changes_not_sent_for_review',
    ['track', 'status', 'user_fraction', 'changes_not_sent_for_review'].every((k) => inputs[k]) && inputs.track.default === 'internal' && inputs.status.default === 'draft',
    JSON.stringify(Object.keys(inputs)));
  t.ok('status の選択肢は draft・completed・inProgress', JSON.stringify(inputs.status.options) === '["draft","completed","inProgress"]', JSON.stringify(inputs.status.options));
  t.ok('書く権限を持たない（contents: read）', PLAY.permissions?.contents === 'read' && !PLAY.jobs.upload.permissions, JSON.stringify(PLAY.permissions));

  for (const [label, steps] of [['android-play.yml', playSteps], ['android-release.yml', apkSteps]]) {
    const loose = uses(steps).filter((u) => !/@[0-9a-f]{40}$/.test(u));
    t.ok(`${label} のアクションはすべて commit の SHA で固定`, loose.length === 0, JSON.stringify(loose));
  }
  const shared = (u) => u.split('@')[0];
  const apkUses = new Map(uses(apkSteps).map((u) => [shared(u), u]));
  const drift = uses(playSteps).filter((u) => apkUses.has(shared(u)) && apkUses.get(shared(u)) !== u);
  t.ok('checkout・setup-java・setup-node は APK の流れと同じ版', drift.length === 0, JSON.stringify(drift));

  const versionLines = (s) => s.run.split('\n').map((l) => l.trim()).filter((l) => /^(code|base|name)=/.test(l));
  const playVersion = versionLines(step(playSteps, 'Decide version'));
  t.ok('versionCode・versionName の決め方は APK の流れと同じ行', playVersion.length === 3 && JSON.stringify(playVersion) === JSON.stringify(versionLines(step(apkSteps, 'Decide version'))),
    JSON.stringify(playVersion));
  t.ok('versionCode は git rev-list --count HEAD', playVersion[0] === 'code=$(git rev-list --count HEAD)', playVersion[0]);
  t.ok('履歴を全部取る（fetch-depth: 0。浅いと versionCode が小さくなる）', playSteps.find((s) => s.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth'] === 0);

  const secretNames = (text) => [...new Set([...text.matchAll(/secrets\.(PLY_ANDROID_KEY\w*)/g)].map((m) => m[1]))].sort();
  const playText = read('.github/workflows/android-play.yml');
  t.ok('APK の署名鍵の Secrets を同じ名前で使う', JSON.stringify(secretNames(playText)) === JSON.stringify(secretNames(read('.github/workflows/android-release.yml'))),
    JSON.stringify(secretNames(playText)));

  const appId = read('mobile/android/app/build.gradle').match(/applicationId "([^"]+)"/)[1];
  const upload = playSteps.find((s) => s.uses?.startsWith('r0adkll/upload-google-play@'));
  const apkBuild = step(apkSteps, 'Build signed release APK');
  const playBuild = step(playSteps, 'Build signed release bundle');
  const restoreKeySteps = [step(apkSteps, 'Restore signing key'), step(playSteps, 'Restore signing key')];
  t.ok('keystore のパスは PLEIAD_ANDROID_KEYSTORE で Gradle へ渡す',
    restoreKeySteps.every((s) => s?.run.includes('echo "PLEIAD_ANDROID_KEYSTORE=$RUNNER_TEMP/pleiad-android.p12" >> "$GITHUB_ENV"') && !s.run.includes('echo "PLY_ANDROID_KEYSTORE=')),
    JSON.stringify(restoreKeySteps.map((s) => s?.run?.split('\n').at(-1))));
  t.ok('APK のビルドは GitHub の PLY secrets を Gradle の PLEIAD_ANDROID_* に写す',
    apkBuild.env?.PLEIAD_ANDROID_KEYSTORE_PASSWORD === '${{ secrets.PLY_ANDROID_KEYSTORE_PASSWORD }}'
      && apkBuild.env?.PLEIAD_ANDROID_KEY_ALIAS === '${{ secrets.PLY_ANDROID_KEY_ALIAS }}'
      && apkBuild.env?.PLEIAD_ANDROID_KEY_PASSWORD === '${{ secrets.PLY_ANDROID_KEY_PASSWORD }}'
      && !Object.keys(apkBuild.env ?? {}).some((k) => k.startsWith('PLY_ANDROID_')), JSON.stringify(apkBuild.env));
  t.ok('AAB のビルドは選んだ鍵を PLEIAD_ANDROID_* で渡す',
    playBuild.run.includes('export PLEIAD_ANDROID_KEYSTORE_PASSWORD="$UPLOAD_KEYSTORE_PASSWORD" PLEIAD_ANDROID_KEY_ALIAS="$UPLOAD_KEY_ALIAS" PLEIAD_ANDROID_KEY_PASSWORD="$UPLOAD_KEY_PASSWORD"')
      && playBuild.run.includes('export PLEIAD_ANDROID_KEYSTORE_PASSWORD="$APP_KEYSTORE_PASSWORD" PLEIAD_ANDROID_KEY_ALIAS="$APP_KEY_ALIAS" PLEIAD_ANDROID_KEY_PASSWORD="$APP_KEY_PASSWORD"')
      && !playBuild.run.includes('export PLY_ANDROID_'), playBuild.run);
  // Gradle の署名の取り込みは、ソースの文字列ではなく結果で確かめる: 使い捨ての鍵で release を作り、その鍵で署名されたかを PR の Android 試験が見る
  const androidCi = parse(read('.github/workflows/android.yml'));
  const throwaway = step(androidCi.jobs.test.steps, 'Release signing with a throwaway key');
  t.ok('PR の Android 試験が、使い捨ての鍵を新名で渡した release APK の署名を検証する',
    !!throwaway && throwaway.run.includes('keytool -genkeypair') && throwaway.run.includes('PLEIAD_ANDROID_KEYSTORE="$store"')
      && throwaway.run.includes('./gradlew assembleRelease') && throwaway.run.includes('apksigner') && throwaway.run.includes('"$actual" = "$expected"')
      && !/secrets\.|vars\./.test(JSON.stringify(throwaway)), throwaway?.run);
  t.ok('PR の Android 試験は、一部だけの署名指定で debug が通り release が失敗することも確かめる',
    !!throwaway && throwaway.run.includes('PLEIAD_ANDROID_KEY_ALIAS=partial ./gradlew assembleDebug')
      && throwaway.run.includes('if PLEIAD_ANDROID_KEY_ALIAS=partial ./gradlew assembleRelease'), throwaway?.run);
  t.ok('APK と AAB は決めた版を新しい Gradle プロパティで渡す',
    apkBuild.run.includes('-PpleiadVersionCode=${{ steps.version.outputs.code }} -PpleiadVersionName=${{ steps.version.outputs.name }}')
      && playBuild.run.includes('-PpleiadVersionCode="$VERSION_CODE" -PpleiadVersionName="$VERSION_NAME"')
      && ![apkBuild, playBuild].some(s => s.run.includes('-PplyVersion')));
  t.ok('Google Play の Android App Bundle と直接配布の APK は同じアプリ識別子を使う',
    upload?.with?.packageName === appId && apkBuild?.['working-directory'] === 'mobile/android'
    && playBuild?.['working-directory'] === apkBuild['working-directory'] && /\.\/gradlew assembleRelease /.test(apkBuild.run));
  const namespace = read('mobile/android/app/build.gradle').match(/namespace\s*=\s*"([^"]+)"/)?.[1];
  const iosId = JSON.parse(read('mobile/capacitor.config.json')).appId;
  t.ok('Android の公開アプリ識別子はソース名前空間と iOS のアプリ識別子から独立している',
    appId === 'dev.pleiad.android' && namespace === 'dev.pleiad.app' && iosId === 'dev.pleiad.app');
  t.ok('Android の APK 署名と Google Play 認証は release 環境に限定する',
    APK.jobs.release.environment === 'release' && PLAY.jobs.upload.environment === 'release');
  t.ok('上げるのは bundleRelease の AAB', upload?.with?.releaseFiles === 'mobile/android/app/build/outputs/bundle/release/app-release.aab'
    && /\.\/gradlew bundleRelease /.test(step(playSteps, 'Build signed release bundle').run), upload?.with?.releaseFiles);
  t.ok('入力をそのまま渡す（tracks・status・userFraction）', upload?.with?.tracks === '${{ inputs.track }}' && upload?.with?.status === '${{ inputs.status }}'
    && upload?.with?.userFraction === '${{ inputs.user_fraction }}', JSON.stringify(upload?.with));
  const notes = step(playSteps, 'Release notes');
  t.ok('Play の「新機能」は共通のスクリプトで作って渡す（空なら渡さない）',
    notes?.id === 'notes' && /mobile-release-notes\.mjs android --format play/.test(notes?.run ?? '') && /whatsnew-ja-JP/.test(notes?.run ?? '')
      && upload?.with?.whatsNewDirectory === '${{ steps.notes.outputs.dir }}', JSON.stringify(upload?.with));
  const orderWithNotes = playSteps.map((s) => s.name ?? s.uses);
  t.ok('ノートを作るのは上げる手順の直前', orderWithNotes.indexOf('Release notes') === orderWithNotes.indexOf('Upload to Google Play') - 1, JSON.stringify(orderWithNotes));
  const apkNotes = step(apkSteps, 'Release notes');
  t.ok('GitHub Release のノートも同じスクリプトで作る',
    /mobile-release-notes\.mjs android --format github/.test(apkNotes?.run ?? '') && /changes\.md/.test(step(apkSteps, 'Create release').run), apkNotes?.run);
  const order = playSteps.map((s) => s.name ?? s.uses);
  t.ok('入力と Secrets の確かめが最初の手順', order[0] === 'Check inputs and secrets', JSON.stringify(order));
  t.ok('鍵は成否にかかわらず最後に消す', playSteps.at(-1).name === 'Remove signing key' && playSteps.at(-1).if === 'always()');
  const scripts = playSteps.filter((s) => s.run).map((s) => s.run).join('\n');
  t.ok('run の中に ${{ }} を書かない（入力は env で渡す）', !scripts.includes('${{'), scripts.match(/.*\$\{\{.*/)?.[0]);

  // ===== 入力と Secrets の確かめを bash で流す =====
  const bash = findBash();
  if (!bash) { t.skip('Git for Windows の bash が無い'); return; }
  const script = step(playSteps, 'Check inputs and secrets').run;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-play-check-'));
  try {
    const version = step(apkSteps, 'Decide version');
    fs.mkdirSync(path.join(dir, 'mobile'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'mobile/package.json'), JSON.stringify({ version: '1.2.3' }));
    fs.writeFileSync(path.join(dir, 'version.sh'), `git() {
      case "$*" in
        'rev-list --count HEAD') echo 42 ;;
        'rev-parse -q --verify refs/tags/android-v1.2.3-42') [ "$EXISTING" = tag ] ;;
        *) return 1 ;;
      esac
    }
    gh() { [ "$*" = 'release view android-v1.2.3-42' ] && [ "$EXISTING" = release ]; }
    ${version.run}`);
    for (const [existing, skip] of [['none', false], ['tag', true], ['release', true]]) {
      const output = `version-${existing}.txt`;
      const decided = spawnSync(bash, ['-e', 'version.sh'], {
        cwd: dir, encoding: 'utf8', windowsHide: true,
        env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? '', GITHUB_OUTPUT: output, EXISTING: existing },
      });
      t.ok(`Android の配布版は共通の版番号とコミット数から作り、既存のタグやリリースは重複公開しない (${existing})`,
        decided.status === 0 && fs.readFileSync(path.join(dir, output), 'utf8').trim() === `code=42\nname=1.2.3-42\ntag=android-v1.2.3-42\nskip=${skip}`,
        decided.stdout + decided.stderr);
    }

    const verify = step(apkSteps, 'Verify signature');
    t.ok('GitHub リリースの作成は APK の証明書照合の成功後に限る',
      apkSteps.indexOf(verify) >= 0 && apkSteps.indexOf(verify) < apkSteps.indexOf(publish)
      && !verify['continue-on-error'] && !/always\(|failure\(|cancelled\(|success\(/.test(publish.if ?? '')
      && verify.if === publish.if && verify.env.EXPECTED_SHA256 === '${{ vars.PLY_ANDROID_CERT_SHA256 }}');

    const apkPath = path.join(dir, 'mobile/android/app/build/outputs/apk/release/app-release.apk');
    const sdk = path.join(dir, 'sdk');
    const signer = path.join(sdk, 'build-tools/1/apksigner');
    fs.mkdirSync(path.dirname(apkPath), { recursive: true });
    fs.mkdirSync(path.dirname(signer), { recursive: true });
    fs.writeFileSync(apkPath, 'test APK');
    fs.writeFileSync(signer, "#!/bin/sh\nprintf 'Signer #1 certificate SHA-256 digest: abcd\\n'\n", { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'verify.sh'), verify.run);
    const verifyCert = (expected) => spawnSync(bash, ['-e', '-o', 'pipefail', 'verify.sh'], {
      cwd: dir, encoding: 'utf8', windowsHide: true,
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        ANDROID_HOME: 'sdk', RUNNER_TEMP: '.', EXPECTED_SHA256: expected },
    });
    const wrongCert = verifyCert('AB:CE');
    t.ok('APK の署名証明書が設定値と異なる場合は証明書照合で失敗する',
      wrongCert.status === 1 && wrongCert.stdout.includes('Signing certificate mismatch'), wrongCert.stdout + wrongCert.stderr);
    const rightCert = verifyCert('AB:CD');
    t.ok('APK の署名証明書が設定値と一致すると照合が通る',
      rightCert.status === 0, rightCert.stdout + rightCert.stderr);

    // 偽の鍵の値は鍵ごとに組み立て、gradlew は受け取った値が期待と一致したかだけを書く（値はファイルにも失敗の表示にも出さない）
    const signingFields = ['KEYSTORE_PASSWORD', 'KEY_ALIAS', 'KEY_PASSWORD'];
    const sampleKey = (who) => Object.fromEntries(signingFields.map((f) => [f, `${who}-${f.toLowerCase()}-${who.length}`]));
    const samples = { app: sampleKey('app'), upload: sampleKey('upload') };
    const expectedArgs = 'bundleRelease -PpleiadVersionCode=42 -PpleiadVersionName=1.2.3-42';
    const gradleCwd = path.join(dir, 'gradle-cwd');
    fs.mkdirSync(gradleCwd, { recursive: true });
    fs.writeFileSync(path.join(gradleCwd, 'gradlew'), [
      '#!/bin/sh',
      'same() { if [ "$1" = "$2" ]; then echo "$3=ok"; else echo "$3=mismatch"; fi; }',
      '{',
      '  same "$PLEIAD_ANDROID_KEYSTORE_PASSWORD" "$EXPECT_KEYSTORE_PASSWORD" storePassword',
      '  same "$PLEIAD_ANDROID_KEY_ALIAS" "$EXPECT_KEY_ALIAS" alias',
      '  same "$PLEIAD_ANDROID_KEY_PASSWORD" "$EXPECT_KEY_PASSWORD" keyPassword',
      '  same "${PLY_ANDROID_KEYSTORE_PASSWORD+set}${PLY_ANDROID_KEY_ALIAS+set}${PLY_ANDROID_KEY_PASSWORD+set}" "" legacyUnset',
      '  same "$*" "$EXPECT_ARGS" args',
      '} > gradle-check.txt',
      '',
    ].join('\n'), { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'build-bundle.sh'), playBuild.run);
    const buildBundle = (key) => spawnSync(bash, [path.join(dir, 'build-bundle.sh')], {
      cwd: gradleCwd, encoding: 'utf8', windowsHide: true,
      env: {
        PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? '', KEY: key,
        ...Object.fromEntries(signingFields.flatMap((f) => [[`APP_${f}`, samples.app[f]], [`UPLOAD_${f}`, samples.upload[f]]])),
        ...Object.fromEntries(signingFields.map((f) => [`EXPECT_${f}`, samples[key][f]])),
        VERSION_CODE: '42', VERSION_NAME: '1.2.3-42', EXPECT_ARGS: expectedArgs,
      },
    });
    for (const key of ['app', 'upload']) {
      const outFile = path.join(gradleCwd, 'gradle-check.txt');
      fs.rmSync(outFile, { force: true });
      const built = buildBundle(key);
      const actual = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
      t.ok(`AAB のビルドは ${key} 鍵の値だけを新名で Gradle に渡す`,
        built.status === 0 && actual === 'storePassword=ok\nalias=ok\nkeyPassword=ok\nlegacyUnset=ok\nargs=ok\n',
        `status=${built.status}\n${actual}`);
    }

    const file = path.join(dir, 'check.sh');
    fs.writeFileSync(file, script);
    let n = 0;
    const check = (env) => {
      const out = path.join(dir, `out-${n++}`);
      fs.writeFileSync(out, '');
      const r = spawnSync(bash, [file], {
        encoding: 'utf8', windowsHide: true,
        env: { PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, SYSTEMROOT: process.env.SYSTEMROOT ?? '', GITHUB_OUTPUT: out, ...env },
      });
      return { code: r.status, log: `${r.stdout}${r.stderr}`, output: fs.readFileSync(out, 'utf8') };
    };

    const ok = check(BASE);
    t.ok('揃っていれば通り、APK の鍵で署名する（key=app）', ok.code === 0 && ok.output.includes('key=app'), JSON.stringify(ok));
    const up = check({ ...BASE, ...Object.fromEntries(Object.keys(APP_KEY).map((k) => [k, ''])), ...UPLOAD_KEY });
    t.ok('アップロード鍵を 5 つ全部入れたら、APK の鍵が無くても通る（key=upload）', up.code === 0 && up.output.includes('key=upload'), JSON.stringify(up));

    const fails = [
      ['main 以外では止まる', { REF: 'refs/heads/feature' }, 'Run this workflow on main'],
      ['サービスアカウントの JSON が無ければ名前を出して止まる', { PLAY_JSON: '' }, 'secrets.PLY_ANDROID_PLAY_SERVICE_ACCOUNT_JSON'],
      ['サービスアカウントの鍵でない JSON は止まる', { PLAY_JSON: '{"type":"authorized_user"}' }, 'is not a service account key'],
      ['JSON でなければ止まる', { PLAY_JSON: 'not json' }, 'is not a service account key'],
      ['署名鍵が無ければ、空のものを全部出して止まる', Object.fromEntries(Object.keys(APP_KEY).map((k) => [k, ''])),
        'Empty: secrets.PLY_ANDROID_KEYSTORE_BASE64 secrets.PLY_ANDROID_KEYSTORE_PASSWORD secrets.PLY_ANDROID_KEY_ALIAS secrets.PLY_ANDROID_KEY_PASSWORD vars.PLY_ANDROID_CERT_SHA256'],
      ['アップロード鍵が一部だけなら止まる', { UPLOAD_KEYSTORE_BASE64: 'BBBB' }, 'The upload key is only partly configured'],
      ['production には上げない', { TRACK: 'production' }, 'is not allowed here'],
      ['オープンテスト（beta）には上げない', { TRACK: 'beta' }, 'is not allowed here'],
      ['フォームファクターのトラックは使わない', { TRACK: 'wear:internal' }, 'Form factor tracks'],
      ['トラック名に使えない字は止まる', { TRACK: 'a b' }, 'Invalid track name'],
      ['段階公開に割合が無ければ止まる', { STATUS: 'inProgress' }, 'needs user_fraction'],
      ['段階公開の割合が 1 なら止まる', { STATUS: 'inProgress', FRACTION: '1' }, 'needs user_fraction'],
      ['段階公開の割合が数でなければ止まる', { STATUS: 'inProgress', FRACTION: 'half' }, 'needs user_fraction'],
      ['下書きに割合を付けたら止まる', { FRACTION: '0.5' }, 'only for status inProgress'],
      ['呼び出しの status が知らない値なら止まる', { STATUS: 'published' }, 'Invalid status'],
    ];
    for (const [label, env, message] of fails) {
      const r = check({ ...BASE, ...env });
      t.ok(label, r.code !== 0 && r.log.includes(`::error::`) && r.log.includes(message) && !r.output.includes('key='), JSON.stringify(r));
    }
    for (const [label, env] of [
      ['自分で作ったクローズドテストのトラックへは上げられる', { TRACK: 'closed-12-testers' }],
      ['既定のクローズドテスト（alpha）へ上げられる', { TRACK: 'alpha', STATUS: 'completed' }],
      ['自動の流れ（内部テストにすぐ公開）は通る', { TRACK: 'internal', STATUS: 'completed' }],
      ['段階公開は 0 と 1 の間の割合で通る', { STATUS: 'inProgress', FRACTION: '0.2' }],
    ]) {
      const r = check({ ...BASE, ...env });
      t.ok(label, r.code === 0, JSON.stringify(r));
    }
    const wrongType = check({ ...BASE, PLAY_JSON: '{"type":"authorized_user","secret":"do-not-print"}' });
    const broken = check({ ...BASE, PLAY_JSON: 'do-not-print {"private_key":"x"' });
    t.ok('Secrets の値をログに出さない（壊れた JSON の例外も）', [ok, wrongType, broken].every((r) => !r.log.includes('do-not-print') && !r.log.includes('BEGIN PRIVATE KEY')),
      JSON.stringify([wrongType.log, broken.log]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
