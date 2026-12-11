#!/usr/bin/env node
// App Store の審査の状態を読み、mobile/package.json の版を App Store Connect API で審査に出す。
// 依存なし（Node の組み込みだけ）。JWT と送信は asc-api.mjs を使う。秘密とデモアカウントの値はログに出さない。
//
//   node mobile/scripts/asc-review.mjs status --bundle-id dev.pleiad.app
//   node mobile/scripts/asc-review.mjs submit --bundle-id dev.pleiad.app [--build 6995] [--whats-new-file <本文のファイル>]
//     [--reject-pending-release] [--whats-new-override]
//   --reject-pending-release: 公開待ち（PENDING_DEVELOPER_RELEASE）の版をデベロッパリジェクトし、同じ版を出し直す（公開はしない）。
//   --whats-new-override: ja の「新機能」を --whats-new-file の文で上書きする（今までは空のときだけ入れた）。
//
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
const REJECT_POLL_MS = 2_000;
const REJECT_TIMEOUT_MS = 120_000;
const CONTACT_FIELDS = ['contactFirstName', 'contactLastName', 'contactPhone', 'contactEmail'];
const DEMO_FIELDS = ['demoAccountName', 'demoAccountPassword'];
const LIVE_STATES = new Set(['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE', 'PREORDER_READY_FOR_SALE', 'REPLACED_WITH_NEW_VERSION', 'REMOVED_FROM_SALE', 'DEVELOPER_REMOVED_FROM_SALE']);
const APPROVED_STATES = new Set(['ACCEPTED', 'PENDING_DEVELOPER_RELEASE', 'PENDING_APPLE_RELEASE', 'PROCESSING_FOR_DISTRIBUTION', 'PROCESSING_FOR_APP_STORE']);
const REVIEWING_STATES = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW']);
const EDITABLE_STATES = new Set(['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'REJECTED', 'DEVELOPER_REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;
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

/** links.next をたどって全ページを読む（next は絶対 URL） */
async function readPages(ctx, pathAndQuery, maxPages = 10) {
  let json = await call(ctx, 'GET', pathAndQuery);
  const data = [...(json?.data ?? [])];
  let next = json?.links?.next;
  for (let page = 1; next && page < maxPages; page++) {
    const url = new URL(next, ctx.base);
    json = await call(ctx, 'GET', `${url.pathname}${url.search}`);
    data.push(...(json?.data ?? []));
    next = json?.links?.next;
  }
  if (next) console.log(`Stopped after ${maxPages} pages of results; more exist.`);
  return data;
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

async function ensureReviewDetail(ctx, versions, target) {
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
  await call(ctx, 'PATCH', `/v1/appStoreReviewDetails/${encodeURIComponent(current.id)}`, {
    data: { type: 'appStoreReviewDetails', id: current.id, attributes },
  });
  console.log(`Filled appStoreReviewDetail from version ${sourceVersion} (${Object.keys(attributes).join(', ')}).`);
}

/** 新機能を入れる先（ja が無ければ作る。ja と en の空のもの。override なら ja は既にあっても上書きする） */
async function whatsNewTargets(ctx, target, text, { override = false } = {}) {
  const localizations = await readLocalizations(ctx, target.id);
  const empty = (loc) => !nonEmpty(loc?.attributes?.whatsNew);
  const ja = localizations.filter((loc) => loc.attributes?.locale === 'ja');
  const english = localizations.filter((loc) => /^en(?:-|$)/.test(loc.attributes?.locale ?? ''));
  const needed = [];
  if (!ja.length) needed.push({ locale: 'ja', create: true });
  else if (override) needed.push(...ja.map((loc) => ({ locale: loc.attributes.locale, localization: loc })));
  else needed.push(...ja.filter(empty).map((loc) => ({ locale: loc.attributes.locale, localization: loc })));
  needed.push(...english.filter(empty).map((loc) => ({ locale: loc.attributes.locale, localization: loc })));
  if (needed.length && !text) {
    const names = [...new Set(needed.map((item) => item.locale))].join(', ');
    fail(`whatsNew is empty or missing for ${names}. Pass --whats-new-file with the release notes`);
  }
  return needed;
}

/** 審査中の提出を取り下げる前に、出し直しに要る新機能と審査用の情報が揃うかを確かめる */
async function preflight(ctx, versions, target, text, options = {}) {
  await whatsNewTargets(ctx, target, text, options);
  const missing = missingDetailFields(await readReviewDetail(ctx, target.id));
  if (missing.length && !await findReviewDetailSource(ctx, versions, target.id)) {
    fail(`appStoreReviewDetail of ${target.attributes?.versionString ?? target.id} is missing or incomplete (missing: ${missing.join(', ')}), and no previous version has complete review detail to copy. Not canceling the current submission`);
  }
}

async function ensureWhatsNew(ctx, target, text, options = {}) {
  const needed = await whatsNewTargets(ctx, target, text, options);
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

function checkTargetState(target, packageVersion, { rejectPendingRelease = false } = {}) {
  const state = stateOf(target);
  if (LIVE_STATES.has(state)) {
    fail(`Version ${packageVersion} is already ${state}. Increase mobile/package.json version before submitting another build`);
  }
  if (APPROVED_STATES.has(state)) {
    if (rejectPendingRelease && state === 'PENDING_DEVELOPER_RELEASE') return;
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

/** 完了した提出の中から、その版の項目を新しい順に探す */
function relationshipShape(resource) {
  const entries = Object.entries(resource?.relationships ?? {});
  if (!entries.length) return 'none';
  return entries.map(([name, rel]) => `${name}=${rel?.data?.id ?? 'no data'}`).join(', ');
}

async function findCompletedSubmissionItem(ctx, appId, versionId) {
  const submissions = await readPages(ctx, `/v1/apps/${encodeURIComponent(appId)}/reviewSubmissions${query({ 'filter[platform]': 'IOS', 'filter[state]': 'COMPLETE', limit: 200, include: 'appStoreVersionForReview' })}`);
  const byDate = (a, b) => (Date.parse(b.attributes?.submittedDate ?? '') || 0) - (Date.parse(a.attributes?.submittedDate ?? '') || 0);
  const ordered = submissions.slice().sort((a, b) => (submissionVersionId(b) === versionId ? 1 : 0) - (submissionVersionId(a) === versionId ? 1 : 0) || byDate(a, b));
  const seen = [];
  for (const submission of ordered) {
    const items = await readSubmissionItems(ctx, submission.id);
    seen.push({ submission, items });
    const item = items.find((candidate) => itemVersionId(candidate) === versionId && candidate.attributes?.state !== 'REMOVED');
    if (item) return { submission, item };
  }
  console.log(`Completed review submissions read: ${seen.length}; version ${versionId} was not found in them.`);
  for (const { submission, items } of seen.slice(0, 20)) {
    console.log(`  submission ${submission.id}: state=${submissionState(submission)} submittedDate=${submission.attributes?.submittedDate ?? 'none'} appStoreVersionForReview=${submissionVersionId(submission) ?? 'none'}`);
    for (const item of items) console.log(`    item ${item.id}: state=${item.attributes?.state ?? 'UNKNOWN'} relationships: ${relationshipShape(item)}`);
  }
  return null;
}

/**
 * 公開待ち（PENDING_DEVELOPER_RELEASE）の版をデベロッパリジェクトし、編集できる（DEVELOPER_REJECTED）まで待つ。
 * 提出の項目を review から外すだけで、公開の要求（appStoreVersionReleaseRequests）は決して送らない。
 */
async function rejectPendingReleaseSubmission(ctx, appId, target) {
  const versionName = target.attributes?.versionString ?? target.id;
  const found = await findCompletedSubmissionItem(ctx, appId, target.id);
  if (!found) fail(`No completed review submission item for version ${versionName} was found, so this tool cannot remove it from review by API. Remove the submission in App Store Connect`);
  await call(ctx, 'PATCH', `/v1/reviewSubmissionItems/${encodeURIComponent(found.item.id)}`, {
    data: { type: 'reviewSubmissionItems', id: found.item.id, attributes: { removed: true } },
  });
  console.log(`Removed version ${versionName} from review submission ${found.submission.id} (Developer Rejected); waiting for App Store Connect. The version is not released.`);
  const deadline = Date.now() + REJECT_TIMEOUT_MS;
  for (;;) {
    const versions = await readVersions(ctx, appId);
    const current = versions.find((version) => version.id === target.id);
    const state = stateOf(current);
    if (state === 'DEVELOPER_REJECTED') {
      console.log(`Version ${versionName} is ${state}.`);
      return current;
    }
    if (state !== 'PENDING_DEVELOPER_RELEASE') {
      fail(`Version ${versionName} is ${state} after removing the submission item, not DEVELOPER_REJECTED. Check App Store Connect before retrying`);
    }
    if (Date.now() >= deadline) fail(`Version ${versionName} is still ${state}. Wait and run status again`);
    await sleep(REJECT_POLL_MS);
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

async function submit(ctx, bundleId, packageVersion, requestedBuild, whatsNewFile, { rejectPendingRelease = false, whatsNewOverride = false } = {}) {
  const whatsNew = readWhatsNew(whatsNewFile);
  if (whatsNewOverride && !whatsNew) fail('--whats-new-override needs --whats-new-file with the release notes');
  const app = await readApp(ctx, bundleId);
  const versions = await readVersions(ctx, app.id);
  let target = versions.find((version) => version.attributes?.versionString === packageVersion) ?? null;
  if (target) checkTargetState(target, packageVersion, { rejectPendingRelease });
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
    if (attached?.id === build.id) {
      console.log(`Version ${packageVersion} is already ${submissionState(activeSubmission)} with build ${build.attributes?.version ?? build.id}; nothing to submit.`);
      return;
    }
    await preflight(ctx, versions, target, whatsNew);
    await cancelSubmission(ctx, activeSubmission);
    activeSubmission = null;
    submissions = await readSubmissions(ctx, app.id);
    active = submissions.filter(isActiveSubmission);
    if (active.length) fail(`A review submission is still active after cancellation (${active[0].id}: ${submissionState(active[0])}). Run status again before submitting`);
  }

  if (target && rejectPendingRelease && stateOf(target) === 'PENDING_DEVELOPER_RELEASE') {
    await preflight(ctx, versions, target, whatsNew, { override: whatsNewOverride });
    target = await rejectPendingReleaseSubmission(ctx, app.id, target);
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
  await ensureWhatsNew(ctx, target, whatsNew, { override: whatsNewOverride });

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
  const rejectPendingRelease = process.argv.includes('--reject-pending-release');
  const whatsNewOverride = process.argv.includes('--whats-new-override');
  if (!['status', 'submit'].includes(mode)) fail('usage: node mobile/scripts/asc-review.mjs <status|submit> --bundle-id <id> [--build n] [--whats-new-file file] [--reject-pending-release] [--whats-new-override]');
  if (!/^[A-Za-z0-9.-]+$/.test(bundleId)) fail('--bundle-id is missing or invalid');
  if (requestedBuild && !/^[0-9]+$/.test(requestedBuild)) fail('--build must be a build number like 6995');
  if (mode === 'status' && (requestedBuild || whatsNewFile || rejectPendingRelease || whatsNewOverride)) fail('--build, --whats-new-file, --reject-pending-release and --whats-new-override are only for submit');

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
  else await submit(ctx, bundleId, packageVersion, requestedBuild, whatsNewFile, { rejectPendingRelease, whatsNewOverride });
}

await main();
