// App Store の審査に出す道具（mobile/scripts/asc-review.mjs）と手動ワークフロー（.github/workflows/ios-review.yml）。
// 偽の App Store Connect API で、版なし・公開済み・古い/同じビルドの審査待ち・whatsNew の引き継ぎと空・reviewDetail の複写・API の失敗を確かめる。Apple は呼ばない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { findBash } from '../lib/find-bash.mjs';

export const name = 'ios-review-submit';
export const title = 'App Store の審査に出す道具は状態を読み、版を作り、古い提出を取り下げて新しいビルドを出し直す';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const WORKFLOW = parse(read('.github/workflows/ios-review.yml'));
const SCRIPT = path.join(ROOT, 'mobile/scripts/asc-review.mjs');
const PACKAGE_VERSION = JSON.parse(read('mobile/package.json')).version;
const DEMO_PASSWORD = 'fake-demo-password';

function buildResource(build) {
  return { type: 'builds', id: build.id, attributes: {
    version: build.version, uploadedDate: build.uploadedDate, processingState: build.processingState, expired: build.expired === true,
  } };
}

function versionResource(version) {
  return { type: 'appStoreVersions', id: version.id, attributes: {
    platform: 'IOS', versionString: version.versionString, appVersionState: version.state, appStoreState: version.legacyState,
    releaseType: version.releaseType ?? 'MANUAL', createdDate: version.createdDate,
  } };
}

function detailResource(detail) {
  return { type: 'appStoreReviewDetails', id: detail.id, attributes: {
    contactFirstName: detail.contactFirstName, contactLastName: detail.contactLastName, contactPhone: detail.contactPhone,
    contactEmail: detail.contactEmail, demoAccountRequired: detail.demoAccountRequired,
    demoAccountName: detail.demoAccountName, demoAccountPassword: detail.demoAccountPassword, notes: detail.notes,
  } };
}

// buildUploads は state がオブジェクト（OpenAPI の BuildUpload.attributes.state）。fields[buildUploads] で要求された属性だけ返す
// （要求しなかった属性は本物の API でも返らない）。uploadedDate は AWAITING_UPLOAD では無い
const BUILD_UPLOAD_ATTRIBUTES = ['cfBundleShortVersionString', 'cfBundleVersion', 'createdDate', 'state', 'platform', 'uploadedDate']; // OpenAPI v4.6.1 の fields[buildUploads] の属性
const BUILD_UPLOAD_STATE_NAMES = ['AWAITING_UPLOAD', 'PROCESSING', 'FAILED', 'COMPLETE'];
function buildUploadResource(upload, fields) {
  const all = {
    cfBundleShortVersionString: upload.short, cfBundleVersion: upload.build, createdDate: upload.createdDate, uploadedDate: upload.uploadedDate,
    platform: 'IOS', state: { state: upload.state, errors: upload.errors ?? [], warnings: upload.warnings ?? [], infos: upload.infos ?? [] },
  };
  const attributes = {};
  for (const name of fields ?? BUILD_UPLOAD_ATTRIBUTES) if (all[name] !== undefined) attributes[name] = all[name];
  return { type: 'buildUploads', id: upload.id, attributes };
}

function localizationResource(loc) {
  return { type: 'appStoreVersionLocalizations', id: loc.id, attributes: { locale: loc.locale, whatsNew: loc.whatsNew } };
}

// 本物の API は include を付けた関係だけ data を返す（OpenAPI spec で relationships の data は必須ではない）
function itemResource(item, include) {
  const withVersion = (include ?? '').split(',').includes('appStoreVersion');
  return { type: 'reviewSubmissionItems', id: item.id, attributes: { state: item.state ?? 'READY_FOR_REVIEW' }, relationships: {
    ...(item.versionId && withVersion ? { appStoreVersion: { data: { type: 'appStoreVersions', id: item.versionId } } } : {}),
  } };
}

function submissionResource(submission, include) {
  const withVersion = (include ?? '').split(',').includes('appStoreVersionForReview');
  const versionId = submission.versionId ?? submission.items?.[0]?.versionId;
  return { type: 'reviewSubmissions', id: submission.id, attributes: {
    platform: 'IOS', state: submission.state, submittedDate: submission.submittedDate ?? null,
  }, relationships: {
    ...(versionId && withVersion ? { appStoreVersionForReview: { data: { type: 'appStoreVersions', id: versionId } } } : {}),
  } };
}

/** 状態を持つ App Store Connect API の偽物。写した操作は writes に残す */
function fakeAsc(initial) {
  const state = JSON.parse(JSON.stringify(initial));
  const writes = [];
  const reads = [];
  const counters = { version: 0, detail: 0, submission: 0, item: 0, localization: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : null;
    if (req.method !== 'GET') writes.push({ method: req.method, path: url.pathname, body });
    const send = (status, value) => {
      if (status === 204) { res.writeHead(status); res.end(); return; }
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const failure = state.failures?.[`${req.method} ${url.pathname}`];
    if (failure) return send(failure.status, failure.body);
    const version = (id) => state.versions.find((v) => v.id === id);
    const build = (id) => state.builds.find((b) => b.id === id);
    const submission = (id) => state.submissions.find((s) => s.id === id);

    if (req.method === 'GET' && url.pathname === '/v1/apps') {
      const prefix = url.searchParams.get('filter[bundleId]');
      return send(200, { data: state.apps.filter((a) => a.bundleId.startsWith(prefix)).map((a) => ({ type: 'apps', id: a.id, attributes: { bundleId: a.bundleId } })) });
    }
    let match = url.pathname.match(/^\/v1\/apps\/([^/]+)\/buildUploads$/);
    if (req.method === 'GET' && match) reads.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) });
    if (req.method === 'GET' && match && state.buildUploads) {
      const platform = url.searchParams.get('filter[platform]');
      const fields = url.searchParams.get('fields[buildUploads]')?.split(',');
      const unknownField = fields?.find((name) => !BUILD_UPLOAD_ATTRIBUTES.includes(name));
      if (unknownField) return send(400, { errors: [{ status: '400', code: 'PARAMETER_ERROR.INVALID', detail: 'unknown field' }] });
      // filter[state] はカンマ区切り（OpenAPI: style=form, explode=false）。列挙にない値は 400
      const wantedStates = url.searchParams.get('filter[state]')?.split(',');
      const badState = wantedStates?.find((name) => !BUILD_UPLOAD_STATE_NAMES.includes(name));
      if (badState) return send(400, { errors: [{ status: '400', code: 'PARAMETER_ERROR.INVALID', detail: 'unknown state' }] });
      // 本物の API と同じ順: filter → sort → limit。sort=-uploadedDate は uploadedDate が無いもの（AWAITING_UPLOAD）が先頭に並ぶ
      // （実データで確認）。raw: true は filter を通らず返る想定外の応答を作るための印
      const dateOf = (u) => (u.uploadedDate === undefined ? Infinity : Date.parse(u.uploadedDate) || 0);
      const uploads = state.buildUploads
        .filter((u) => u.appId === match[1] && (!platform || platform === 'IOS') && (!wantedStates || u.raw || wantedStates.includes(u.state)))
        .sort((a, b) => (dateOf(a) === dateOf(b) ? 0 : dateOf(b) > dateOf(a) ? 1 : -1))
        .slice(0, Number(url.searchParams.get('limit') ?? 50));
      return send(200, { data: uploads.map((u) => buildUploadResource(u, fields)), links: { self: 'x' } });
    }
    match = url.pathname.match(/^\/v1\/apps\/([^/]+)\/appStoreVersions$/);
    if (req.method === 'GET' && match) {
      return send(200, { data: state.versions.filter((v) => url.searchParams.get('filter[platform]') !== 'IOS' || v.platform !== 'MAC_OS').map(versionResource) });
    }
    match = url.pathname.match(/^\/v1\/apps\/([^/]+)\/reviewSubmissions$/);
    if (req.method === 'GET' && match) {
      const wanted = url.searchParams.get('filter[state]')?.split(',');
      const include = url.searchParams.get('include');
      return send(200, { data: state.submissions.filter((s) => !wanted || wanted.includes(s.state)).map((s) => submissionResource(s, include)) });
    }
    if (req.method === 'GET' && url.pathname === '/v1/builds') {
      let builds = state.builds.filter((b) => b.appId === url.searchParams.get('filter[app]'));
      if (url.searchParams.get('filter[version]')) builds = builds.filter((b) => b.version === url.searchParams.get('filter[version]'));
      if (url.searchParams.get('filter[processingState]')) builds = builds.filter((b) => b.processingState === url.searchParams.get('filter[processingState]'));
      builds = builds.slice().sort((a, b) => Date.parse(b.uploadedDate) - Date.parse(a.uploadedDate)).slice(0, Number(url.searchParams.get('limit') ?? 50));
      return send(200, { data: builds.map(buildResource) });
    }
    match = url.pathname.match(/^\/v1\/appStoreVersions\/([^/]+)\/build$/);
    if (req.method === 'GET' && match) {
      const found = build(version(match[1])?.buildId);
      return send(200, { data: found ? buildResource(found) : null });
    }
    match = url.pathname.match(/^\/v1\/appStoreVersions\/([^/]+)\/appStoreVersionLocalizations$/);
    if (req.method === 'GET' && match) return send(200, { data: (state.localizations[match[1]] ?? []).map(localizationResource) });
    match = url.pathname.match(/^\/v1\/appStoreVersions\/([^/]+)\/appStoreReviewDetail$/);
    if (req.method === 'GET' && match) {
      const detail = state.reviewDetails[match[1]];
      return detail ? send(200, { data: detailResource(detail) }) : send(404, { errors: [{ status: '404', code: 'NOT_FOUND', detail: 'No review detail' }] });
    }
    match = url.pathname.match(/^\/v1\/reviewSubmissions\/([^/]+)\/items$/);
    if (req.method === 'GET' && match) return send(200, { data: (submission(match[1])?.items ?? []).map((item) => itemResource(item, url.searchParams.get('include'))) });
    match = url.pathname.match(/^\/v1\/reviewSubmissions\/([^/]+)$/);
    if (req.method === 'GET' && match) return send(200, { data: submissionResource(submission(match[1])) });

    if (req.method === 'POST' && url.pathname === '/v1/appStoreVersions') {
      const attrs = body.data.attributes;
      const id = `v-new-${++counters.version}`;
      const created = { id, platform: attrs.platform, versionString: attrs.versionString, state: 'PREPARE_FOR_SUBMISSION', releaseType: attrs.releaseType, createdDate: '2026-12-11T01:00:00Z', buildId: null };
      const sourceLocalizations = state.versions.map((candidate) => state.localizations[candidate.id]).find((list) => list?.length) ?? [];
      const localeCounts = {};
      state.versions.unshift(created);
      state.localizations[id] = sourceLocalizations.length ? sourceLocalizations.map((loc) => {
        localeCounts[loc.locale] = (localeCounts[loc.locale] ?? 0) + 1;
        const suffix = localeCounts[loc.locale] === 1 ? '' : `-${localeCounts[loc.locale]}`;
        return { ...loc, id: `loc-${id}-${loc.locale}${suffix}` };
      }) : [{ id: `loc-${id}-ja`, locale: 'ja', whatsNew: '' }];
      return send(201, { data: versionResource(created) });
    }
    if (req.method === 'POST' && url.pathname === '/v1/appStoreReviewDetails') {
      const versionId = body.data.relationships.appStoreVersion.data.id;
      const id = `rd-new-${++counters.detail}`;
      state.reviewDetails[versionId] = { id, ...body.data.attributes };
      return send(201, { data: detailResource(state.reviewDetails[versionId]) });
    }
    match = url.pathname.match(/^\/v1\/appStoreReviewDetails\/([^/]+)$/);
    if (req.method === 'PATCH' && match) {
      for (const versionId of Object.keys(state.reviewDetails)) {
        if (state.reviewDetails[versionId].id === match[1]) Object.assign(state.reviewDetails[versionId], body.data.attributes);
      }
      return send(200, { data: detailResource({ id: match[1], ...body.data.attributes }) });
    }
    if (req.method === 'POST' && url.pathname === '/v1/appStoreVersionLocalizations') {
      const versionId = body.data.relationships.appStoreVersion.data.id;
      const id = `loc-new-${++counters.localization}`;
      const created = { id, locale: body.data.attributes.locale, whatsNew: body.data.attributes.whatsNew };
      state.localizations[versionId] = [...(state.localizations[versionId] ?? []), created];
      return send(201, { data: localizationResource(created) });
    }
    match = url.pathname.match(/^\/v1\/appStoreVersionLocalizations\/([^/]+)$/);
    if (req.method === 'PATCH' && match) {
      for (const list of Object.values(state.localizations)) {
        const loc = list.find((candidate) => candidate.id === match[1]);
        if (loc) Object.assign(loc, body.data.attributes);
      }
      return send(200, { data: localizationResource({ id: match[1], ...body.data.attributes }) });
    }
    match = url.pathname.match(/^\/v1\/appStoreVersions\/([^/]+)\/relationships\/build$/);
    if (req.method === 'PATCH' && match) {
      version(match[1]).buildId = body.data.id;
      return send(204);
    }
    if (req.method === 'POST' && url.pathname === '/v1/reviewSubmissions') {
      const id = `sub-new-${++counters.submission}`;
      state.submissions.push({ id, state: 'READY_FOR_REVIEW', submittedDate: null, items: [] });
      return send(201, { data: submissionResource(submission(id)) });
    }
    if (req.method === 'POST' && url.pathname === '/v1/reviewSubmissionItems') {
      const sub = submission(body.data.relationships.reviewSubmission.data.id);
      const item = { id: `item-new-${++counters.item}`, versionId: body.data.relationships.appStoreVersion.data.id };
      sub.items.push(item);
      return send(201, { data: itemResource(item) });
    }
    match = url.pathname.match(/^\/v1\/reviewSubmissions\/([^/]+)$/);
    if (req.method === 'PATCH' && match) {
      const sub = submission(match[1]);
      if (body.data.attributes.canceled) {
        sub.state = 'COMPLETE';
        for (const item of sub.items) {
          const v = version(item.versionId);
          if (v) v.state = 'DEVELOPER_REJECTED';
        }
      }
      if (body.data.attributes.submitted) {
        sub.state = 'WAITING_FOR_REVIEW';
        sub.submittedDate = '2026-12-11T02:00:00Z';
        for (const item of sub.items) {
          const v = version(item.versionId);
          if (v) v.state = 'WAITING_FOR_REVIEW';
        }
      }
      return send(200, { data: submissionResource(sub) });
    }
    return send(404, { errors: [{ status: '404', code: 'NOT_FOUND', detail: `No fake route for ${req.method} ${url.pathname}` }] });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, writes, reads, base: `http://127.0.0.1:${server.address().port}` })));
}

function runReview(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? '', ...env }, windowsHide: true });
    let log = '';
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    child.on('close', (code) => resolve({ code, log }));
  });
}

function completeDetail(id) {
  return {
    id, contactFirstName: 'Review', contactLastName: 'Contact', contactPhone: '+810000000000', contactEmail: 'review@example.com',
    demoAccountRequired: true, demoAccountName: 'review@example.com', demoAccountPassword: DEMO_PASSWORD, notes: '審査用',
  };
}

function targetVersion(state = 'PREPARE_FOR_SUBMISSION', buildId = null) {
  return { id: 'v-target', platform: 'IOS', versionString: PACKAGE_VERSION, state, createdDate: '2026-12-10T00:00:00Z', buildId };
}

function baseState() {
  return {
    failures: {},
    apps: [{ id: 'app-1', bundleId: 'dev.pleiad.app' }],
    builds: [
      { id: 'build-new', appId: 'app-1', version: '6995', processingState: 'VALID', expired: false, uploadedDate: '2026-12-11T00:00:00Z' },
      { id: 'build-old', appId: 'app-1', version: '6900', processingState: 'VALID', expired: false, uploadedDate: '2026-12-01T00:00:00Z' },
    ],
    versions: [
      { id: 'v-prev', platform: 'IOS', versionString: '0.2.0', state: 'READY_FOR_DISTRIBUTION', createdDate: '2026-11-01T00:00:00Z', buildId: 'build-old' },
    ],
    reviewDetails: { 'v-prev': completeDetail('rd-prev') },
    localizations: { 'v-prev': [{ id: 'loc-prev-ja', locale: 'ja', whatsNew: '前の版' }] },
    submissions: [],
  };
}

async function runCase(state, args, key) {
  const fake = await fakeAsc(state);
  const env = { ASC_KEY_ID: key.keyId, ASC_ISSUER_ID: key.issuerId, ASC_PRIVATE_KEY_BASE64: key.privateKeyBase64, ASC_API_BASE: fake.base };
  const result = await runReview(args, env);
  fake.server.close();
  return { result, fake };
}

export default async function (t) {
  // ===== ワークフローの形 =====
  const inputs = WORKFLOW.on.workflow_dispatch.inputs;
  t.ok('起動は workflow_dispatch だけ', Object.keys(WORKFLOW.on).join(',') === 'workflow_dispatch');
  t.ok('mode は status/submit の選択で既定 status', inputs.mode?.default === 'status' && inputs.mode?.type === 'choice'
    && JSON.stringify(inputs.mode.options) === JSON.stringify(['status', 'submit']), JSON.stringify(inputs.mode));
  t.ok('build と whats_new を入力に持つ', inputs.build?.type === 'string' && inputs.whats_new?.type === 'string');
  t.ok('whatsNew の上書きは明示の入力（既定 false）', inputs.whats_new_override?.type === 'boolean' && inputs.whats_new_override?.default === false, JSON.stringify(inputs));
  t.ok('API では効かない公開待ちの取り下げの入力は持たない', !('reject_pending_release' in inputs), JSON.stringify(inputs));
  t.ok('審査の取り下げは既定で無効', inputs.replace_review?.type === 'boolean' && inputs.replace_review.default === false);
  t.ok('実行中の処理を中止しない', WORKFLOW.concurrency?.['cancel-in-progress'] === false);
  t.ok('Environment release と読み取り権限だけ', WORKFLOW.jobs.review?.environment === 'release' && WORKFLOW.permissions?.contents === 'read');
  const steps = WORKFLOW.jobs.review.steps;
  const loose = steps.filter((s) => s.uses && !/@[0-9a-f]{40}$/.test(s.uses)).map((s) => s.uses);
  t.ok('アクションは commit の SHA で固定', loose.length === 0, JSON.stringify(loose));
  const check = steps.find((s) => s.name === 'Check inputs and secrets');
  t.ok('API キー 3 つの有無を名前だけで確かめる', ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_PRIVATE_KEY_BASE64'].every((k) => check?.env?.[k] === `\${{ secrets.${k} }}` && check.run.includes(k)));
  const run = steps.find((s) => s.name === 'Read or submit App Review');
  t.ok('asc-review.mjs の status/submit を呼び、whats_new はファイルにして渡す',
    /asc-review\.mjs status/.test(run?.run ?? '') && /asc-review\.mjs submit/.test(run?.run ?? '') && /--build "\$BUILD"/.test(run?.run ?? '') && /--whats-new-file "\$RUNNER_TEMP\/whats-new\.txt"/.test(run?.run ?? ''));
  t.ok('上書きは入力が true のときだけ args に足す',
    run?.run.includes('--whats-new-override') && run?.run.includes('[ "$WHATS_NEW_OVERRIDE" != "true" ]') && !run?.run.includes('--reject-pending-release'));
  t.ok('run の中に ${{ }} を書かない（値は env で渡す）', !steps.filter((s) => s.run).map((s) => s.run).join('\n').includes('${{'));

  // 提出ステップの引数だけを受け取り、審査スクリプトも外部サービスも呼ばない。
  const bash = findBash();
  if (!bash) t.skip('Git for Windows の bash が無い');
  else for (const consent of ['false', 'true']) {
    const script = `node() {
      if [ "$1" = "-p" ]; then echo test.app; else printf '%s\\n' "$@"; fi
    }
    ${run.run}`;
    const args = execFileSync(bash, ['-e', '-c', script], {
      encoding: 'utf8', windowsHide: true,
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? '', MODE: 'submit', BUILD: '6995', REPLACE_REVIEW: consent },
    }).trim().split(/\r?\n/);
    t.ok(`差し替え同意が ${consent} のときの提出引数`, args.includes('submit') && args.includes('6995')
      && args.includes('--replace-review') === (consent === 'true'), args.join(' '));
  }

  // ===== 偽の API =====
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const key = {
    keyId: 'ABCDE12345', issuerId: '00000000-0000-0000-0000-000000000000',
    privateKeyBase64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
  };
  const notesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-review-notes-'));
  const notesFile = path.join(notesDir, 'whats-new.txt');
  const notes = '・チャンネルと通話を直しました\n・ノートテイカーを入れました';
  fs.writeFileSync(notesFile, notes);
  const args = (extra = []) => ['submit', '--bundle-id', 'dev.pleiad.app', ...extra];
  const statusArgs = ['status', '--bundle-id', 'dev.pleiad.app'];
  const write = (fake, method, pathPart, predicate = () => true) => fake.writes.find((w) => w.method === method && w.path.includes(pathPart) && predicate(w));
  try {
    // status: 読むだけで、状態と有無を出し、デモアカウントの値は出さない
    {
      const state = baseState();
      state.versions.push(targetVersion('PREPARE_FOR_SUBMISSION', 'build-new'));
      state.reviewDetails['v-target'] = completeDetail('rd-target');
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '' }];
      const { result, fake } = await runCase(state, statusArgs, key);
      t.ok('status は版・ビルド・whatsNew・reviewDetail の有無を読むだけで出す',
        result.code === 0 && result.log.includes(`package.json version: ${PACKAGE_VERSION}`) && result.log.includes('whatsNew ja: empty')
          && result.log.includes('reviewDetail: complete') && result.log.includes('demo account: required yes; configured yes')
          && fake.writes.length === 0, JSON.stringify(result));
      t.ok('status はデモアカウントの値を出さない', !result.log.includes(DEMO_PASSWORD) && !result.log.includes('review@example.com'));
    }

    // status + buildUploads: Xcode でアップロードしたのに builds に出ない（処理中・失敗）を、状態と番号だけで出す
    {
      const state = baseState();
      state.buildUploads = [
        { id: 'bu-secret-id-1', appId: 'app-1', build: '8889', short: '0.2.1', state: 'PROCESSING', createdDate: '2026-12-17T03:02:00Z', uploadedDate: '2026-12-17T03:03:00Z' },
        { id: 'bu-secret-id-2', appId: 'app-1', build: '8888', short: '0.2.1', state: 'FAILED', createdDate: '2026-12-16T01:00:00Z', uploadedDate: '2026-12-16T01:01:00Z',
          errors: [{ code: 'STATE_ERROR.VALIDATION_ERROR.90062', description: 'RAW-ERROR-TEXT ITMS-90062: This bundle is invalid and ITMS-90063 too.' }],
          warnings: [{ code: 'STATE_WARNING.W1', description: 'RAW-WARNING-TEXT' }] },
        { id: 'bu-secret-id-3', appId: 'app-1', build: '6995', short: '0.2.0', state: 'COMPLETE', createdDate: '2026-12-11T00:00:00Z', uploadedDate: '2026-12-11T00:01:00Z' },
        { id: 'bu-other-app', appId: 'app-2', build: '1', short: '9.9.9', state: 'FAILED', createdDate: '2026-12-17T04:00:00Z', uploadedDate: '2026-12-17T04:00:00Z' },
      ];
      const { result, fake } = await runCase(state, statusArgs, key);
      const query = fake.reads.find((r) => r.path === '/v1/apps/app-1/buildUploads')?.params ?? {};
      t.ok('status は buildUploads を IOS・新しい順・件数つきで読む（読むだけ）',
        result.code === 0 && query['filter[platform]'] === 'IOS' && query.sort === '-uploadedDate' && query.limit === '5'
          && query['fields[buildUploads]']?.split(',').includes('state') && fake.writes.length === 0, JSON.stringify({ query, result }));
      t.ok('送信済みの状態（COMPLETE・PROCESSING・FAILED）だけをカンマ区切りの filter[state] で要求し、AWAITING_UPLOAD は要求しない',
        query['filter[state]'] === 'COMPLETE,PROCESSING,FAILED' && result.log.includes('Recent sent build uploads (excluding AWAITING_UPLOAD):'), JSON.stringify(query));
      t.ok('処理中のビルド 8889 と失敗のビルド 8888 を状態つきで出す',
        /- 8889 \(version 0\.2\.1\): PROCESSING; uploaded 2026-12-17T03:03:00Z; errors: none; warnings: none/.test(result.log)
          && /- 8888 \(version 0\.2\.1\): FAILED;.*errors: STATE_ERROR\.VALIDATION_ERROR\.90062, ITMS-90062, ITMS-90063; warnings: STATE_WARNING\.W1/.test(result.log)
          && /- 6995 \(version 0\.2\.0\): COMPLETE/.test(result.log) && result.log.indexOf('8889 (version') < result.log.indexOf('8888 (version'), result.log);
      t.ok('従来の表示（Recent builds・Target version）は残る', result.log.includes('Recent builds:') && result.log.includes('Target version') && result.log.includes('package.json version:'));
      t.ok('Apple の説明文・アップロードの識別子・ほかの app の分は出さない',
        !result.log.includes('RAW-ERROR-TEXT') && !result.log.includes('RAW-WARNING-TEXT') && !result.log.includes('bu-secret-id') && !result.log.includes('bu-other-app')
          && !result.log.includes('9.9.9') && !result.log.includes('This bundle is invalid'), result.log);
    }

    // buildUploads の値が想定外の形でも、決められた形に合う値だけ出す
    {
      const state = baseState();
      state.buildUploads = [
        { id: 'bu-1', appId: 'app-1', build: '8890 secret', short: '1 2', state: 'WEIRD_STATE', raw: true, createdDate: 'not a date', uploadedDate: 'x',
          errors: [{ code: 'bad code with spaces and secret words', description: 'no number here' }, { code: 'ok.CODE_1' }, { description: 'ITMS-9' }, null, 'text'],
          warnings: 'not-an-array' },
      ];
      const { result } = await runCase(state, statusArgs, key);
      t.ok('形に合わない値は ? / UNKNOWN / unknown にし、合わない code と文は出さない',
        result.code === 0 && result.log.includes('- ? (version ?): UNKNOWN; uploaded unknown; errors: ok.CODE_1 (+4 without a code); warnings: unreadable')
          && !result.log.includes('secret') && !result.log.includes('spaces'), result.log);
    }

    // 日時が無いものは日時を作らず unknown。説明しかないエラーは none と言わず、本文は出さない
    {
      const state = baseState();
      state.buildUploads = [
        // 日時なしは送信済みの状態でも uploaded unknown（createdDate で代用しない）。AWAITING_UPLOAD は API の filter で除かれる
        { id: 'bu-nodate', appId: 'app-1', build: '8890', short: '0.2.1', state: 'PROCESSING', createdDate: '2026-12-17T03:10:00Z' },
        { id: 'bu-await', appId: 'app-1', build: '8891', short: '0.2.1', state: 'AWAITING_UPLOAD', createdDate: '2026-12-17T03:11:00Z' },
        { id: 'bu-desc', appId: 'app-1', build: '8887', short: '0.2.1', state: 'FAILED', uploadedDate: '2026-12-15T01:01:00Z',
          errors: [{ description: 'RAW-DESC-ONLY something went wrong' }], warnings: [{ description: 'RAW-WARN-ONLY' }, { description: 'RAW-WARN-ITMS ITMS-90725 more' }] },
        { id: 'bu-mixed', appId: 'app-1', build: '8886', short: '0.2.1', state: 'FAILED', uploadedDate: '2026-12-14T01:01:00Z',
          errors: [{ code: 'STATE_ERROR.X', description: 'a' }, { description: 'RAW-MIXED-ONLY' }] },
        { id: 'bu-empty', appId: 'app-1', build: '8885', short: '0.2.1', state: 'PROCESSING', uploadedDate: '2026-12-13T01:01:00Z', errors: [], warnings: [] },
      ];
      const { result, fake } = await runCase(state, statusArgs, key);
      const fields = (fake.reads.find((r) => r.path === '/v1/apps/app-1/buildUploads')?.params['fields[buildUploads]'] ?? '').split(',');
      const needed = ['cfBundleVersion', 'cfBundleShortVersionString', 'state', 'uploadedDate'];
      t.ok('表示に要る属性は fields で全部要求し、使わない createdDate は要求しない（偽の API は要求した属性しか返さない）',
        needed.every((name) => fields.includes(name)) && !fields.includes('createdDate'), fields.join(','));
      t.ok('日時のない送信済み（PROCESSING）は uploaded unknown（createdDate で代用しない）',
        /- 8890 \(version 0\.2\.1\): PROCESSING; uploaded unknown; errors: none; warnings: none/.test(result.log) && !result.log.includes('2026-12-17T03:10'), result.log);
      t.ok('AWAITING_UPLOAD（8891）は送信済みの一覧に出さない', !result.log.includes('8891') && !result.log.includes(': AWAITING_UPLOAD;') && !result.log.includes('2026-12-17T03:11'), result.log);
      t.ok('説明しかないエラー・警告は none と言わず codes unavailable、説明に ITMS 番号があればそれは出す',
        /- 8887 \(version 0\.2\.1\): FAILED; uploaded 2026-12-15T01:01:00Z; errors: codes unavailable \(1 item without a code\); warnings: ITMS-90725 \(\+1 without a code\)/.test(result.log), result.log);
      t.ok('番号の取れた項目と取れない項目が混ざれば、取れた番号と取れなかった件数を出す',
        /- 8886 .*errors: STATE_ERROR\.X \(\+1 without a code\); warnings: none/.test(result.log), result.log);
      t.ok('項目が本当に無いときだけ none', /- 8885 .*PROCESSING; .*errors: none; warnings: none/.test(result.log));
      t.ok('説明の本文は出さない', !/RAW-/.test(result.log) && !result.log.includes('something went wrong'), result.log);
    }

    // 実データの再現: 日時のない未送信（AWAITING_UPLOAD）が先頭に 5 件以上並ぶ（sort=-uploadedDate は日時なしを先頭に置く）。
    // 絞らずに limit=5 だけ掛けると未送信で埋まり、送信済みの 8889 が見えない。filter は limit の前に効かせる
    {
      const state = baseState();
      const waiting = [1, 5080, 2807, 2791, 2565, 2500].map((n, i) => ({ id: `bu-wait-${i}`, appId: 'app-1', build: String(n), short: '0.2.1', state: 'AWAITING_UPLOAD', createdDate: `2026-12-1${i}T00:00:00Z` }));
      const sent = [
        { id: 'bu-s1', appId: 'app-1', build: '8889', short: '0.2.1', state: 'COMPLETE', uploadedDate: '2026-12-17T03:03:00Z' },
        { id: 'bu-s2', appId: 'app-1', build: '8888', short: '0.2.1', state: 'FAILED', uploadedDate: '2026-12-16T01:01:00Z', errors: [{ code: 'STATE_ERROR.E1' }] },
        { id: 'bu-s3', appId: 'app-1', build: '8887', short: '0.2.1', state: 'PROCESSING', uploadedDate: '2026-12-15T01:01:00Z' },
        { id: 'bu-s4', appId: 'app-1', build: '8886', short: '0.2.1', state: 'COMPLETE', uploadedDate: '2026-12-14T01:01:00Z' },
        { id: 'bu-s5', appId: 'app-1', build: '8885', short: '0.2.1', state: 'COMPLETE', uploadedDate: '2026-12-13T01:01:00Z' },
        { id: 'bu-s6', appId: 'app-1', build: '8884', short: '0.2.1', state: 'COMPLETE', uploadedDate: '2026-12-12T01:01:00Z' },
      ];
      state.buildUploads = [...waiting, ...sent];
      // 対照: 偽の API が絞らない問い合わせでは、上位 5 件が全部未送信になる（再現できていることの確認）
      const fake = await fakeAsc(state);
      const unfiltered = await (await fetch(`${fake.base}/v1/apps/app-1/buildUploads?filter[platform]=IOS&sort=-uploadedDate&limit=5`)).json();
      const filtered = await (await fetch(`${fake.base}/v1/apps/app-1/buildUploads?filter[platform]=IOS&filter[state]=COMPLETE,PROCESSING,FAILED&sort=-uploadedDate&limit=5`)).json();
      fake.server.close();
      t.ok('（再現）絞らなければ上位 5 件は全部 AWAITING_UPLOAD、絞れば送信済みの新しい順 5 件（filter の後に limit）',
        unfiltered.data.length === 5 && unfiltered.data.every((u) => u.attributes.state.state === 'AWAITING_UPLOAD')
          && filtered.data.map((u) => u.attributes.cfBundleVersion).join() === '8889,8888,8887,8886,8885');
      const { result } = await runCase(state, statusArgs, key);
      const section = result.log.split('Recent sent build uploads')[1]?.split('Target version')[0] ?? '';
      t.ok('status は未送信が 5 件以上先行していても、送信済みの 8889・8888・8887 を出し、未送信の番号は出さない',
        result.code === 0 && /- 8889 .*COMPLETE; uploaded 2026-12-17T03:03:00Z/.test(section) && /- 8888 .*FAILED;.*errors: STATE_ERROR\.E1/.test(section)
          && /- 8887 .*PROCESSING/.test(section) && /- 8885 /.test(section) && !section.includes('8884')
          && !section.includes(': AWAITING_UPLOAD;') && !/- (1|5080|2807|2791|2565|2500) \(/.test(section), result.log);
    }

    // 偽の API は OpenAPI にない属性の要求を 400 にする: 400 でも status は成功し分類だけ出す
    {
      const state = baseState();
      state.buildUploads = [{ id: 'bu-1', appId: 'app-1', build: '1', short: '1', state: 'COMPLETE' }];
      const fake = await fakeAsc(state);
      const res = await fetch(`${fake.base}/v1/apps/app-1/buildUploads?fields[buildUploads]=notAField`);
      fake.server.close();
      t.ok('偽の API は OpenAPI の属性にない fields を 400 で返す', res.status === 400);
    }

    // buildUploads が空・読めない・拒否されても、status は従来どおり成功し、理由は分類だけ出す
    for (const [name, buildUploads, failures, expected] of [
      ['空', [], {}, '  (none)'],
      ['500', [], { 'GET /v1/apps/app-1/buildUploads': { status: 500, body: { errors: [{ status: '500', code: 'UNEXPECTED_ERROR', detail: 'RAW-SERVER-DETAIL' }] } } }, '(unavailable: HTTP 500)'],
      ['403', [], { 'GET /v1/apps/app-1/buildUploads': { status: 403, body: { errors: [{ status: '403', code: 'FORBIDDEN_ERROR', detail: 'RAW-FORBIDDEN-DETAIL' }] } } }, '(unavailable: HTTP 403)'],
      ['400', [], { 'GET /v1/apps/app-1/buildUploads': { status: 400, body: { errors: [{ status: '400', code: 'PARAMETER_ERROR.INVALID', detail: 'RAW-BAD-REQUEST-DETAIL' }] } } }, '(unavailable: HTTP 400)'],
      ['形が違う', [], { 'GET /v1/apps/app-1/buildUploads': { status: 200, body: { data: 'RAW-NOT-AN-ARRAY' } } }, '(unavailable: unreadable response)'],
      ['route が無い（404）', undefined, {}, '(unavailable: HTTP 404)'],
    ]) {
      const state = baseState();
      if (buildUploads) state.buildUploads = buildUploads;
      state.failures = failures;
      state.versions.push(targetVersion('PREPARE_FOR_SUBMISSION', 'build-new'));
      state.reviewDetails['v-target'] = completeDetail('rd-target');
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '' }];
      const { result, fake } = await runCase(state, statusArgs, key);
      const section = result.log.split('Recent sent build uploads')[1]?.split('Target version')[0] ?? '';
      t.ok(`buildUploads が ${name} でも status は成功し、後ろの表示を続ける`,
        result.code === 0 && section.includes(expected) && result.log.includes('Recent builds:') && result.log.includes('reviewDetail: complete')
          && result.log.includes('  - 6995 (VALID)') && fake.writes.length === 0 && !/RAW-/.test(result.log), result.log);
    }

    // submit は buildUploads を読まない（権限・経路は変えない）
    {
      // 偽物が buildUploads を返せる状態にし、読まれた記録は応答の有無に関わらず残るので、誤って GET すれば検出できる
      const { result, fake } = await runCase({ ...baseState(), buildUploads: [] }, args(['--whats-new-file', notesFile]), key);
      t.ok('submit は buildUploads を読まない', result.code === 0 && !fake.reads.some((r) => r.path.endsWith('/buildUploads')), JSON.stringify(result));
      const control = await runCase({ ...baseState(), buildUploads: [] }, statusArgs, key);
      t.ok('（対照）同じ偽物で status は buildUploads を読んだと記録される', control.fake.reads.some((r) => r.path === '/v1/apps/app-1/buildUploads'));
    }

    // 版が無い: 作り、reviewDetail を写し、whatsNew を入れ、ビルドを付けて出す
    {
      const { result, fake } = await runCase(baseState(), args(['--whats-new-file', notesFile]), key);
      const create = write(fake, 'POST', '/v1/appStoreVersions', (w) => w.path === '/v1/appStoreVersions');
      const detail = write(fake, 'POST', '/v1/appStoreReviewDetails');
      const locPatch = write(fake, 'PATCH', '/v1/appStoreVersionLocalizations/loc-v-new-1-ja');
      const attach = write(fake, 'PATCH', '/relationships/build');
      const submission = write(fake, 'POST', '/v1/reviewSubmissions', (w) => w.path === '/v1/reviewSubmissions');
      const item = write(fake, 'POST', '/v1/reviewSubmissionItems');
      const submitPatch = fake.writes.find((w) => w.method === 'PATCH' && w.path.startsWith('/v1/reviewSubmissions/sub-new-') && w.body?.data?.attributes?.submitted === true);
      t.ok('版がなければ手動公開で作り、審査に出す',
        result.code === 0 && create?.body?.data?.attributes?.versionString === PACKAGE_VERSION && create?.body?.data?.attributes?.releaseType === 'MANUAL'
          && submission && item && submitPatch, JSON.stringify(result));
      t.ok('前の版の reviewDetail を写す（デモアカウント込み。値はログに出さない）',
        detail?.body?.data?.attributes?.demoAccountRequired === true && detail?.body?.data?.attributes?.demoAccountPassword === DEMO_PASSWORD
          && !result.log.includes(DEMO_PASSWORD));
      t.ok('前の版から写った ja の whatsNew は入力の文に置き換える', locPatch?.body?.data?.attributes?.whatsNew === notes);
      t.ok('既定では処理済みの最新ビルドを付ける', attach?.body?.data?.id === 'build-new');
    }

    // 新しい版に前の版の文が写っている: 作ったかどうかに関わらず入力の文にし、入力が無ければ止まる
    {
      for (const existing of [false, true]) {
        const state = baseState();
        if (existing) {
          state.versions.push(targetVersion('PREPARE_FOR_SUBMISSION', null));
          state.reviewDetails['v-target'] = completeDetail('rd-target');
          state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '前の版' }];
          state.localizations['v-prev'].push({ id: 'prev-en', locale: 'en-US', whatsNew: 'Maintenance' });
          state.localizations['v-target'].push({ id: 'target-en', locale: 'en-US', whatsNew: 'Maintenance' });
        }
        const { result, fake } = await runCase(state, args(['--whats-new-file', notesFile]), key);
        const locPatch = write(fake, 'PATCH', `/v1/appStoreVersionLocalizations/${existing ? 'loc-target-ja' : 'loc-v-new-1-ja'}`);
        if (existing) t.ok('前版と同じ英語の更新情報は保持する', !write(fake, 'PATCH', '/v1/appStoreVersionLocalizations/target-en'));
        t.ok(`${existing ? '既存の' : '新しく作った'}版に前の版と同じ whatsNew だけなら入力の文にする`,
          result.code === 0 && locPatch?.body?.data?.attributes?.whatsNew === notes, JSON.stringify(result));
      }
      const state = baseState();
      state.versions.push(targetVersion('PREPARE_FOR_SUBMISSION', null));
      state.reviewDetails['v-target'] = completeDetail('rd-target');
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '前の版' }];
      const { result, fake } = await runCase(state, args(), key);
      t.ok('前の版と同じ whatsNew だけなら入力なしでは提出前に止まる',
        result.code === 1 && result.log.includes('whatsNew is empty or missing for ja') && fake.writes.length === 0, JSON.stringify(result));
    }

    // 公開済み: 版上げが要ると出し、何も書かない
    {
      const state = baseState();
      state.versions.push(targetVersion('READY_FOR_DISTRIBUTION', 'build-new'));
      const { result, fake } = await runCase(state, args(['--whats-new-file', notesFile]), key);
      t.ok('公開済みの版は package.json の version を上げるよう出して止まる',
        result.code === 1 && result.log.includes('Increase mobile/package.json version') && fake.writes.length === 0, JSON.stringify(result));
    }

    // 承認済みで公開待ち: API では取り下げられないので、画面で「リリースをキャンセル」する手順を出して止まる
    {
      const state = baseState();
      state.versions.push(targetVersion('PENDING_DEVELOPER_RELEASE', 'build-old'));
      const { result, fake } = await runCase(state, args(['--whats-new-file', notesFile]), key);
      t.ok('承認済みで公開待ちの版は出し直さず、画面で取り下げてから submit をやり直すよう出して止まる',
        result.code === 1 && result.log.includes('PENDING_DEVELOPER_RELEASE') && result.log.includes('Cancel Release')
          && result.log.includes('run submit again') && fake.writes.length === 0, JSON.stringify(result));
    }

    // Apple の公開待ち: 出し直さずに止まる
    {
      const state = baseState();
      state.versions.push(targetVersion('PENDING_APPLE_RELEASE', 'build-old'));
      const { result, fake } = await runCase(state, args(['--whats-new-file', notesFile]), key);
      t.ok('Apple の公開待ち（PENDING_APPLE_RELEASE）は出し直さずに止まる',
        result.code === 1 && result.log.includes('PENDING_APPLE_RELEASE') && fake.writes.length === 0, JSON.stringify(result));
    }

    // whatsNew の上書き: 既にある ja も入力の文にする
    {
      const state = baseState();
      state.versions.push(targetVersion('PREPARE_FOR_SUBMISSION', 'build-new'));
      state.reviewDetails['v-target'] = completeDetail('rd-target');
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '古い文' }];
      const { result, fake } = await runCase(state, args(['--whats-new-file', notesFile, '--whats-new-override']), key);
      const locPatch = write(fake, 'PATCH', '/v1/appStoreVersionLocalizations/loc-target-ja');
      t.ok('whats_new_override は既にある ja の whatsNew も上書きする',
        result.code === 0 && locPatch?.body?.data?.attributes?.whatsNew === notes, JSON.stringify(result));
    }

    // whatsNew の上書きに入力の文が無い: 止まる
    {
      const state = baseState();
      state.versions.push(targetVersion('PREPARE_FOR_SUBMISSION', 'build-new'));
      const { result, fake } = await runCase(state, args(['--whats-new-override']), key);
      t.ok('whats_new_override に入力の文が無ければ止まる',
        result.code === 1 && result.log.includes('--whats-new-override needs --whats-new-file') && fake.writes.length === 0, JSON.stringify(result));
    }

    // 同じビルドで審査待ち: 文が違えば取り下げて入れ直して同じビルドで出し、同じなら何もしない
    {
      const state = baseState();
      state.versions.push(targetVersion('WAITING_FOR_REVIEW', 'build-new'));
      state.reviewDetails['v-target'] = completeDetail('rd-target');
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: 'いま審査に出ている文' }];
      state.submissions.push({ id: 'sub-current', state: 'WAITING_FOR_REVIEW', submittedDate: '2026-12-10T01:00:00Z', items: [{ id: 'item-current', versionId: 'v-target' }] });
      const { result, fake } = await runCase(state, args(['--replace-review', '--build', '6995', '--whats-new-file', notesFile, '--whats-new-override']), key);
      const index = (predicate) => fake.writes.findIndex(predicate);
      const cancelAt = index((w) => w.path === '/v1/reviewSubmissions/sub-current' && w.body?.data?.attributes?.canceled === true);
      const locPatchAt = index((w) => w.path === '/v1/appStoreVersionLocalizations/loc-target-ja' && w.body?.data?.attributes?.whatsNew === notes);
      const submitAt = index((w) => w.method === 'PATCH' && w.path.startsWith('/v1/reviewSubmissions/sub-new-') && w.body?.data?.attributes?.submitted === true);
      t.ok('同じビルドの審査待ちでも文が違えば取り下げ、文を入れて同じビルドで出し直す',
        result.code === 0 && cancelAt >= 0 && locPatchAt > cancelAt && submitAt > locPatchAt, JSON.stringify(result));

      const same = baseState();
      same.versions.push(targetVersion('WAITING_FOR_REVIEW', 'build-new'));
      same.reviewDetails['v-target'] = completeDetail('rd-target');
      same.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: notes }];
      same.submissions.push({ id: 'sub-current', state: 'WAITING_FOR_REVIEW', submittedDate: '2026-12-10T01:00:00Z', items: [{ id: 'item-current', versionId: 'v-target' }] });
      const sameRun = await runCase(same, args(['--replace-review', '--build', '6995', '--whats-new-file', notesFile, '--whats-new-override']), key);
      t.ok('同じビルドの審査待ちで文も同じなら nothing to submit で抜ける',
        sameRun.result.code === 0 && sameRun.result.log.includes('nothing to submit') && sameRun.fake.writes.length === 0, JSON.stringify(sameRun.result));
    }

    for (const [label, options, incomplete] of [
      ['同意なし', ['--build', '6995']],
      ['番号なし', ['--replace-review']],
      ['前の版でデモ情報を補えない', ['--build', '6995', '--replace-review'], true],
    ]) {
      const state = baseState();
      state.versions.push(targetVersion('IN_REVIEW', 'build-old'));
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '更新' }];
      state.submissions.push({ id: 'sub-old', state: 'IN_REVIEW', items: [{ id: 'item-old', versionId: 'v-target' }] });
      if (incomplete) {
        state.reviewDetails['v-target'] = { ...completeDetail('rd-target'), demoAccountPassword: '' };
        state.reviewDetails['v-prev'] = { ...completeDetail('rd-prev'), demoAccountRequired: false, demoAccountPassword: '' };
      }
      const { result, fake } = await runCase(state, args(options), key);
      t.ok(label + 'なら審査を取り下げず止まる', result.code === 1 && fake.writes.length === 0
        && (incomplete ? result.log.includes('cannot fill: demoAccountPassword') : result.log.includes('--replace-review')), JSON.stringify(result));
    }

    // 古いビルドで審査待ち: 取り下げてから新しいビルドに付け替えて出し直す
    {
      const state = baseState();
      state.versions.push(targetVersion('WAITING_FOR_REVIEW', 'build-old'));
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '' }];
      state.submissions.push({ id: 'sub-old', state: 'WAITING_FOR_REVIEW', submittedDate: '2026-12-10T01:00:00Z', items: [{ id: 'item-old', versionId: 'v-target' }] });
      const { result, fake } = await runCase(state, args(['--replace-review', '--build', '6995', '--whats-new-file', notesFile]), key);
      const index = (predicate) => fake.writes.findIndex(predicate);
      const cancelAt = index((w) => w.path === '/v1/reviewSubmissions/sub-old' && w.body?.data?.attributes?.canceled === true);
      const attachAt = index((w) => w.path === '/v1/appStoreVersions/v-target/relationships/build' && w.body?.data?.id === 'build-new');
      const submitAt = index((w) => w.method === 'PATCH' && w.path.startsWith('/v1/reviewSubmissions/sub-new-') && w.body?.data?.attributes?.submitted === true);
      t.ok('古いビルドの審査待ちは取り下げ、新しいビルドに付け替えて出し直す',
        result.code === 0 && cancelAt >= 0 && attachAt > cancelAt && submitAt > attachAt, JSON.stringify(result));
    }

    // 審査待ちで出し直しに要る whatsNew が無い: 取り下げる前に止まる
    {
      const state = baseState();
      state.versions.push(targetVersion('WAITING_FOR_REVIEW', 'build-old'));
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '' }];
      state.submissions.push({ id: 'sub-old', state: 'WAITING_FOR_REVIEW', submittedDate: '2026-12-10T01:00:00Z', items: [{ id: 'item-old', versionId: 'v-target' }] });
      const { result, fake } = await runCase(state, args(['--replace-review', '--build', '6995']), key);
      t.ok('出し直しに要るものが足りなければ、審査待ちの提出を取り下げずに止まる',
        result.code === 1 && result.log.includes('whatsNew is empty or missing for ja') && fake.writes.length === 0, JSON.stringify(result));
    }

    // whatsNew が空で入力も無い: 止まり、書かない
    {
      const state = baseState();
      state.versions.push(targetVersion('PREPARE_FOR_SUBMISSION', null));
      state.reviewDetails['v-target'] = completeDetail('rd-target');
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: '' }];
      const { result, fake } = await runCase(state, args(), key);
      t.ok('whatsNew が空で入力も無ければ止まる',
        result.code === 1 && result.log.includes('whatsNew is empty or missing for ja') && fake.writes.length === 0, JSON.stringify(result));
    }

    // reviewDetail が欠けている: 足りない項目だけ前の版から写す
    {
      const state = baseState();
      state.versions.push(targetVersion('PREPARE_FOR_SUBMISSION', null));
      state.reviewDetails['v-target'] = { ...completeDetail('rd-target'), demoAccountName: '', demoAccountPassword: '' };
      state.localizations['v-target'] = [{ id: 'loc-target-ja', locale: 'ja', whatsNew: 'もうある' }];
      const { result, fake } = await runCase(state, args(), key);
      const patch = write(fake, 'PATCH', '/v1/appStoreReviewDetails/rd-target');
      t.ok('欠けている reviewDetail は前の版から足りない項目だけ写す',
        result.code === 0 && patch?.body?.data?.attributes?.demoAccountName === 'review@example.com'
          && patch?.body?.data?.attributes?.demoAccountPassword === DEMO_PASSWORD && patch?.body?.data?.attributes?.contactFirstName === undefined
          && !result.log.includes(DEMO_PASSWORD), JSON.stringify(result));
    }

    // reviewDetail を写せない: 足りない項目を出して止まり、作らない
    {
      const state = baseState();
      state.reviewDetails['v-prev'] = { ...completeDetail('rd-prev'), demoAccountPassword: '' };
      const { result, fake } = await runCase(state, args(['--whats-new-file', notesFile]), key);
      t.ok('写せる reviewDetail が無ければ足りない項目を出して止まる',
        result.code === 1 && result.log.includes('no previous version has complete review detail') && result.log.includes('contactEmail')
          && fake.writes.length === 0, JSON.stringify(result));
    }

    // API の失敗: Apple の errors の code/detail を出す
    {
      const state = baseState();
      state.failures['POST /v1/appStoreVersions'] = { status: 422, body: { errors: [{ status: '422', code: 'ENTITY_ERROR.ATTRIBUTE', detail: 'versionString is invalid' }] } };
      const { result } = await runCase(state, args(['--whats-new-file', notesFile]), key);
      t.ok('API の失敗は Apple の code/detail を出して止まる',
        result.code === 1 && result.log.includes('code=ENTITY_ERROR.ATTRIBUTE') && result.log.includes('versionString is invalid'), JSON.stringify(result));
    }
  } finally {
    fs.rmSync(notesDir, { recursive: true, force: true });
  }
}
