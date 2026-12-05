// 操作の権限（web/operation-access.mjs・docs/specs/host.md「コンピューターとブラウザーの操作」）。どの道でも関所が緩まないことを確かめる:
//   - 前からの設定から作る値（移行）は、今の利用者が許していなかったことを許さない。前の版へ戻しても「使用しない」は「確認する」として読まれる
//   - 書く順は途中で止まっても、前と後の両方が許していないことを許さない（ブラウザーの権限・許可したサイトの 2 つの一覧）
//   - 許可したサイトの統合は厳しい方を取る（同じサイトのどこかが「確認する」なら「常に」の行は効かない）
//   - 「使用しない」は、サイトの確認・pleiad_browser・中継・ops のどれでも断る（人の画面の操作は断らない）
//   - 使ってよいプロフィールの外は、一覧に出さず、選べず、窓も開かない
//   - AI は承認なしに緩められない（settings.set の緩める向きは承認カード）。狭める向きは承認なしで通る
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  ACCESS_LEVELS, browserAccessOf, browserAccessWrites, browserSitesOf, browserSitesSteps, browserSitesWrites, siteVetoed, sitesLoosen,
  chromeProfilesError, allowedProfileKeys, profileAllowed, profilesLoosen, computerAccessOf, computerAccessFlags, BROWSER_SITE_LIMIT, CHROME_PROFILE_LIMIT,
} from '../../web/operation-access.mjs';
import { previewPolicy, validBrowserPref } from '../../web/browser-confirm-policy.mjs';
import { computerUsePrefs } from '../../web/computer-prefs.mjs';
import { createBrowserSiteApprovals } from '../../core/browser-confirm.mjs';
import { createBrowserBridge } from '../../core/browser-bridge.mjs';
import { createProfileChoice } from '../../core/chrome/profile-choice.mjs';
import { agentT } from '../../core/i18n.mjs';
import { registry } from '../../core/ops/index.mjs';
import { rig, agent as relayAgent, refused } from '../lib/chrome-relay-rig.mjs';

export const name = 'operation-access';
export const title = '操作の権限: 移行と書く順で緩まない・サイトの統合は厳しい方・使用しないで断る・一覧の外のプロフィールを断る・AI は承認なしに緩められない';

const human = { by: 'human', via: 'ui', local: true };
const unbound = { by: 'agent', via: 'cli' };
const bound = (sessionId) => ({ by: 'agent', via: 'mcp', sessionId });
const MODES = { ask: { scope: 'workspace', autonomy: 'ask' }, bypass: { scope: 'full', autonomy: 'never' }, plan: { scope: 'readonly', autonomy: 'ask' } };
const strictness = access => ACCESS_LEVELS.indexOf(access);
const personal = { browser: 'chrome', dir: 'Default', name: '個人' };
const work = { browser: 'chrome', dir: 'Profile 1', name: '仕事' };
const side = { browser: 'chrome', dir: 'Profile 2', name: '副' };
const ref = p => ({ browser: p.browser, dir: p.dir });
const tick = () => new Promise(resolve => setImmediate(resolve));

/** 書き込みを 1 つずつ当てる（null は消す。サーバーの保存と同じ） */
const apply = (prefs, [key, value]) => { const next = { ...prefs }; if (value === null) delete next[key]; else next[key] = value; return next; };

/** そのエージェント・プロフィールで、そのサイトを聞かずに通すか（確認の関所の判定そのもの） */
async function quietlyAllowed(prefs, agentId, profile, origin) {
  let asked = false;
  const authorize = createBrowserSiteApprovals({ getPrefs: async () => prefs, getAgent: async id => ({ id, label: id }), translate: () => '',
    askPermission: async () => { asked = true; return { allow: false }; }, remember: async () => assert.fail('remember') });
  const r = await authorize({ sessionId: agentId, url: `${origin}/`, profile });
  return r.allow && !asked;
}

/** 身代わりのサーバー（tests/unit/ops-settings.mjs と同じ形）。approve は既定で承認待ちを返し、allow() で許可する */
function fake(initial = {}) {
  const prefs = { ...initial };
  const log = { writes: [], approvals: [] };
  const deps = {
    locale: 'ja',
    prefs: async () => ({ ...prefs }),
    compactionSettings: () => ({ enabled: true, minTokens: 150000, claude: { enabled: true, delayMinutes: 60 }, codex: { enabled: true, delayMinutes: 60 } }),
    routingSettings: () => ({ enabled: false }),
    plyInstructions: () => [],
    contextDefaults: () => null,
    modeOf: async (id) => MODES[id.split(':')[0]],
    host: { hasBackend: () => true, knows: async () => true, accountIds: async () => [], changePlyInstructions: () => { throw new Error('unused'); } },
    writes: {
      pref: async (key, value) => { log.writes.push([key, value]); if (value === null) delete prefs[key]; else prefs[key] = value; },
      browserPref: async (key, value) => { log.writes.push([key, value]); if (value === null) delete prefs[key]; else prefs[key] = value; },
    },
    recordSetting: async () => {},
    audit: async () => {},
    approve: async (request) => { log.approvals.push(request); return { pending: true, requestId: `setting-${log.approvals.length}` }; },
  };
  return { prefs, log, deps, allow: () => log.approvals.at(-1).proceed() };
}
const set = (principal, f, key, value) => registry.invoke(principal, 'settings.set', { key, value, reason: 'テスト' }, f.deps);

export default async function (t) {
  // ---- 移行: 確認のスイッチ 2 つ → ブラウザーの権限。前の版が聞いていた場面は全部聞く（緩めない）
  for (const agentSites of [undefined, false, true]) {
    for (const externalLoads of [undefined, false, true]) {
      const prefs = { ...(agentSites === undefined ? {} : { confirmAgentSites: agentSites }), ...(externalLoads === undefined ? {} : { confirmExternalLoads: externalLoads }) };
      const access = browserAccessOf(prefs);
      const label = JSON.stringify(prefs);
      assert.equal(access, agentSites === true || externalLoads === true ? 'ask' : 'always', label);
      // 前の版: エージェントの移動は confirmAgentSites、ファイルの外部の読み込みは confirmExternalLoads で確認した
      if (agentSites === true) assert.notEqual(access, 'always', `${label}: 移動の確認が残る`);
      if (externalLoads === true) assert.equal(previewPolicy(prefs).confirm, true, `${label}: 読み込みの確認が残る`);
      if (agentSites === true) assert.equal(await quietlyAllowed(prefs, 'claude', 'chrome:Default', 'https://new.example'), false, `${label}: 許可していないサイトは聞く`);
    }
  }
  assert.equal(browserAccessOf({ browserAccess: 'off' }), 'off');
  assert.equal(browserAccessOf({ browserAccess: 'off', confirmAgentSites: false, confirmExternalLoads: false }), 'off', '印があれば、スイッチがオフでも使用しない');
  assert.equal(browserAccessOf({ browserAccess: 'always', confirmAgentSites: true }), 'ask', '知らない印は効かず、スイッチで決まる');
  assert.equal(browserAccessOf({}), 'always', '既定は今まで通り（常に許可）');
  t.ok('移行: スイッチのどちらかがオンなら確認する、両方オフで常に許可。前の版が聞いた場面は全部聞く', true);

  // ---- 書く順: 途中で止まっても、前と後の両方が許していない権限にならない。狭める向きは前より緩まない
  const startOf = {
    always: [{}, { confirmAgentSites: false, confirmExternalLoads: false }],
    ask: [{ confirmAgentSites: true }, { confirmExternalLoads: true }, { confirmAgentSites: true, confirmExternalLoads: true }],
    off: [{ browserAccess: 'off', confirmAgentSites: true, confirmExternalLoads: true }, { browserAccess: 'off' }],
  };
  for (const from of ACCESS_LEVELS) {
    for (const start of startOf[from]) {
      assert.equal(browserAccessOf(start), from);
      for (const to of ACCESS_LEVELS) {
        let prefs = start;
        for (const write of browserAccessWrites(to)) {
          prefs = apply(prefs, write);
          const mid = strictness(browserAccessOf(prefs));
          assert(mid >= Math.min(strictness(from), strictness(to)), `${from}→${to}: 途中（${browserAccessOf(prefs)}）が前と後のどちらより緩い`);
          if (strictness(to) >= strictness(from)) assert(mid >= strictness(from), `${from}→${to}: 狭める向きの途中が前より緩い`);
        }
        assert.equal(browserAccessOf(prefs), to, `${from}→${to}`);
        // 前の版へ戻す: 前の版は確認のスイッチだけを読む。使用しないは両方オン（確認する）として読まれる
        if (to === 'off') assert(prefs.confirmAgentSites === true && prefs.confirmExternalLoads === true, '使用しないは前の版で確認するになる');
      }
    }
  }
  assert.equal(browserAccessWrites('never'), null);
  t.ok('書く順: どこで止まっても前と後のどちらより緩くならない。使用しないは前の版で確認するとして読まれる', true);

  // ---- コンピューターの操作: 前からの 2 つのスイッチから作る（enabled: false → 使用しない、全アプリの許可 → 常に許可、ほかは確認する）
  assert.equal(computerAccessOf(computerUsePrefs({})), 'ask', '既定は確認する（全アプリの許可はオフ）');
  assert.equal(computerAccessOf(computerUsePrefs({ computerUse: { enabled: false, allowAllApps: true } })), 'off', '使わないが先');
  assert.equal(computerAccessOf(computerUsePrefs({ computerUse: { enabled: true, allowAllApps: false } })), 'ask');
  assert.equal(computerAccessOf(computerUsePrefs({ computerUse: { enabled: true, allowAllApps: true } })), 'always');
  assert.equal(computerAccessOf(computerUsePrefs({ computerUse: { allowAllApps: 'yes' } })), 'ask', '壊れた値は既定（確認する）');
  for (const access of ACCESS_LEVELS) assert.equal(computerAccessOf(computerAccessFlags(access)), access);
  assert.deepEqual(computerAccessFlags('off'), { enabled: false, allowAllApps: false }, '使用しないは全アプリの許可も切る');
  assert.equal(computerAccessFlags('x'), null);
  t.ok('コンピューターの操作の権限は前からの 2 つのスイッチと 1 対 1（常に許可のアプリはそのまま）', true);

  // ---- 統合は厳しい方: 同じサイトがどちらかの一覧で「確認する」なら「確認する」
  const X = 'https://x.example', Y = 'https://y.example', Z = 'https://z.example', W = 'https://w.example', H = 'http://h.example';
  {
    const mixed = { confirmAgentSites: true, agentSitePermissions: [{ origin: X, mode: 'always', agent: 'claude', profile: 'chrome:Default' }, { origin: Y, mode: 'ask', agent: 'codex' }],
      externalSitePermissions: [{ origin: X, mode: 'ask' }, { origin: Y, mode: 'always' }, { origin: Z, mode: 'always' }] };
    assert.deepEqual(browserSitesOf(mixed), [{ origin: X, mode: 'ask' }, { origin: Y, mode: 'ask' }, { origin: Z, mode: 'always' }]);
    assert(siteVetoed(mixed, X) && siteVetoed(mixed, Y) && !siteVetoed(mixed, Z));
    assert.equal(await quietlyAllowed(mixed, 'claude', 'chrome:Default', X), false, 'ファイルの一覧が「確認する」なら、エージェントの「常に」の行は効かない');
    assert(!previewPolicy(mixed).origins.includes(Y), 'エージェントの一覧が「確認する」なら、ファイルの「常に」の行も効かない');
    assert(previewPolicy(mixed).origins.includes(Z));
    const asked = [];
    const authorize = createBrowserSiteApprovals({ getPrefs: async () => mixed, getAgent: async id => ({ id, label: id }), translate: () => '',
      askPermission: async request => { asked.push(request); return { allow: true, always: true }; }, remember: async () => assert.fail('「確認する」のサイトに「常に」を足さない') });
    await authorize({ sessionId: 'claude', url: `${X}/a`, profile: 'chrome:Default' });
    assert.equal(asked.length, 1); assert.equal(asked[0].canAlways, false, '「確認する」の行があるサイトのカードに「常に」を出さない');
    // エージェントの無い行（設定の許可したサイトが作る）はどのエージェントにも効く
    const anyAgent = { confirmAgentSites: true, agentSitePermissions: [{ origin: Z, mode: 'always' }] };
    assert(validBrowserPref('agentSitePermissions', anyAgent.agentSitePermissions));
    assert(await quietlyAllowed(anyAgent, 'claude', 'chrome:Profile 1', Z) && await quietlyAllowed(anyAgent, 'codex', null, Z));
    assert(!validBrowserPref('agentSitePermissions', Array.from({ length: BROWSER_SITE_LIMIT + 1 }, (_, i) => ({ origin: `https://s${i}.example`, mode: 'ask' }))), '上限を超える一覧は断る');
  }
  t.ok('許可したサイトの統合は厳しい方: どこかが「確認する」なら「常に」の行は効かず、カードにも「常に」を出さない', true);

  // ---- 許可したサイトの書く順: 途中で止まっても、後の値が許していないサイトを通さない（前の値が許していたものも、後で消すなら途中で止める）
  {
    const base = { confirmAgentSites: true, confirmExternalLoads: true };
    const cases = [
      { label: '混ぜた変更', prefs: { ...base, agentSitePermissions: [{ origin: X, mode: 'always', agent: 'claude', profile: 'chrome:Default' }, { origin: Y, mode: 'always' }, { origin: H, mode: 'always', agent: 'codex' }],
        externalSitePermissions: [{ origin: X, mode: 'always' }, { origin: Z, mode: 'ask' }] },
        sites: [{ origin: X, mode: 'ask' }, { origin: Y, mode: 'always' }, { origin: Z, mode: 'always' }, { origin: W, mode: 'always' }] },
      { label: '消す', prefs: { ...base, agentSitePermissions: [{ origin: X, mode: 'always', agent: 'claude' }], externalSitePermissions: [{ origin: X, mode: 'always' }] }, sites: [] },
      { label: '確認するから常に', prefs: { ...base, agentSitePermissions: [{ origin: X, mode: 'always', agent: 'claude', profile: 'chrome:Default' }], externalSitePermissions: [{ origin: X, mode: 'ask' }] },
        sites: [{ origin: X, mode: 'always' }] },
      { label: '常にから確認する（http）', prefs: { ...base, agentSitePermissions: [{ origin: H, mode: 'always', agent: 'codex' }, { origin: Y, mode: 'always' }], externalSitePermissions: [{ origin: Y, mode: 'always' }] },
        sites: [{ origin: H, mode: 'ask' }, { origin: Y, mode: 'always' }] },
    ];
    const agents = ['claude', 'codex'], profiles = [null, 'chrome:Default', 'chrome:Profile 1'], origins = [X, Y, Z, W, H];
    const allowedSet = async prefs => {
      const out = new Set();
      for (const a of agents) for (const p of profiles) for (const o of origins) if (await quietlyAllowed(prefs, a, p, o)) out.add(`${a} ${p} ${o}`);
      for (const o of previewPolicy(prefs).origins) out.add(`file ${o}`);
      return out;
    };
    for (const c of cases) {
      const lists = browserSitesWrites(c.prefs, c.sites);
      assert(!lists.error, `${c.label}: ${lists.error}`);
      const byOrigin = sites => [...sites].sort((a, b) => a.origin.localeCompare(b.origin));
      assert.deepEqual(byOrigin(browserSitesOf(lists)), byOrigin(c.sites), `${c.label}: 仕上がりが頼んだ一覧`);
      const before = await allowedSet(c.prefs);
      const after = await allowedSet({ ...c.prefs, ...lists });
      let prefs = c.prefs;
      for (const step of browserSitesSteps(c.prefs, lists)) {
        prefs = apply(prefs, step);
        for (const key of ['agentSitePermissions', 'externalSitePermissions']) assert(validBrowserPref(key, prefs[key] ?? []), `${c.label}: 途中の ${key} の形`);
        for (const got of await allowedSet(prefs)) assert(after.has(got), `${c.label}: 途中で後の値が許していない ${got} を通す`);
      }
      assert.deepEqual(browserSitesOf(prefs), browserSitesOf(lists), `${c.label}: 全部書いた後`);
      for (const got of after) if (!before.has(got)) assert(sitesLoosen(browserSitesOf(c.prefs), browserSitesOf(lists)), `${c.label}: 緩める変更（${got}）を緩めると判定する`);
    }
    // 変わらないサイトのエージェント・プロフィールごとの行は残る
    const kept = browserSitesWrites(cases[0].prefs, cases[0].sites);
    assert(kept.agentSitePermissions.some(row => row.origin === Y && row.agent === undefined && row.mode === 'always'));
    assert(kept.agentSitePermissions.some(row => row.origin === W && row.agent === undefined) && kept.externalSitePermissions.some(row => row.origin === W), '足したサイトは両方の一覧に入る');
    assert(!browserSitesWrites({}, [{ origin: H, mode: 'always' }]).externalSitePermissions.length, 'http はファイルの読み込みの一覧に入れない');
    assert(browserSitesWrites({}, [{ origin: `${X}/path`, mode: 'always' }]).error && browserSitesWrites({}, [{ origin: X, mode: 'always' }, { origin: X, mode: 'ask' }]).error
      && browserSitesWrites({}, [{ origin: X, mode: 'always', agent: 'claude' }]).error, '形違い・重複・知らない項目は断る');
    assert(browserSitesWrites({}, Array.from({ length: BROWSER_SITE_LIMIT + 1 }, (_, i) => ({ origin: `https://s${i}.example`, mode: 'ask' }))).error, '上限を超えれば断る');
    const full = { agentSitePermissions: Array.from({ length: BROWSER_SITE_LIMIT }, (_, i) => ({ origin: `https://s${i}.example`, mode: 'ask', agent: 'claude' })) };
    assert(browserSitesWrites(full, [...browserSitesOf(full), { origin: W, mode: 'always' }]).error, '一覧の行が上限を超えるなら古い行を押し出さずに断る');
  }
  t.ok('許可したサイトの書く順: 2 つの一覧の途中で止まっても、後の値が許していないサイトを通さない', true);

  // ---- 使用しない: サイトの確認は聞かずに断る。ファイルの外部の読み込みも確認する
  {
    const off = { browserAccess: 'off', confirmAgentSites: true, confirmExternalLoads: true, agentSitePermissions: [{ origin: X, mode: 'always' }] };
    let asked = 0;
    const authorize = createBrowserSiteApprovals({ getPrefs: async () => off, getAgent: async id => ({ id, label: id }), translate: () => '',
      askPermission: async () => { asked++; return { allow: true }; }, remember: async () => {} });
    assert.equal((await authorize({ sessionId: 'claude', url: `${X}/`, profile: 'chrome:Default' })).allow, false, '「常に」の行があっても断る');
    assert.equal(asked, 0, '聞かずに断る');
    assert.equal(previewPolicy(off).confirm, true);
  }
  // pleiad_browser: 窓を閉じるほかは断る
  {
    let blocked = true;
    const bridge = createBrowserBridge({ handoffs: {}, closeWindow: async () => ({ closed: true }), blocked: async () => blocked });
    bridge.useProfiles({ list: () => ({ profiles: [], current: null, busy: null }), use: () => ({ ...ref(work), name: work.name, changed: true }) });
    const server = http.createServer((req, res) => bridge.handle(req, res));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const binding = bridge.open({ origin: `http://127.0.0.1:${server.address().port}`, owner: () => ({ sessionId: 's' }), locale: 'ja' });
      const call = async (name, args) => (await (await fetch(binding.url, { method: 'POST', headers: { ...binding.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result;
      for (const [tool, args] of [['list_browser_profiles', {}], ['use_browser_profile', { profile: 'Profile 1' }], ['hand_to_user', { reason: 'login', message: 'x' }]]) {
        const r = await call(tool, args);
        assert(r.isError && r.content[0].text === agentT('ja', 'browserBridge.off'), `${tool} を断る`);
      }
      assert.equal((await call('close_browser_window', {})).isError, false, '窓を閉じるのは断らない');
      blocked = false;
      assert.equal((await call('use_browser_profile', { profile: 'Profile 1' })).isError, false, '戻せば使える');
      const broken = createBrowserBridge({ blocked: async () => { throw new Error('prefs unreadable'); } });
      broken.useProfiles({ list: () => ({ profiles: [], current: null, busy: null }), use: () => assert.fail('use') });
      const brokenServer = http.createServer((req, res) => broken.handle(req, res));
      await new Promise(resolve => brokenServer.listen(0, '127.0.0.1', resolve));
      try {
        const b = broken.open({ origin: `http://127.0.0.1:${brokenServer.address().port}`, owner: () => ({ sessionId: 's' }), locale: 'ja' });
        const r = (await (await fetch(b.url, { method: 'POST', headers: { ...b.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_browser_profiles', arguments: {} } }) })).json()).result;
        assert(r.isError, '設定が読めなければ断る（閉じる向き）');
        b.close();
      } finally { brokenServer.close(); brokenServer.closeAllConnections(); }
      binding.close();
    } finally { server.close(); server.closeAllConnections(); }
  }
  // 中継: エージェントの接続を切り、新しい接続も断る。戻せばつなげる
  {
    const r = await rig();
    try {
      const url = await r.relay.endpoint('off-1');
      const a = await relayAgent(url);
      r.relay.setBlocked(true);
      const closed = await a.closed;
      assert.equal(closed.code, 1008); assert.equal(closed.reason, 'browser use is off');
      assert.equal(await refused(await r.relay.endpoint('off-1')), true, '新しい接続も断る');
      r.relay.setBlocked(false);
      const again = await relayAgent(await r.relay.endpoint('off-1'));
      assert.equal((await again.cmd('Browser.getVersion')).result?.product, 'Chrome/154.0.8037.97', '戻せばつなげる');
      again.close();
    } finally { await r.stop(); }
  }
  // ops: エージェントのプロフィール・ダウンロードの道具を断る。人の画面は断らない
  {
    const prefs = { browserAccess: 'off', confirmAgentSites: true, confirmExternalLoads: true };
    const choice = createProfileChoice({ list: async () => [personal, work], peek: () => ({}), save: async () => {}, getPrefs: async () => prefs });
    const deps = { locale: 'ja', prefs: async () => prefs, chromeProfiles: choice, modeOf: async () => MODES.ask,
      chrome: { status: () => ({ state: 'off' }), downloads: { list: () => [], wait: async () => {} } } };
    const me = bound('s');
    for (const [op, args] of [['browser.listProfiles', {}], ['browser.useProfile', { profile: 'Profile 1' }], ['browser.listDownloads', {}]]) {
      assert.equal((await registry.invoke(me, op, args, deps)).code, 'BROWSER_OFF', `${op} を断る`);
    }
    assert.equal((await registry.invoke(human, 'browser.listProfiles', {}, deps)).ok, true, '人の画面は一覧を読める');
    assert.equal((await registry.invoke(human, 'browser.listDownloads', { sessionId: 's' }, deps)).ok, true, '人の画面はダウンロードを読める');
    prefs.browserAccess = undefined;
    assert.equal((await registry.invoke(me, 'browser.listProfiles', {}, deps)).ok, true, '確認するに戻せば使える');
  }
  t.ok('使用しない: サイトの確認・pleiad_browser・中継・ops のどれでも断る。窓を閉じる・人の画面は断らない', true);

  // ---- 使ってよいプロフィール
  assert.equal(chromeProfilesError(null), null, 'null は全部');
  assert(chromeProfilesError([]), '空は断る（最後の 1 つは外せない）');
  assert(chromeProfilesError([ref(work), ref(work)]), '重複は断る');
  assert(chromeProfilesError([{ browser: 'chrome', dir: '../evil' }]), '形違いは断る');
  assert(chromeProfilesError(Array.from({ length: CHROME_PROFILE_LIMIT + 1 }, (_, i) => ({ browser: 'chrome', dir: `Profile ${i + 1}` }))), '上限を超えれば断る');
  assert(chromeProfilesError([ref(work)], ref(personal)), '新しい会話のプロフィールを含まなければ断る');
  assert.equal(chromeProfilesError([ref(work), ref(personal)], ref(personal)), null);
  assert.equal(allowedProfileKeys({}), null);
  assert.deepEqual([...allowedProfileKeys({ chromeProfiles: [ref(work), { browser: 'chrome', dir: '../evil' }] })], ['chrome:Profile 1']);
  assert.deepEqual([...allowedProfileKeys({ chromeProfiles: 'broken' })], [], '壊れた値は全部ではなく、どれも使えない');
  assert(profileAllowed(allowedProfileKeys({ chromeProfiles: [ref(work)] }), work), '一覧の行（name 付き）も鍵で見る');
  assert(profileAllowed(allowedProfileKeys({ chromeProfiles: [ref(work)] }), 'chrome:Profile 1'));
  assert(!profileAllowed(allowedProfileKeys({ chromeProfiles: [ref(work)] }), personal) && !profileAllowed(new Set(), null));
  assert(profilesLoosen([ref(work)], null) && profilesLoosen([ref(work)], [ref(work), ref(side)]) && !profilesLoosen(null, [ref(work)]) && !profilesLoosen([ref(work), ref(side)], [ref(work)]));
  {
    const meta = new Map([['a', {}], ['parent', { chromeProfile: ref(personal) }], ['child', {}], ['child2', {}], ['b', {}]]);
    let rows = [personal, work, side];
    const prefs = { chromeProfiles: [ref(side), ref(work)], chromeNewProfile: ref(personal) };
    const choice = createProfileChoice({ list: async () => rows, peek: id => meta.get(id), save: async (id, p) => { meta.get(id).chromeProfile = p; }, getPrefs: async () => prefs });
    const dirs = list => list.profiles.map(p => p.dir);
    assert.deepEqual(dirs(await choice.list({ sessionId: 'a', by: 'agent' })), ['Profile 1', 'Profile 2'], 'エージェントの一覧に外のものを出さない');
    assert.deepEqual(dirs(await choice.list({ sessionId: 'a', by: 'agent', all: true })), ['Profile 1', 'Profile 2'], 'エージェントは all でも外のものを読めない');
    const all = await choice.list({ by: 'human', all: true });
    assert.deepEqual(all.profiles.map(p => [p.dir, p.allowed]), [['Default', false], ['Profile 1', true], ['Profile 2', true]], '人の設定の画面は外のものも allowed: false で読める');
    assert.deepEqual(dirs(await choice.list({ by: 'human' })), ['Profile 1', 'Profile 2']);
    for (const by of ['agent', 'human']) await assert.rejects(choice.use({ sessionId: 'a', profile: '個人', by }), e => e.code === 'NOT_ALLOWED');
    await assert.rejects(choice.use({ sessionId: 'a', profile: 'Missing', by: 'agent' }), e => e.code === 'NOT_ALLOWED', '絞っていれば、PC に無い名前も外の名前と同じ答え（外のプロフィールの有無を試せない）');
    assert.equal(meta.get('a').chromeProfile, undefined, '断ったら書かない');
    assert.equal((await choice.use({ sessionId: 'a', profile: '副', by: 'agent' })).changed, true);
    await choice.startNew('new-1');
    assert.equal(choice.current('new-1'), null, '新しい会話の既定が外なら選ばない');
    assert.deepEqual(choice.profileFor('new-1'), ref(work), '窓は PC にある使ってよいものの最初で開く');
    assert.deepEqual(choice.profileFor('parent'), ref(work), '前に選んだものが外なら、その窓も開かない');
    assert.equal((await choice.list({ sessionId: 'parent', by: 'agent' })).current.dir, 'Profile 1', '一覧の current も実際に開くもの');
    await choice.inherit('parent', 'child');
    assert.equal(choice.current('child'), null, '委譲の子に外のものを写さない');
    prefs.chromeNewProfile = ref(side);
    await choice.inherit('parent', 'child2');
    assert.deepEqual(choice.current('child2'), ref(side), '写せなければ新しい会話の既定');
    choice.used('b', ref(personal)); await tick();
    assert.equal(choice.current('b'), null, 'Chrome の最後に使ったものが外なら覚えない');
    choice.used('b', ref(work)); await tick();
    assert.deepEqual(choice.current('b'), ref(work));
    // 人が一覧を広げた・狭めた（サーバーは保存のたびに setAllowed を呼ぶ）
    prefs.chromeProfiles = null; choice.setAllowed(prefs);
    assert.deepEqual(choice.profileFor('parent'), ref(personal), '全部に戻せば選んだものを使う');
    await tick();
    prefs.chromeProfiles = [ref(side)]; choice.setAllowed(prefs);
    assert.deepEqual(choice.profileFor('b'), ref(side), '狭めたらすぐ効く（PC の一覧を読み直す前でも）');
    rows = [personal];
    await choice.list({ by: 'human' });
    assert.deepEqual(choice.profileFor('b'), ref(side), 'PC に無くても使ってよいものの中で開く（外のものは開かない）');
    // ops: 外のものは PROFILE_NOT_ALLOWED
    rows = [personal, work, side];
    const deps = { locale: 'ja', prefs: async () => prefs, chromeProfiles: choice, chrome: { status: () => ({ state: 'off' }) }, modeOf: async () => MODES.ask };
    const refusedUse = await registry.invoke(bound('a'), 'browser.useProfile', { profile: 'Profile 1' }, deps);
    assert.equal(refusedUse.code, 'PROFILE_NOT_ALLOWED', JSON.stringify(refusedUse));
    assert((await registry.invoke(human, 'browser.useProfile', { sessionId: 'a', profile: 'Default' }, deps)).code === 'PROFILE_NOT_ALLOWED', '人の切り替えも外は断る（広げるのは設定）');
    const listed = await registry.invoke(human, 'browser.listProfiles', { all: true }, deps);
    assert(listed.ok && listed.result.profiles.length === 3 && listed.result.profiles.filter(p => p.allowed).length === 1, JSON.stringify(listed));
    assert.equal((await registry.invoke(bound('a'), 'browser.listProfiles', { all: true }, deps)).result.profiles.length, 1);
  }
  t.ok('使ってよいプロフィール: 外のものは一覧に出さず・選べず・写さず・覚えず、窓も中のもので開く', true);

  // ---- AI は承認なしに緩められない。狭める向きは承認なしで通る
  {
    const f = fake({ confirmAgentSites: true });
    const r = await set(bound('ask'), f, 'browserAccess', 'always');
    assert(r.ok && r.pending === true && f.log.approvals[0].change.loosens === true && f.log.writes.length === 0, JSON.stringify(r));
    assert.equal((await set(unbound, f, 'browserAccess', 'always')).code, 'NEEDS_UI', '束縛の無い AI は緩められない');
    assert.equal(browserAccessOf(f.prefs), 'ask');
    await f.allow();
    assert.equal(browserAccessOf(f.prefs), 'always', '人が許可すれば書く');
    const narrow = await set(bound('ask'), f, 'browserAccess', 'off');
    assert(narrow.ok && !narrow.pending && browserAccessOf(f.prefs) === 'off' && f.log.approvals.length === 1, '使用しないにするのは承認なし');
    const back = await set(bound('ask'), f, 'browserAccess', 'ask');
    assert(back.pending && browserAccessOf(f.prefs) === 'off', '使用しないから戻すのも承認');
    assert.equal((await set(human, f, 'browserAccess', 'never')).code, 'INVALID');
  }
  {
    const f = fake({ confirmAgentSites: true, agentSitePermissions: [{ origin: Y, mode: 'always', agent: 'claude' }] });
    const add = await set(bound('ask'), f, 'browserSites', [{ origin: Y, mode: 'always' }, { origin: X, mode: 'always' }]);
    assert(add.pending && f.log.approvals[0].change.loosens === true && f.log.writes.length === 0, '「常に許可」のサイトを足すのは承認');
    const up = await set(bound('ask'), fake({ confirmAgentSites: true, externalSitePermissions: [{ origin: X, mode: 'ask' }] }), 'browserSites', [{ origin: X, mode: 'always' }]);
    assert(up.pending, '「確認する」を「常に許可」にするのは承認');
    const down = await set(bound('ask'), f, 'browserSites', [{ origin: Y, mode: 'ask' }]);
    assert(down.ok && !down.pending && JSON.stringify(browserSitesOf(f.prefs)) === JSON.stringify([{ origin: Y, mode: 'ask' }]), '「確認する」に戻すのは承認なし');
    assert.equal((await set(unbound, f, 'browserSites', [{ origin: Y, mode: 'always' }])).code, 'NEEDS_UI');
    assert.equal((await set(human, f, 'browserSites', [{ origin: 'ftp://x', mode: 'always' }])).code, 'INVALID');
  }
  {
    const f = fake({ chromeProfiles: [ref(work)], chromeNewProfile: ref(work) });
    assert((await set(bound('ask'), f, 'chromeProfiles', null)).pending, '全部に戻すのは承認');
    assert((await set(bound('ask'), f, 'chromeProfiles', [ref(work), ref(side)])).pending, 'プロフィールを足すのは承認');
    assert.equal(f.log.writes.length, 0);
    assert.equal((await set(bound('ask'), f, 'chromeNewProfile', ref(side))).code, 'INVALID', '新しい会話のプロフィールで外のものを選ばせない（write で広げる抜け道）');
    assert.equal((await set(human, f, 'chromeProfiles', [ref(side)])).code, 'INVALID', '新しい会話のプロフィールを外す一覧は断る');
    assert.equal((await set(human, f, 'chromeProfiles', [])).code, 'INVALID', '最後の 1 つは外せない');
    const g = fake({});
    const narrow = await set(bound('ask'), g, 'chromeProfiles', [ref(work)]);
    assert(narrow.ok && !narrow.pending && g.prefs.chromeProfiles.length === 1, '狭めるのは承認なし');
  }
  {
    const f = fake({ computerUse: { enabled: true, allowAllApps: false } });
    const r = await set(bound('ask'), f, 'computerUse', { access: 'always' });
    assert(r.pending && f.log.approvals[0].change.loosens === true && f.log.writes.length === 0, 'コンピューターを常に許可にするのは承認');
    const off = await set(bound('ask'), f, 'computerUse', { access: 'off' });
    assert(off.ok && !off.pending && f.prefs.computerUse.enabled === false && f.prefs.computerUse.allowAllApps === false, '使用しないにするのは承認なし');
    assert((await set(bound('ask'), f, 'computerUse', { access: 'ask' })).pending, '使用しないから戻すのは承認');
    assert.equal((await set(human, f, 'computerUse', { access: 'off', enabled: true })).code, 'INVALID', '権限と食い違うスイッチは断る');
  }
  t.ok('AI は承認なしに緩められない（権限・許可したサイト・プロフィール・コンピューター）。狭める向きは承認なし', true);
}
