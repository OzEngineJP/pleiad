#!/usr/bin/env node
// App Store の審査の状態を読み、mobile/package.json の版を App Store Connect API で審査に出す。
// 依存なし（Node の組み込みだけ）。JWT と送信は asc-api.mjs を使う。秘密とデモアカウントの値はログに出さない。
//
//   node mobile/scripts/asc-review.mjs status --bundle-id dev.pleiad.app
//   node mobile/scripts/asc-review.mjs submit --bundle-id dev.pleiad.app [--build 6995] [--whats-new-file <本文のファイル>]
//     [--whats-new-override]
//   --whats-new-override: ja の「新機能」を --whats-new-file の文で上書きする（今までは空のときだけ入れた）。
//
// status は直近の送信済み（COMPLETE・PROCESSING・FAILED）のビルドのアップロード（GET /v1/apps/{id}/buildUploads）も、番号・状態・エラー番号（code と ITMS-NNNNN）だけ出す。
// 読めなくても status は止めず、理由は HTTP の番号か分類だけ出す。
// 環境変数: ASC_KEY_ID・ASC_ISSUER_ID・ASC_PRIVATE_KEY_BASE64（.p8 の Base64）。ASC_API_BASE は試験の偽物用。
// 終了コード: 0 = 読めた・出せた、1 = 状態が進められない・認証できない・入力の誤り。submit は審査に出すだけで公開はしない。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BASE,
  ascErrorSummary,
  ascHttpError,
  ascToken,
  ascUnreachableError,
  readAscCredentials,
  sendAsc,
  validateAscApiBase,
} from './asc-api.mjs';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WHATS_NEW_LIMIT = 4000;
const CANCEL_POLL_MS = 2_000;
const CANCEL_TIMEOUT_MS = 120_000;
const CONTACT_FIELDS = ['contactFirstName', 'contactLastName', 'contactPhone', 'contactEmail'];
const DEMO_FIELDS = ['demoAccountName', 'demoAccountPassword'];
const LIVE_STATES = new Set(['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE', 'PREORDER_READY_FOR_SALE', 'REPLACED_WITH_NEW_VERSION', 'REMOVED_FROM_SALE', 'DEVELOPER_REMOVED_FROM_SALE']);
const APPROVED_STATES = new Set(['ACCEPTED', 'PENDING_DEVELOPER_RELEASE', 'PENDING_APPLE_RELEASE', 'PROCESSING_FOR_DISTRIBUTION', 'PROCESSING_FOR_APP_STORE']);
const REVIEWING_STATES = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW']);
const EDITABLE_STATES = new Set(['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'REJECTED', 'DEVELOPER_REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;
const sameText = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();
const chars = (value) => [...value].length;

function fail(message) {
  console.log(`::error::${message} (docs/ios.md)`);
  process.exit(1);
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] ?? '' : '';
}

function query(params) {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) q.set(key, String(value));
  }
  const text = q.toString();
  return text ? `?${text}` : '';
}

async function call(ctx, method, pathAndQuery, body, { allow404 = false } = {}) {
  const r = await sendAsc(method, ctx.base, ctx.token, pathAndQuery, body);
  if (r.unreachable) fail(ascUnreachableError(r.error));
  if (allow404 && r.status === 404) return null;
  if (r.status === 401 || r.status === 403) {
    const detail = ascErrorSummary(r.json);
    fail(`App Store Connect API refused the key (HTTP ${r.status}). Check ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_BASE64 and the key's role${detail ? `; ${detail}` : ''}`);
  }
  if (!r.ok) fail(ascHttpError(pathAndQuery, r));
  return r.json;
}

function readPackageVersion() {
  let version = '';
  try { version = JSON.parse(fs.readFileSync(path.join(MOBILE, 'package.json'), 'utf8')).version ?? ''; } catch { /* 下で止める */ }
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(version)) fail('mobile/package.json has no valid version');
  return version;
}

function readWhatsNew(file) {
  if (!file) return '';
  let text = '';
  try { text = fs.readFileSync(file, 'utf8').trim(); } catch { fail(`--whats-new-file could not be read: ${file}`); }
  if (!text) return '';
  if (chars(text) > WHATS_NEW_LIMIT) fail(`whatsNew is too long (${chars(text)} characters; App Store allows ${WHATS_NEW_LIMIT})`);
  return text;
}

function stateOf(version) {
  return version?.attributes?.appVersionState ?? version?.attributes?.appStoreState ?? 'UNKNOWN';
}

function stateText(version) {
  const current = version?.attributes?.appVersionState;
  const legacy = version?.attributes?.appStoreState;
  if (current && legacy && current !== legacy) return `${current} (appStoreState ${legacy})`;
  return stateOf(version);
}

function buildText(build) {
  if (!build) return 'none';
  const attrs = build.attributes ?? {};
  return `${attrs.version ?? '?'} (${attrs.processingState ?? 'unknown'}${attrs.expired ? ', expired' : ''})`;
}

function byNewestVersion(a, b) {
  return (Date.parse(b.attributes?.createdDate ?? '') || 0) - (Date.parse(a.attributes?.createdDate ?? '') || 0);
}

function byNewestBuild(a, b) {
  return (Date.parse(b.attributes?.uploadedDate ?? '') || 0) - (Date.parse(a.attributes?.uploadedDate ?? '') || 0);
}

async function readApp(ctx, bundleId) {
  const apps = await call(ctx, 'GET', `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId&limit=200`);
  const app = apps.data?.find((candidate) => candidate.attributes?.bundleId === bundleId);
  if (!app) fail(`No app with the Bundle ID ${bundleId} on App Store Connect for this key's team`);
  return app;
}

async function readVersions(ctx, appId) {
  const json = await call(ctx, 'GET', `/v1/apps/${encodeURIComponent(appId)}/appStoreVersions${query({ 'filter[platform]': 'IOS', limit: 200 })}`);
  return (json?.data ?? []).slice().sort(byNewestVersion);
}

async function readBuilds(ctx, appId, { version, processingState, limit = 10 } = {}) {
  const json = await call(ctx, 'GET', `/v1/builds${query({
    'filter[app]': appId,
    'filter[version]': version,
    'filter[processingState]': processingState,
    sort: '-uploadedDate',
    limit,
  })}`);
  return (json?.data ?? []).slice().sort(byNewestBuild);
}

const BUILD_UPLOAD_LIMIT = 5;
const BUILD_UPLOAD_STATES = new Set(['AWAITING_UPLOAD', 'PROCESSING', 'FAILED', 'COMPLETE']);
// 送信済み（Apple が受け取って処理した）ものだけを API で絞って読む。AWAITING_UPLOAD は uploadedDate が無く、
// sort=-uploadedDate で先頭に並ぶので、絞らないと上位を未送信が占めて肝心の送信済みが見えない（filter は limit の前に効く）。
// filter[state] は配列（style=form, explode=false）なのでカンマ区切り（OpenAPI v4.6.1）。
const BUILD_UPLOAD_SENT_STATES = ['COMPLETE', 'PROCESSING', 'FAILED'];
const BUILD_UPLOAD_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const BUILD_UPLOAD_MAX_CODES = 5;
// 表示に使う属性だけを要求する（state は errors・warnings を含む 1 つのオブジェクト）
const BUILD_UPLOAD_FIELDS = ['cfBundleShortVersionString', 'cfBundleVersion', 'state', 'uploadedDate'];

/** 外へ出す値は形を確かめたものだけ。形が合わなければ fallback にする（Apple の文はそのまま出さない） */
function shapedText(value, re, fallback) {
  return typeof value === 'string' && re.test(value) ? value : fallback;
}

/** errors / warnings の StateDetail から、原因の判定に要る番号だけを取る（code と、説明の中の ITMS-NNNNN。説明の文は出さない） */
function buildUploadCodes(details) {
  if (details === undefined || details === null) return { codes: [], withoutCode: 0, unreadable: false };
  if (!Array.isArray(details)) return { codes: [], withoutCode: 0, unreadable: true };
  const codes = [];
  let withoutCode = 0;
  for (const detail of details) {
    const found = [];
    const code = shapedText(detail?.code, BUILD_UPLOAD_CODE_RE, '');
    if (code) found.push(code);
    const itms = typeof detail?.description === 'string' ? detail.description.match(/ITMS-\d{3,6}/g) : null;
    if (itms) found.push(...itms);
    if (found.length) codes.push(...found);
    else withoutCode += 1;
  }
  return { codes: [...new Set(codes)].slice(0, BUILD_UPLOAD_MAX_CODES), withoutCode, unreadable: false };
}

/** 項目があるのに番号が 1 つも取れないときは none と言わない（本文は出さず、件数だけ） */
function codesText(label, summary) {
  const { codes, withoutCode, unreadable } = summary;
  if (unreadable) return `${label}: unreadable`;
  if (!codes.length && !withoutCode) return `${label}: none`;
  if (!codes.length) return `${label}: codes unavailable (${withoutCode} item${withoutCode === 1 ? '' : 's'} without a code)`;
  return `${label}: ${codes.join(', ')}${withoutCode ? ` (+${withoutCode} without a code)` : ''}`;
}

/** buildUploads の 1 件を、出してよい項目だけに写す */
function summarizeBuildUpload(upload) {
  const attrs = upload?.attributes ?? {};
  const state = attrs.state ?? {};
  const stateName = typeof state.state === 'string' && BUILD_UPLOAD_STATES.has(state.state) ? state.state : 'UNKNOWN';
  const date = (value) => shapedText(value, /^\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:?\d{2})$/, '');
  return {
    build: shapedText(attrs.cfBundleVersion, /^[A-Za-z0-9.]{1,40}$/, '?'),
    version: shapedText(attrs.cfBundleShortVersionString, /^[A-Za-z0-9.-]{1,40}$/, '?'),
    state: stateName,
    uploaded: date(attrs.uploadedDate),
    errors: buildUploadCodes(state.errors),
    warnings: buildUploadCodes(state.warnings),
  };
}

/**
 * 直近のビルドのアップロード（GET /v1/apps/{id}/buildUploads）を読む。status を止めないよう、失敗しても fail() せず
 * { unavailable } を返す。理由は HTTP の番号か分類だけで、応答の本文・エラーの文は返さない。
 */
async function readBuildUploads(ctx, appId, { limit = BUILD_UPLOAD_LIMIT } = {}) {
  const pathAndQuery = `/v1/apps/${encodeURIComponent(appId)}/buildUploads${query({
    'filter[platform]': 'IOS',
    'filter[state]': BUILD_UPLOAD_SENT_STATES.join(','),
    'fields[buildUploads]': BUILD_UPLOAD_FIELDS.join(','),
    sort: '-uploadedDate',
    limit,
  })}`;
  const r = await sendAsc('GET', ctx.base, ctx.token, pathAndQuery);
  if (r.unreachable) return { unavailable: 'unreachable' };
  if (!r.ok) return { unavailable: `HTTP ${r.status}` };
  if (!Array.isArray(r.json?.data)) return { unavailable: 'unreadable response' };
  // 順序は API の sort=-uploadedDate に任せる（uploadedDate が無い AWAITING_UPLOAD の並びを手元で決めない）
  return { uploads: r.json.data.map(summarizeBuildUpload) };
}

function printBuildUploads(result) {
  console.log('Recent sent build uploads (excluding AWAITING_UPLOAD):');
  if (result.unavailable) {
    console.log(`  (unavailable: ${result.unavailable})`);
    return;
  }
  if (!result.uploads.length) console.log('  (none)');
  for (const upload of result.uploads) {
    console.log(`  - ${upload.build} (version ${upload.version}): ${upload.state}; uploaded ${upload.uploaded || 'unknown'}; ${codesText('errors', upload.errors)}; ${codesText('warnings', upload.warnings)}`);
  }
}

async function readAttachedBuild(ctx, versionId) {
  const json = await call(ctx, 'GET', `/v1/appStoreVersions/${encodeURIComponent(versionId)}/build`, undefined, { allow404: true });
  return json?.data ?? null;
}

async function readLocalizations(ctx, versionId) {
  const json = await call(ctx, 'GET', `/v1/appStoreVersions/${encodeURIComponent(versionId)}/appStoreVersionLocalizations${query({ limit: 200 })}`);
  return json?.data ?? [];
}

async function readReviewDetail(ctx, versionId) {
  const json = await call(ctx, 'GET', `/v1/appStoreVersions/${encodeURIComponent(versionId)}/appStoreReviewDetail`, undefined, { allow404: true });
  return json?.data ?? null;
}

function itemVersionId(item) {
  return item?.relationships?.appStoreVersion?.data?.id ?? null;
}

function itemNames(item, versionsById) {
  const versionId = itemVersionId(item);
  if (versionId) return `appStoreVersion ${versionsById.get(versionId) ?? versionId}`;
  const relationships = Object.entries(item?.relationships ?? {}).filter(([, rel]) => rel?.data?.id);
  return relationships.length ? relationships.map(([name]) => name).join('+') : 'unknown item';
}

// 完了（COMPLETE）の提出は並べ替えられず増え続けるので、進行中の状態だけを API で絞って読む
const ACTIVE_SUBMISSION_STATES = ['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'UNRESOLVED_ISSUES', 'CANCELING', 'COMPLETING'];

/**
 * 提出の項目を読む。include=appStoreVersion を付けないと、本物の API は
 * item.relationships.appStoreVersion.data を返さない（OpenAPI spec で data は必須ではない）。
 */
async function readSubmissionItems(ctx, submissionId) {
  const json = await call(ctx, 'GET', `/v1/reviewSubmissions/${encodeURIComponent(submissionId)}/items${query({ limit: 200, include: 'appStoreVersion' })}`);
  return json?.data ?? [];
}

async function readSubmissions(ctx, appId) {
  const json = await call(ctx, 'GET', `/v1/apps/${encodeURIComponent(appId)}/reviewSubmissions${query({ 'filter[platform]': 'IOS', 'filter[state]': ACTIVE_SUBMISSION_STATES.join(','), limit: 200, include: 'appStoreVersionForReview' })}`);
  const submissions = json?.data ?? [];
  const result = [];
  for (const submission of submissions) {
    result.push({ ...submission, items: await readSubmissionItems(ctx, submission.id) });
  }
  return result;
}

function submissionVersionId(submission) {
  return submission?.relationships?.appStoreVersionForReview?.data?.id ?? null;
}

function submissionVersionIds(submission) {
  const ids = new Set((submission.items ?? []).map(itemVersionId).filter(Boolean));
  const direct = submissionVersionId(submission);
  if (direct) ids.add(direct);
  return ids;
}

function submissionState(submission) {
  return submission?.attributes?.state ?? 'UNKNOWN';
}

function isActiveSubmission(submission) {
  return submissionState(submission) !== 'COMPLETE';
}

function whatsNewPresence(localization) {
  if (!localization) return 'missing localization';
  return nonEmpty(localization.attributes?.whatsNew) ? `present (${chars(localization.attributes.whatsNew)} chars)` : 'empty';
}

function missingDetailFields(detail) {
  if (!detail) return [...CONTACT_FIELDS, 'demoAccountRequired'];
  const attrs = detail.attributes ?? {};
  const missing = CONTACT_FIELDS.filter((field) => !nonEmpty(attrs[field]));
  if (typeof attrs.demoAccountRequired !== 'boolean') missing.push('demoAccountRequired');
  else if (attrs.demoAccountRequired) missing.push(...DEMO_FIELDS.filter((field) => !nonEmpty(attrs[field])));
  return missing;
}

function detailComplete(detail) {
  return missingDetailFields(detail).length === 0;
}

function printStatusTarget({ version, build, localizations, detail }) {
  if (!version) {
    console.log('  not created');
    return;
  }
  const ja = localizations.find((loc) => loc.attributes?.locale === 'ja');
  const english = localizations.filter((loc) => /^en(?:-|$)/.test(loc.attributes?.locale ?? ''));
  console.log(`  state: ${stateText(version)}`);
  console.log(`  build: ${buildText(build)}`);
  console.log(`  whatsNew ja: ${whatsNewPresence(ja)}`);
  console.log(`  whatsNew en: ${english.length ? english.map((loc) => `${loc.attributes.locale} ${whatsNewPresence(loc)}`).join('; ') : 'no en localization'}`);
  if (!detail) {
    console.log('  reviewDetail: missing');
    return;
  }
  const missing = missingDetailFields(detail);
  const attrs = detail.attributes ?? {};
  const demoConfigured = attrs.demoAccountRequired === true && DEMO_FIELDS.every((field) => nonEmpty(attrs[field]));
  console.log(`  reviewDetail: ${missing.length ? `incomplete (missing: ${missing.join(', ')})` : 'complete'}`);
  console.log(`  demo account: required ${attrs.demoAccountRequired === true ? 'yes' : attrs.demoAccountRequired === false ? 'no' : 'unknown'}; configured ${demoConfigured ? 'yes' : attrs.demoAccountRequired === false ? 'not required' : 'no'}`);
}

async function status(ctx, bundleId, packageVersion) {
  const app = await readApp(ctx, bundleId);
  const versions = await readVersions(ctx, app.id);
  const versionsById = new Map(versions.map((version) => [version.id, version.attributes?.versionString ?? version.id]));
  const target = versions.find((version) => version.attributes?.versionString === packageVersion) ?? null;
  const submissions = await readSubmissions(ctx, app.id);
  const builds = await readBuilds(ctx, app.id, { limit: 10 });

  console.log(`App: ${bundleId} (id ${app.id})`);
  console.log(`package.json version: ${packageVersion}`);
  console.log('App Store versions:');
  if (!versions.length) console.log('  (none)');
  for (const version of versions.slice(0, 10)) {
    const build = await readAttachedBuild(ctx, version.id);
    console.log(`  - ${version.attributes?.versionString ?? '?'}: ${stateText(version)}; build ${buildText(build)}`);
  }
  console.log('Active review submissions:');
  if (!submissions.length) console.log('  (none)');
  for (const submission of submissions.slice(0, 10)) {
    const items = (submission.items ?? []).map((item) => itemNames(item, versionsById)).join(', ') || 'no items';
    console.log(`  - ${submission.id}: ${submissionState(submission)}; submitted ${submission.attributes?.submittedDate ?? 'not yet'}; ${items}`);
  }
  console.log('Recent builds:');
  if (!builds.length) console.log('  (none)');
  for (const build of builds) console.log(`  - ${buildText(build)}; uploaded ${build.attributes?.uploadedDate ?? 'unknown'}`);
  printBuildUploads(await readBuildUploads(ctx, app.id));
  console.log(`Target version ${packageVersion}:`);
  const targetBuild = target ? await readAttachedBuild(ctx, target.id) : null;
  const localizations = target ? await readLocalizations(ctx, target.id) : [];
  const detail = target ? await readReviewDetail(ctx, target.id) : null;
  printStatusTarget({ version: target, build: targetBuild, localizations, detail });
}

async function selectBuild(ctx, appId, requested) {
  if (requested) {
    const matches = await readBuilds(ctx, appId, { version: requested, limit: 10 });
    const build = matches[0] ?? null;
    if (!build) fail(`Build ${requested} is not on App Store Connect for this app`);
    const state = build.attributes?.processingState ?? 'UNKNOWN';
    if (state !== 'VALID') fail(`Build ${requested} is ${state}, not VALID. Wait for App Store Connect processing or choose another build`);
    if (build.attributes?.expired) fail(`Build ${requested} is expired. Upload a new build first`);
    return build;
  }
  const valid = await readBuilds(ctx, appId, { processingState: 'VALID', limit: 10 });
  const build = valid.find((candidate) => !candidate.attributes?.expired) ?? null;
  if (!build) fail('No processed (VALID), unexpired build is on App Store Connect. Upload a build to TestFlight first');
  return build;
}

async function createVersion(ctx, app, versionString) {
  const created = await call(ctx, 'POST', '/v1/appStoreVersions', {
    data: {
      type: 'appStoreVersions',
      attributes: { platform: 'IOS', versionString, releaseType: 'MANUAL', usesIdfa: false },
      relationships: { app: { data: { type: 'apps', id: app.id } } },
    },
  });
  if (!created?.data?.id) fail('App Store Connect API did not return the created appStoreVersion');
  console.log(`Created App Store version ${versionString} (manual release).`);
  return created.data;
}

function detailCreateAttributes(source) {
  const attrs = source.attributes ?? {};
  return {
    contactFirstName: attrs.contactFirstName,
    contactLastName: attrs.contactLastName,
    contactPhone: attrs.contactPhone,
    contactEmail: attrs.contactEmail,
    demoAccountRequired: attrs.demoAccountRequired === true,
    demoAccountName: attrs.demoAccountName ?? '',
    demoAccountPassword: attrs.demoAccountPassword ?? '',
    notes: attrs.notes ?? '',
  };
}

function detailPatchAttributes(target, source) {
  const targetAttrs = target.attributes ?? {};
  const sourceAttrs = source.attributes ?? {};
  const patch = {};
  for (const field of CONTACT_FIELDS) {
    if (!nonEmpty(targetAttrs[field]) && nonEmpty(sourceAttrs[field])) patch[field] = sourceAttrs[field];
  }
  if (typeof targetAttrs.demoAccountRequired !== 'boolean' && typeof sourceAttrs.demoAccountRequired === 'boolean') {
    patch.demoAccountRequired = sourceAttrs.demoAccountRequired;
  }
  const required = targetAttrs.demoAccountRequired ?? patch.demoAccountRequired;
  if (required === true) {
    for (const field of DEMO_FIELDS) {
      if (!nonEmpty(targetAttrs[field]) && nonEmpty(sourceAttrs[field])) patch[field] = sourceAttrs[field];
    }
  }
  return patch;
}

async function findReviewDetailSource(ctx, versions, targetId) {
  for (const version of versions) {
    if (version.id === targetId) continue;
    const detail = await readReviewDetail(ctx, version.id);
    if (detailComplete(detail)) return { version, detail };
  }
  return null;
}

async function ensureReviewDetail(ctx, versions, target, { checkOnly = false } = {}) {
  const current = await readReviewDetail(ctx, target.id);
  const missing = missingDetailFields(current);
  if (!missing.length) {
    console.log('appStoreReviewDetail is already complete.');
    return;
  }
  const source = await findReviewDetailSource(ctx, versions, target.id);
  const targetVersion = target.attributes?.versionString ?? target.id;
  if (!source) {
    fail(`appStoreReviewDetail of ${targetVersion} is missing or incomplete (missing: ${missing.join(', ')}), and no previous version has complete review detail to copy`);
  }
  const sourceVersion = source.version.attributes?.versionString ?? source.version.id;
  if (!current) {
    if (checkOnly) return;
    await call(ctx, 'POST', '/v1/appStoreReviewDetails', {
      data: {
        type: 'appStoreReviewDetails',
        attributes: detailCreateAttributes(source.detail),
        relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: target.id } } },
      },
    });
    console.log(`Copied appStoreReviewDetail from version ${sourceVersion}.`);
    return;
  }
  const attributes = detailPatchAttributes(current, source.detail);
  const after = { ...current, attributes: { ...(current.attributes ?? {}), ...attributes } };
  const stillMissing = missingDetailFields(after);
  if (stillMissing.length) {
    fail(`appStoreReviewDetail of ${targetVersion} is incomplete (missing: ${missing.join(', ')}), and version ${sourceVersion} cannot fill: ${stillMissing.join(', ')}`);
  }
  if (checkOnly) return;
  await call(ctx, 'PATCH', `/v1/appStoreReviewDetails/${encodeURIComponent(current.id)}`, {
    data: { type: 'appStoreReviewDetails', id: current.id, attributes },
  });
  console.log(`Filled appStoreReviewDetail from version ${sourceVersion} (${Object.keys(attributes).join(', ')}).`);
}

async function previousWhatsNewByLocale(ctx, versions, target) {
  const previous = versions.find((version) => version.id !== target.id && LIVE_STATES.has(stateOf(version)));
  if (!previous) return new Map();
  const localizations = await readLocalizations(ctx, previous.id);
  return new Map(localizations.map((loc) => [loc.attributes?.locale ?? '', loc.attributes?.whatsNew ?? '']));
}

function inheritedWhatsNew(localization, previousByLocale) {
  const text = localization?.attributes?.whatsNew;
  return nonEmpty(text) && sameText(text, previousByLocale.get(localization?.attributes?.locale ?? ''));
}

/** 新機能を入れる先（ja が無ければ作る。ja と en の空のもの。ja だけ前の公開版から写った文は空とみなす。override なら ja は既にあっても上書きする） */
async function whatsNewTargets(ctx, versions, target, text, { override = false } = {}) {
  const localizations = await readLocalizations(ctx, target.id);
  const previousByLocale = await previousWhatsNewByLocale(ctx, versions, target);
  const empty = (loc) => !nonEmpty(loc?.attributes?.whatsNew) || inheritedWhatsNew(loc, previousByLocale);
  const ja = localizations.filter((loc) => loc.attributes?.locale === 'ja');
  const english = localizations.filter((loc) => /^en(?:-|$)/.test(loc.attributes?.locale ?? ''));
  const needed = [];
  if (!ja.length) needed.push({ locale: 'ja', create: true });
  else if (override) needed.push(...ja.map((loc) => ({ locale: loc.attributes.locale, localization: loc })));
  else needed.push(...ja.filter(empty).map((loc) => ({ locale: loc.attributes.locale, localization: loc })));
  needed.push(...english.filter((loc) => !nonEmpty(loc.attributes.whatsNew)).map((loc) => ({ locale: loc.attributes.locale, localization: loc })));
  if (needed.length && !text) {
    const names = [...new Set(needed.map((item) => item.locale))].join(', ');
    fail(`whatsNew is empty or missing for ${names}. Pass --whats-new-file with the release notes`);
  }
  return needed;
}

/** 審査中の提出を取り下げる前に、出し直しに要る新機能と審査用の情報が揃うかを確かめる */
async function preflight(ctx, versions, target, text, { override = false } = {}) {
  await whatsNewTargets(ctx, versions, target, text, { override });
  await ensureReviewDetail(ctx, versions, target, { checkOnly: true });
}

async function ensureWhatsNew(ctx, versions, target, text, options = {}) {
  const needed = await whatsNewTargets(ctx, versions, target, text, options);
  if (!needed.length) {
    console.log('whatsNew is already present.');
    return;
  }
  const changed = [];
  for (const item of needed) {
    if (item.create) {
      await call(ctx, 'POST', '/v1/appStoreVersionLocalizations', {
        data: {
          type: 'appStoreVersionLocalizations',
          attributes: { locale: item.locale, whatsNew: text },
          relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: target.id } } },
        },
      });
    } else {
      await call(ctx, 'PATCH', `/v1/appStoreVersionLocalizations/${encodeURIComponent(item.localization.id)}`, {
        data: { type: 'appStoreVersionLocalizations', id: item.localization.id, attributes: { whatsNew: text } },
      });
    }
    changed.push(item.locale);
  }
  console.log(`Set whatsNew for ${[...new Set(changed)].join(', ')}.`);
}

async function whatsNewMatches(ctx, target, text) {
  const localizations = await readLocalizations(ctx, target.id);
  const ja = localizations.filter((loc) => loc.attributes?.locale === 'ja');
  return ja.length > 0 && ja.every((loc) => sameText(loc.attributes?.whatsNew, text));
}

function checkTargetState(target, packageVersion) {
  const state = stateOf(target);
  if (LIVE_STATES.has(state)) {
    fail(`Version ${packageVersion} is already ${state}. Increase mobile/package.json version before submitting another build`);
  }
  // 公開待ちの版は API では取り下げられない（reviewSubmissionItems の removed は 404）。画面で取り下げてもらう
  if (state === 'PENDING_DEVELOPER_RELEASE') {
    fail(`Version ${packageVersion} is approved and waiting for developer release (${state}). The API cannot withdraw it. In App Store Connect, open this version's page (Apps > Distribution > iOS App), click "Cancel Release" in the blue notice and confirm, so it becomes DEVELOPER_REJECTED. Then run submit again`);
  }
  if (APPROVED_STATES.has(state)) {
    fail(`Version ${packageVersion} is already approved or being released (${state}). Not submitting again`);
  }
  if (!EDITABLE_STATES.has(state)) {
    fail(`Version ${packageVersion} is ${state}; this tool does not know whether it is editable. Check App Store Connect`);
  }
}

function checkSubmissionShape(submission, target) {
  const items = submission.items ?? [];
  if (items.length !== 1 || itemVersionId(items[0]) !== target.id) {
    fail(`Review submission ${submission.id} is not only the target appStoreVersion. Not canceling or submitting bundled items automatically`);
  }
}

async function cancelSubmission(ctx, submission) {
  await call(ctx, 'PATCH', `/v1/reviewSubmissions/${encodeURIComponent(submission.id)}`, {
    data: { type: 'reviewSubmissions', id: submission.id, attributes: { canceled: true } },
  });
  console.log(`Canceled review submission ${submission.id}; waiting for App Store Connect to finish.`);
  const deadline = Date.now() + CANCEL_TIMEOUT_MS;
  for (;;) {
    const json = await call(ctx, 'GET', `/v1/reviewSubmissions/${encodeURIComponent(submission.id)}`);
    const state = submissionState(json?.data);
    if (state === 'COMPLETE') {
      console.log(`Review submission ${submission.id} is canceled.`);
      return;
    }
    if (Date.now() >= deadline) fail(`Cancellation of review submission ${submission.id} is still ${state}. Wait and run status again`);
    await sleep(CANCEL_POLL_MS);
  }
}

async function createAndSubmit(ctx, app, target, reusableSubmission, build) {
  let submissionId = reusableSubmission?.id ?? '';
  if (submissionId) {
    console.log(`Reusing draft review submission ${submissionId}.`);
  } else {
    const submission = await call(ctx, 'POST', '/v1/reviewSubmissions', {
      data: {
        type: 'reviewSubmissions',
        attributes: { platform: 'IOS' },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    });
    submissionId = submission?.data?.id ?? '';
    if (!submissionId) fail('App Store Connect API did not return the created reviewSubmission');
    await call(ctx, 'POST', '/v1/reviewSubmissionItems', {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: target.id } },
        },
      },
    });
    console.log(`Created review submission ${submissionId}.`);
  }
  const submitted = await call(ctx, 'PATCH', `/v1/reviewSubmissions/${encodeURIComponent(submissionId)}`, {
    data: { type: 'reviewSubmissions', id: submissionId, attributes: { submitted: true } },
  });
  const state = submissionState(submitted?.data);
  console.log(`Submitted version ${target.attributes?.versionString ?? target.id} with build ${build.attributes?.version ?? build.id} for App Review (${state}).`);
}

async function submit(ctx, bundleId, packageVersion, requestedBuild, whatsNewFile, { whatsNewOverride = false, replaceReview = false } = {}) {
  const whatsNew = readWhatsNew(whatsNewFile);
  if (whatsNewOverride && !whatsNew) fail('--whats-new-override needs --whats-new-file with the release notes');
  const app = await readApp(ctx, bundleId);
  const versions = await readVersions(ctx, app.id);
  let target = versions.find((version) => version.attributes?.versionString === packageVersion) ?? null;
  if (target) checkTargetState(target, packageVersion);
  const build = await selectBuild(ctx, app.id, requestedBuild);

  let submissions = await readSubmissions(ctx, app.id);
  let active = submissions.filter(isActiveSubmission);
  let relevant = target ? active.filter((submission) => submissionVersionIds(submission).has(target.id)) : [];
  const others = active.filter((submission) => !relevant.includes(submission));
  if (others.length) {
    const first = others[0];
    fail(`Another review submission ${first.id} is active (${submissionState(first)}). Finish or cancel it before submitting ${packageVersion}`);
  }
  if (relevant.length > 1) fail(`More than one active review submission mentions version ${packageVersion}. Resolve them in App Store Connect`);
  let activeSubmission = relevant[0] ?? null;
  if (activeSubmission) {
    const state = submissionState(activeSubmission);
    if (state === 'UNRESOLVED_ISSUES') fail(`Review submission ${activeSubmission.id} has unresolved issues. Answer in Resolution Center before submitting again`);
    if (state === 'COMPLETING') fail(`Review submission ${activeSubmission.id} is completing. Wait and run status again`);
    if (state === 'CANCELING') fail(`Review submission ${activeSubmission.id} is canceling. Wait and run status again`);
    checkSubmissionShape(activeSubmission, target);
  }

  let attached = target ? await readAttachedBuild(ctx, target.id) : null;
  if (target && activeSubmission && REVIEWING_STATES.has(submissionState(activeSubmission))) {
    let replacingWhatsNew = false;
    if (attached?.id === build.id) {
      replacingWhatsNew = replaceReview && whatsNewOverride && !(await whatsNewMatches(ctx, target, whatsNew));
      if (!replacingWhatsNew) {
        console.log(`Version ${packageVersion} is already ${submissionState(activeSubmission)} with build ${build.attributes?.version ?? build.id}; nothing to submit.`);
        return;
      }
    } else if (!replaceReview || !requestedBuild) {
      fail('Replacing an active review requires --replace-review and an explicit --build. Not canceling the current submission');
    }
    if (replacingWhatsNew) console.log('whatsNew differs from --whats-new-file; replacing the active review submission.');
    await preflight(ctx, versions, target, whatsNew, { override: whatsNewOverride });
    await cancelSubmission(ctx, activeSubmission);
    activeSubmission = null;
    submissions = await readSubmissions(ctx, app.id);
    active = submissions.filter(isActiveSubmission);
    if (active.length) fail(`A review submission is still active after cancellation (${active[0].id}: ${submissionState(active[0])}). Run status again before submitting`);
    attached = await readAttachedBuild(ctx, target.id);
  }

  if (!target) {
    // 新しい版の審査用の情報は前の版から写すしかないので、写せないなら版を作る前に止まる
    if (!await findReviewDetailSource(ctx, versions, null)) {
      fail(`Version ${packageVersion} does not exist, and no previous version has complete review detail to copy (needs: ${missingDetailFields(null).join(', ')}). Fill App Review Information in App Store Connect first`);
    }
    target = await createVersion(ctx, app, packageVersion);
    versions.unshift(target);
    attached = null;
  }

  await ensureReviewDetail(ctx, versions, target);
  await ensureWhatsNew(ctx, versions, target, whatsNew, { override: whatsNewOverride });

  if (attached?.id !== build.id) {
    await call(ctx, 'PATCH', `/v1/appStoreVersions/${encodeURIComponent(target.id)}/relationships/build`, {
      data: { type: 'builds', id: build.id },
    });
    console.log(`Attached build ${build.attributes?.version ?? build.id} to version ${packageVersion}.`);
  } else {
    console.log(`Build ${build.attributes?.version ?? build.id} is already attached.`);
  }

  await createAndSubmit(ctx, app, target, activeSubmission, build);
}

async function main() {
  const mode = process.argv[2] ?? '';
  const bundleId = arg('--bundle-id');
  const requestedBuild = arg('--build');
  const whatsNewFile = arg('--whats-new-file');
  const replaceReview = process.argv.includes('--replace-review');
  const whatsNewOverride = process.argv.includes('--whats-new-override');
  if (!['status', 'submit'].includes(mode)) fail('usage: node mobile/scripts/asc-review.mjs <status|submit> --bundle-id <id> [--build n] [--whats-new-file file] [--whats-new-override] [--replace-review]');
  if (!/^[A-Za-z0-9.-]+$/.test(bundleId)) fail('--bundle-id is missing or invalid');
  if (requestedBuild && !/^[0-9]+$/.test(requestedBuild)) fail('--build must be a build number like 6995');
  if (replaceReview && (mode !== 'submit' || !requestedBuild)) fail('--replace-review requires submit and --build');
  if (mode === 'status' && (requestedBuild || whatsNewFile || whatsNewOverride)) fail('--build, --whats-new-file and --whats-new-override are only for submit');

  let credentials;
  try {
    credentials = readAscCredentials(process.env);
  } catch (err) {
    fail(err.message);
  }
  let base;
  try {
    base = validateAscApiBase(process.env.ASC_API_BASE || DEFAULT_BASE);
  } catch (err) {
    fail(err.message);
  }
  const ctx = { base, token: ascToken(credentials) };
  const packageVersion = readPackageVersion();
  if (mode === 'status') await status(ctx, bundleId, packageVersion);
  else await submit(ctx, bundleId, packageVersion, requestedBuild, whatsNewFile, { whatsNewOverride, replaceReview });
}

await main();
