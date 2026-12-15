// App ID・Push・App Store プロファイルを整える道具（mobile/scripts/asc-provision.mjs）。
// 偽の App Store Connect API で、プロファイルに渡す証明書（iOS の配布だけ・期限切れと Mac の証明書は除く）と、冪等な作成を確かめる。Apple は呼ばない。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const name = 'ios-provision';
export const title = 'iOS の App ID・Push・プロファイルを整える道具は、iOS の有効な配布証明書だけをプロファイルに渡す';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'mobile/scripts/asc-provision.mjs');
const DAY = 86400_000;
const BUNDLE = 'dev.pleiad.app';

const cert = (id, certificateType, expiresInDays) => ({
  type: 'certificates', id,
  attributes: { certificateType, expirationDate: new Date(Date.now() + expiresInDays * DAY).toISOString() },
});

/**
 * Apple の文書にある引数だけを受ける。文書に無い引数は本物と同じく 400 で断る
 * （2026-12-14 の本物の 400 は、bundleIdCapabilities の一覧に付けた引数。GET /v1/profiles に filter[bundleId] は無い）。
 * 作ったプロファイルは created に残す。profilePageSize を付けると App ID の下のプロファイル一覧を links.next で分ける
 */
const ALLOWED_PARAMS = {
  bundleIds: ['filter[identifier]', 'limit'],
  bundleIdCapabilities: [],
  bundleIdProfiles: [],
  certificates: ['limit'],
};
function fakeAsc({ certificates, bundleIds = [], profiles = [], profilePageSize = 0 }) {
  const created = [];
  const deleted = [];
  const requests = [];
  const ids = bundleIds.map((identifier, i) => ({ type: 'bundleIds', id: `bid-${i}`, attributes: { identifier } }));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const p = url.pathname;
      const route = req.method !== 'GET' ? '' : p === '/v1/bundleIds' ? 'bundleIds'
        : /^\/v1\/bundleIds\/[^/]+\/bundleIdCapabilities$/.test(p) ? 'bundleIdCapabilities'
          : /^\/v1\/bundleIds\/[^/]+\/profiles$/.test(p) ? 'bundleIdProfiles'
            : p === '/v1/certificates' ? 'certificates' : '';
      requests.push(`${req.method} ${p}${url.search}`);
      if (route) {
        const bad = [...url.searchParams.keys()].filter((k) => !ALLOWED_PARAMS[route].includes(k) && k !== 'page');
        if (bad.length) {
          return send(400, { errors: [{ status: '400', code: 'PARAMETER_ERROR.ILLEGAL', title: 'A parameter has an invalid value',
            detail: `The parameter ${bad[0]} is not allowed on ${p}` }] });
        }
      }
      if (req.method === 'GET' && p === '/v1/profiles') {
        return send(400, { errors: [{ status: '400', code: 'PARAMETER_ERROR.ILLEGAL', detail: 'GET /v1/profiles is not used (use /v1/bundleIds/{id}/profiles)' }] });
      }
      if (route === 'bundleIds') {
        const want = url.searchParams.get('filter[identifier]');
        return send(200, { data: ids.filter((b) => b.attributes.identifier === want) });
      }
      if (req.method === 'POST' && p === '/v1/bundleIds') {
        const body = JSON.parse(raw);
        const row = { type: 'bundleIds', id: `bid-${ids.length}`, attributes: { identifier: body.data.attributes.identifier } };
        ids.push(row);
        return send(201, { data: row });
      }
      if (route === 'bundleIdCapabilities') {
        return send(200, { data: [{ type: 'bundleIdCapabilities', id: 'cap', attributes: { capabilityType: 'PUSH_NOTIFICATIONS' } }] });
      }
      if (route === 'certificates') return send(200, { data: certificates });
      if (route === 'bundleIdProfiles') {
        const all = profiles.filter((x) => x.bundleId === undefined || x.bundleId === p.split('/')[3]).map(({ bundleId, ...row }) => row);
        if (!profilePageSize) return send(200, { data: all });
        const page = Number(url.searchParams.get('page') ?? 0);
        const slice = all.slice(page * profilePageSize, (page + 1) * profilePageSize);
        const more = (page + 1) * profilePageSize < all.length;
        return send(200, { data: slice, links: more ? { next: `http://127.0.0.1:${server.address().port}${p}?page=${page + 1}` } : {} });
      }
      if (req.method === 'DELETE' && p.startsWith('/v1/profiles/')) { deleted.push(p.split('/').pop()); res.writeHead(204); return res.end(); }
      if (req.method === 'POST' && p === '/v1/profiles') {
        const body = JSON.parse(raw);
        created.push(body.data);
        return send(201, { data: { type: 'profiles', id: `prof-${created.length}`, attributes: {
          name: body.data.attributes.name, profileState: 'ACTIVE', profileContent: Buffer.from('fake').toString('base64'),
        } } });
      }
      return send(404, { errors: [{ status: '404', detail: `No fake route for ${req.method} ${p}` }] });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server, created, deleted, ids, requests, base: `http://127.0.0.1:${server.address().port}`,
  })));
}

function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT ?? '', ...env }, windowsHide: true,
    });
    let log = '';
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    child.on('close', (code) => resolve({ code, log }));
  });
}

const certIdsOf = (profile) => (profile.relationships?.certificates?.data ?? []).map((c) => c.id).sort();

export default async function (t) {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const env = (base) => ({
    ASC_KEY_ID: 'ABCDE12345', ASC_ISSUER_ID: '00000000-0000-0000-0000-000000000000',
    ASC_PRIVATE_KEY_BASE64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
    ASC_API_BASE: base,
  });

  // ===== 証明書の絞り込み =====
  const fake = await fakeAsc({
    certificates: [
      cert('ios-dist', 'IOS_DISTRIBUTION', 300),
      cert('dist', 'DISTRIBUTION', 300),
      cert('ios-dist-expired', 'IOS_DISTRIBUTION', -1),
      cert('dist-expired', 'DISTRIBUTION', -30),
      cert('mac-app', 'MAC_APP_DISTRIBUTION', 300),
      cert('mac-installer', 'MAC_INSTALLER_DISTRIBUTION', 300),
      cert('ios-dev', 'IOS_DEVELOPMENT', 300),
      cert('development', 'DEVELOPMENT', 300),
    ],
  });
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-ios-provision-')), 'profiles');
  const first = await run(['--bundle-id', BUNDLE, '--out-dir', out], env(fake.base));
  fake.server.close();
  t.ok('偽の API で整う（終了コード 0）', first.code === 0, first.log);
  t.ok('App ID は本体と通知拡張の 2 つを作る', fake.ids.map((b) => b.attributes.identifier).sort().join(',') === `${BUNDLE},${BUNDLE}.notify`, JSON.stringify(fake.ids));
  t.ok('プロファイルは本体と通知拡張の 2 つ（名前は Pleiad <bundle>）', fake.created.map((p) => p.attributes.name).sort().join('|') === `Pleiad ${BUNDLE}|Pleiad ${BUNDLE}.notify`, JSON.stringify(fake.created));
  t.ok('どちらも iOS の App Store プロファイル', fake.created.every((p) => p.attributes.profileType === 'IOS_APP_STORE'));
  t.ok('渡す証明書は iOS の有効な配布だけ（Mac・期限切れ・開発用は渡さない）',
    fake.created.length === 2 && fake.created.every((p) => certIdsOf(p).join(',') === 'dist,ios-dist'),
    fake.created.map((p) => certIdsOf(p).join(',')).join(' / '));
  t.ok('--out-dir に 2 つの .mobileprovision を書く', fs.existsSync(path.join(out, 'app.mobileprovision')) && fs.existsSync(path.join(out, 'nse.mobileprovision')));
  fs.rmSync(path.dirname(out), { recursive: true, force: true });

  // ===== 使える証明書が 1 つも無いとき =====
  const none = await fakeAsc({ certificates: [cert('mac-app', 'MAC_APP_DISTRIBUTION', 300), cert('old', 'IOS_DISTRIBUTION', -5)] });
  const failed = await run(['--bundle-id', BUNDLE], env(none.base));
  none.server.close();
  t.ok('Mac と期限切れしか無ければ、証明書が無いとして止まりプロファイルは作らない', failed.code === 1 && none.created.length === 0
    && failed.log.includes('No distribution certificate'), failed.log);

  // ===== 冪等: 有効なプロファイルがあれば作り直さない =====
  const valid = (n) => ({ type: 'profiles', id: `have-${n}`, attributes: {
    name: n, profileType: 'IOS_APP_STORE', profileState: 'ACTIVE', expirationDate: new Date(Date.now() + 300 * DAY).toISOString(), profileContent: Buffer.from('x').toString('base64'),
  } });
  const again = await fakeAsc({
    certificates: [cert('ios-dist', 'IOS_DISTRIBUTION', 300)],
    bundleIds: [BUNDLE, `${BUNDLE}.notify`],
    profiles: [valid(`Pleiad ${BUNDLE}`), valid(`Pleiad ${BUNDLE}.notify`)],
  });
  const second = await run(['--bundle-id', BUNDLE], env(again.base));
  again.server.close();
  t.ok('すでに整っていれば何も作らず消さない', second.code === 0 && again.created.length === 0 && again.deleted.length === 0, second.log);

  // ===== プロファイルは App ID の下の一覧から引く（GET /v1/profiles の filter[bundleId] は Apple に無く 400） =====
  const paged = await fakeAsc({
    certificates: [cert('ios-dist', 'IOS_DISTRIBUTION', 300)],
    bundleIds: [BUNDLE, `${BUNDLE}.notify`],
    profiles: [
      { ...valid('Other'), id: 'o1' }, { ...valid('Other 2'), id: 'o2' },
      valid(`Pleiad ${BUNDLE}`), valid(`Pleiad ${BUNDLE}.notify`),
    ],
    profilePageSize: 2,
  });
  const third = await run(['--bundle-id', BUNDLE], env(paged.base));
  paged.server.close();
  t.ok('プロファイルの一覧が複数ページでも、後ろのページの有効なプロファイルを見つけて作り直さない',
    third.code === 0 && paged.created.length === 0 && paged.deleted.length === 0, third.log);
  t.ok('問い合わせは Apple の文書にある形だけ（GET /v1/profiles も、capabilities への引数も使わない）',
    paged.requests.every((r) => !r.startsWith('GET /v1/profiles') && !/bundleIdCapabilities\?/.test(r)), paged.requests.join('\n'));

  // ===== 400 のとき、Apple の errors の code・detail を記録に出す =====
  const refused = await fakeAsc({ certificates: [], bundleIds: [BUNDLE, `${BUNDLE}.notify`] });
  const badQuery = await run(['--bundle-id', BUNDLE, '--fetch'], { ...env(refused.base), ASC_API_BASE: `${refused.base}` });
  refused.server.close();
  t.ok('--fetch は通る形の問い合わせで、App ID の下の一覧まで届く', refused.requests.some((r) => /^GET \/v1\/bundleIds\/bid-0\/profiles$/.test(r)), refused.requests.join('\n'));
  t.ok('（プロファイルが無いので終了コード 1・理由は「見つからない」）', badQuery.code === 1 && badQuery.log.includes('are missing'), badQuery.log);

  const rejecting = await new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ errors: [{ status: '400', code: 'PARAMETER_ERROR.ILLEGAL', detail: 'The parameter limit is not allowed' }] }));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
  const refusedRun = await run(['--bundle-id', BUNDLE], env(rejecting.base));
  rejecting.server.close();
  t.ok('GET が 400 のとき、Apple の errors の code と detail を終了の文に載せる',
    refusedRun.code === 1 && refusedRun.log.includes('HTTP 400') && refusedRun.log.includes('PARAMETER_ERROR.ILLEGAL')
      && refusedRun.log.includes('The parameter limit is not allowed'), refusedRun.log);

  // ===== --fetch は作らない =====
  const fetched = await fakeAsc({ certificates: [], bundleIds: [BUNDLE, `${BUNDLE}.notify`], profiles: [] });
  const missing = await run(['--bundle-id', BUNDLE, '--fetch'], env(fetched.base));
  fetched.server.close();
  t.ok('--fetch はプロファイルが無ければ作らず終了コード 1', missing.code === 1 && fetched.created.length === 0, missing.log);
}
