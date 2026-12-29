import { createCandidateUsage } from '../lib/routing-candidate-usage-stub.mjs';
// 画面のアカウントごとのモデル一覧・表示・選択:
//   - web/delegation-routing-view.mjs: routingLine / skippedPhrase / routingFailureView / retryOptions が account を modelName へ渡す
//   - bot のページ（web/ui/channels/BotPage.tsx）: 候補のアカウントごとの語彙とモデルの保存、接続先の再取得。tests/browser/bot-model-pick.mjs が見る。
//     作るのは 3 段（名前 → 色 → 人格）で bots.create を 1 回だけ呼び、DM へ移る
//     互換の接続先: 候補と見出しに接続先の名前、消えた・使えない接続先は一文で知らせる
//   - web/ui/channels/ChannelComposer.tsx: 宛先・設定のチップを持たず、語彙を取りに行かない
//   - web/history-pane.mjs / web/client.mjs: 作業の詳細（読むだけの筋）の発言者のモデル名は、会話のアカウントの一覧で引く
import assert from 'node:assert/strict';
import { lang, setLanguage, t as tr } from '../../web/i18n.mjs';
import { modelDisplayName } from '../../web/composer-labels.mjs';
import { routingLine, skippedPhrase, parseRoutingFailure, routingFailureView, retryOptions } from '../../web/delegation-routing-view.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { COMPOSER_PARTS, rememberComposerTemplate } from '../../web/composer/composer.mjs';
import { el } from '../../web/dom.mjs';
import { N, stubPickerGeometry } from '../lib/dom-stub.mjs';
import { keepProps } from '../lib/keep-props.mjs';
import { botCandidates, botRoutingDefaults, botRoutingPlaceholder } from '../../core/bots/routing.mjs';
import { parseCandidate } from '../../core/delegation-routing.mjs';
import { withReactHistory, historyBodies } from '../lib/history-react.mjs';
import { createMainHistory, mountHistoryView } from '../../web/conversation-presentation.mjs';
import { createClientWorkDetail } from '../../web/work-detail.mjs';
import { createDelegateCards } from '../../web/history/delegate-cards.mjs';

export const name = 'web-account-models';
export const title = '画面: 委譲設定・委譲表示・bot ページ・スレッド入力欄のアカウント別モデル一覧';

function createBotIdentity({ name, namePlaceholder, persona: personaLabel, personaPlaceholder, personaTitle }) {
  const nameIn = el('input', 'bp-name');
  nameIn.id = 'botName';
  nameIn.setAttribute('aria-label', name);
  nameIn.placeholder = namePlaceholder;
  const persona = el('textarea', 'bp-persona');
  persona.id = 'botPersona';
  persona.setAttribute('aria-label', personaLabel);
  persona.placeholder = personaPlaceholder;
  const personaBlock = el('div', 'bp-blk');
  personaBlock.append(el('h4', null, personaTitle), persona);
  return { nameIn, persona, personaBlock };
}

const tick = () => new Promise((r) => setImmediate(r));

function botRoutingView(bot) {
  const defaults = botRoutingDefaults(bot);
  const settings = bot.settings ?? defaults;
  return {
    defaults, settings, placeholder: botRoutingPlaceholder({ ...bot, routing: bot.settings }),
    candidates: botCandidates(settings).map(candidate => ({ candidate, ...parseCandidate(candidate, { allowDefault: true }), usable: true })),
    accounts: { claude: [{ account: '' }, { account: 'verified', name: 'verified' }, { account: 'plain', name: 'plain' }] },
    endpoints: { claude: [{ id: 'ep-good', name: '社内 gateway', kind: 'anthropic', state: 'ready', models: ['glm-5'], roles: { main: 'glm-5' } }] },
  };
}

function routingPrimary(settings) {
  const { backend, model, account, endpoint } = parseCandidate(botCandidates(settings)[0], { allowDefault: true });
  return { backend, model: model ?? '', account: account ?? '', endpoint: endpoint ?? '', settings };
}

const candidateChip = view => view.querySelector('.rt-picker-chip');
const candidateOption = (view, key) => view.querySelector('.rt-picker').querySelectorAll('button').find(b => b.dataset?.key === key);

/** web/client.mjs の connChoices と同じ形の取得口（CLI のログイン + アカウント 2 つ + 互換の接続先 1 つ。失敗している接続先 failed-ep も 1 つ） */
function connChoicesFake() {
  const EPS = [
    { id: 'ep-good', name: '社内 gateway', kind: 'anthropic', baseUrl: 'https://gw.example', ready: true, models: ['glm-5'], modelInfo: {}, roles: { main: 'glm-5' } },
    { id: 'failed-ep', name: '壊れた接続先', kind: 'anthropic', baseUrl: 'https://bad.example', ready: false, models: [], modelInfo: {}, roles: {} },
  ];
  return {
    load: async () => {},
    accounts: (backend, value) => (backend !== 'claude' ? null : [
      { value: '', label: 'CLI のログイン', hint: '公式', isDefault: true },
      { value: 'verified', label: 'verified', hint: '公式' },
      { value: 'plain', label: 'plain', hint: '公式' },
      ...(value && !['verified', 'plain'].includes(value) ? [{ value, label: '削除された接続先', hint: '選び直してください', gone: true }] : []),
    ]),
    endpointView: (backend, selected) => {
      if (backend !== 'claude') return null;
      const row = EPS.find((e) => e.id === selected) ?? null;
      return {
        selected, row, lost: null, roleNames: [],
        options: [
          { value: '', label: 'CLI のログイン', sub: '公式', isDefault: true },
          ...EPS.map((e) => ({ value: e.id, label: e.name, sub: e.baseUrl, warn: e.ready === false, isDefault: e.id === 'ep-good' })),
          ...(selected && !row ? [{ value: selected, label: '削除された接続先', sub: '選び直してください', gone: true }] : []),
        ],
        manage: null,
      };
    },
    hasAccounts: (backend) => backend === 'claude',
  };
}

export default async function (t) {
  const prevLang = lang;
  await setLanguage('ja');

  // 差し替える項目は、元の記述を控えて finally で戻す。元から無かった項目は delete する
  // （値 undefined で残すと、同じ worker で後に流れる suite の `in` の判定が「ある」と読む）
  const restores = [
    keepProps(document, ['getElementById', 'createElement', 'createTextNode', 'createRange', 'createTreeWalker', 'body', 'dispatchEvent', 'addEventListener', 'removeEventListener', 'visibilityState', 'documentElement', 'activeElement']),
    keepProps(N.prototype, ['click', 'focus', 'getBoundingClientRect', 'closest', 'matches', 'cloneNode', 'nodeType', 'parentElement']),
    keepProps(globalThis, ['NodeFilter', 'getComputedStyle', 'MutationObserver', 'getSelection', 'requestAnimationFrame', 'window', 'innerHeight', 'matchMedia', 'addEventListener', 'removeEventListener', 'CSS', 'localStorage']),
  ];
  // 差し替えた関数の中から呼ぶ元の実装
  const saved = {
    createElement: document.createElement,
    matches: N.prototype.matches,
    parentElementDesc: Object.getOwnPropertyDescriptor(N.prototype, 'parentElement'),
  };

  try {
    N.prototype.click = function () { this.onclick?.({ target: this }); this.dispatchEvent({ type: 'click', target: this }); };
    N.prototype.focus = function () { if (!this.disabled) document.activeElement = this; };
    N.prototype.getBoundingClientRect = function () { return { left: 10, top: 100, bottom: 130, right: 120, width: 110, height: 30 }; };
    N.prototype.closest = function (sel) {
      let x = this;
      while (x) { if (typeof x.matches === 'function' && x.matches(sel)) return x; x = x.parent; }
      return null;
    };
    N.prototype.matches = function (sel) {
      const m = /^\[([a-z0-9_-]+)\]$/.exec(String(sel).trim());
      if (m) return m[1] === 'id' ? Boolean(this.attrs.id) : m[1] in this.attrs;
      return saved.matches.call(this, sel);
    };
    N.prototype.cloneNode = function cloneNode(deep = false) {
      const copy = new N(this.tagName.toLowerCase());
      copy.attrs = { ...this.attrs };
      copy.style.removeProperty = (k) => { delete copy.style[k]; };
      copy._text = this._text;
      copy._html = this._html;
      if ('hidden' in this) copy.hidden = this.hidden;
      if ('value' in this) copy.value = this.value;
      if ('selectionStart' in this) copy.selectionStart = this.selectionStart;
      if ('selectionEnd' in this) copy.selectionEnd = this.selectionEnd;
      if (typeof this.setSelectionRange === 'function') copy.setSelectionRange = this.setSelectionRange;
      if (typeof this.setRangeText === 'function') copy.setRangeText = this.setRangeText;
      if (deep) for (const c of this.children) copy.append(typeof c.cloneNode === 'function' ? c.cloneNode(true) : { ...c, parent: null });
      return copy;
    };
    if (!saved.parentElementDesc) Object.defineProperty(N.prototype, 'parentElement', { configurable: true, get() { return this.parent; } });
    N.prototype.nodeType = 1;
    globalThis.getComputedStyle = () => ({ lineHeight: '22px', paddingTop: '4px', paddingBottom: '4px' });
    globalThis.MutationObserver = class {
      constructor() { this.q = []; }
      observe(target) {
        for (const m of ['append', 'prepend', 'replaceChildren', 'insertBefore']) {
          const orig = target[m];
          target[m] = (...a) => { this.q.push({ type: 'childList', target }); return orig.apply(target, a); };
        }
      }
      disconnect() {}
      takeRecords() { return this.q.splice(0); }
    };
    globalThis.getSelection = () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {} });
    globalThis.requestAnimationFrame = () => 0;
    globalThis.NodeFilter = { SHOW_TEXT: 4 };
    document.body = el('body');
    document.createRange = () => {
      let node = null;
      return { selectNodeContents(n) { node = n; }, setStart() {}, setEnd() {}, toString() { return node?.textContent ?? ''; } };
    };
    document.createTreeWalker = (rootNode) => {
      const nodes = [];
      const walk = (n) => { for (const c of n.children ?? []) { if (c.nodeType === 3) nodes.push(c); walk(c); } };
      walk(rootNode);
      let i = 0;
      return { nextNode: () => nodes[i++] ?? null };
    };
    document.createElement = (t) => {
      const n = saved.createElement(t);
      n.style.removeProperty = (k) => { delete n.style[k]; };
      return n;
    };
    document.createTextNode = (s) => ({ nodeValue: String(s), textContent: String(s), outerHTML: String(s), nodeType: 3, parent: null, children: [], dataset: {}, matches: () => false, contains: () => false });
    const docListeners = new Map();
    document.addEventListener = (type, fn) => { const list = docListeners.get(type) ?? []; list.push(fn); docListeners.set(type, list); };
    document.removeEventListener = (type, fn) => { if (docListeners.has(type)) docListeners.set(type, docListeners.get(type).filter((f) => f !== fn)); };
    document.dispatchEvent = (ev) => { for (const fn of docListeners.get(ev.type) ?? []) fn(ev); return true; };
    document.visibilityState = 'visible';
    document.documentElement = { clientWidth: 1024 };
    globalThis.window = { innerHeight: 800, innerWidth: 1024 };
    globalThis.innerHeight = 800;
    globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    globalThis.addEventListener = () => {};
    globalThis.removeEventListener = () => {};
    globalThis.CSS = { escape: (s) => String(s) };
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

    // ---- 2. delegation-routing-view.mjs: names.model に account が渡る
    {
      const seen = [];
      const names = {
        backend: (id) => ({ claude: 'Claude' })[id] ?? id,
        model: (b, m, account = '') => {
          seen.push([b, m, account]);
          if (b === 'claude' && m === 'claude-mythos-5-2' && account === 'verified') return 'Mythos 5.2';
          if (b === 'claude' && m === 'sonnet') return 'Sonnet';
          return m;
        },
      };
      const rLine = routingLine({
        mode: 'auto', kind: 'design', judge: 'none', fallback: 'same_level', signals: {}, difficulty: 'high',
        baseTier: 't4', tier: 't4',
        target: { backend: 'claude', model: 'claude-mythos-5-2', account: 'verified' },
        skipped: [{ candidate: 'claude@plain:sonnet', reason: 'quota_high', account: 'plain', window: { label: '週次', usedPercent: 84 } }],
      }, names);
      assert.ok(rLine.includes('Mythos 5.2') && rLine.includes('Sonnet'));
      assert.ok(seen.some(([b, m, a]) => b === 'claude' && m === 'claude-mythos-5-2' && a === 'verified'), JSON.stringify(seen));
      assert.ok(seen.some(([b, m, a]) => b === 'claude' && m === 'sonnet' && a === 'plain'), JSON.stringify(seen));

      seen.length = 0;
      const failText = '使える委譲先がありません（種類 design、難しさ mid）。飛ばした候補:\n- claude@verified:claude-mythos-5-2 [verified] (t4): quota_full 週次 100%';
      const parsed = parseRoutingFailure(failText);
      const [candidate] = routingFailureView(parsed, { names }).candidates;
      assert.ok(candidate.name.includes('Mythos 5.2'), candidate.name);
      assert.ok(seen.some(([b, m, a]) => b === 'claude' && m === 'claude-mythos-5-2' && a === 'verified'), JSON.stringify(seen));

      seen.length = 0;
      const [option] = retryOptions([{ candidate: 'claude@verified:claude-mythos-5-2',
        backend: 'claude', model: 'claude-mythos-5-2', account: 'verified', accountLabel: 'verified', windows: [] }], names);
      assert.ok(option.name.includes('Mythos 5.2'));
      assert.ok(seen.some(([b, m, a]) => b === 'claude' && m === 'claude-mythos-5-2' && a === 'verified'), JSON.stringify(seen));
      t.ok('delegation-routing-view: 結果行・省略理由・失敗内訳・やり直し候補で model(b, m, account) へ account を渡す', true);
    }

    // ---- bot のページ・スレッドの入力欄は React へ移した（web/ui/channels/BotPage.tsx・ChannelComposer.tsx）。
    // アカウント別の語彙・モデルの保存・互換の接続先・スレッド入力欄の配線は tests/browser/bot-model-pick.mjs と tests/browser/react-bot-page.test.tsx が見る

    // ---- 作業の詳細（読むだけの筋）の発言者のモデル名は、会話のアカウントの一覧で引く（最後に読んだ別アカウントの一覧で引かない）
    await withReactHistory(async () => {
      const asked = [];
      // 一覧の行の名前が、id の形から読んだ名前（Mythos 5.2）と違う形にして、どの一覧で引いたかを見分ける
      const vocabs = {
        verified: { models: { 'claude-mythos-5-2': { label: 'Mythos 5.2（一覧の名前）' } } },
        plain: { models: { sonnet: { label: 'Sonnet 5.5' } } },
      };
      const deps = {
        bg: { scope: null },
        state: { current: 'target', stopping: new Set() }, thread: document.querySelector('main'), log: document.body,
        $: () => document.body, sessionStore: {}, historyBodies: historyBodies(), mountHistoryView,
        systemHistoryNode: () => undefined, subagentToolsOf: () => new Set(), activeBackendId: () => 'claude',
        itemAccount: item => item.account, syncWorkEntry() {}, stripActions() {},
        aiMsg: () => {
          const node = el('div', 'm ai');
          node.innerHTML = '<div class="who"><span></span></div>';
          return node;
        },
        cachedVocabFor: (backend, account) => { asked.push([backend, account]); return vocabs[account] ?? null; },
      };
      const { mainView } = createMainHistory(deps);
      const pane = mainView.historyPane;
      const speak = (account, source = pane) => {
        const { node } = source.historyRow({ role: 'assistant', model: 'claude-mythos-5-2', toolCalls: [] }, { readonly: true, backend: 'claude', account });
        return node.querySelector('.who > span:not(.row-be)')?.textContent ?? '';
      };
      t.ok('読むだけの筋: 発言者のモデル名は、会話のアカウントの一覧の名前で出す', speak('verified') === 'Mythos 5.2（一覧の名前）' && asked.at(-1)?.join('|') === 'claude|verified', JSON.stringify(asked));
      t.ok('読むだけの筋: 一覧に無いモデルは、そのアカウントの一覧でも別のアカウントの一覧の名前を借りず、id の形から読む', speak('plain') === 'Mythos 5.2' && asked.at(-1)?.join('|') === 'claude|plain', JSON.stringify(asked));
      asked.length = 0;
      const mainRow = pane.historyRow({ role: 'assistant', model: 'claude-mythos-5-2', toolCalls: [] }, { backend: 'claude', account: 'verified' });
      t.ok('読むだけの筋でない行（メインパネル）は発言者の名前を替えず、一覧も引かない',
        (mainRow.node.querySelector('.who > span:not(.row-be)')?.textContent ?? '') === '' && asked.length === 0, JSON.stringify(asked));

      // 進行中のターンの名札は、次のターンの予約（composerSelection）ではなく今の会話の backend のまま
      const liveDeps = {
        ...deps,
        state: { ...deps.state },
        selectedBackend: () => 'codex',
        aiMsg: (opts = {}) => {
          const node = el('div', 'm ai');
          node.dataset.backend = opts.backend ?? deps.activeBackendId();
          node.innerHTML = '<div class="who"><span></span></div>';
          return node;
        },
      };
      const live = createMainHistory(liveDeps).mainView;
      const liveRow = live.liveTurn.ensureTurnEl();
      t.ok('ターンの途中で次を予約しても、返事の名札は今のエージェント', liveRow.dataset.backend === 'claude', liveRow.dataset.backend);
      live.dispose();

      const child = createClientWorkDetail(deps).createModalChildView({
        childId: 'c', backend: 'claude', account: 'verified',
      }, el('div'));
      t.ok('子の会話は子のアカウントを使い、行で指定された場合はそちらを使う',
        speak('', child.historyPane) === 'Mythos 5.2（一覧の名前）' && speak('plain', child.historyPane) === 'Mythos 5.2');
      vocabs.verified.modes = { test: { label: '委譲先の承認モード' } };
      const card = el('div'), scope = { hostId: 'a'.repeat(26) };
      card.dataset.taskId = 'pinned';
      const tasks = new Map([['pinned', { mode: 'test', account: 'plain' }]]);
      const cards = createDelegateCards({
        cachedVocabFor: deps.cachedVocabFor, cardCtx: new WeakMap([[card, { scope }]]),
        taskIndex: { forScope: value => value === scope ? tasks : new Map() },
      });
      const facts = cards.pinnedFacts(card, { target: { backend: 'claude', account: 'verified' } });
      t.ok('固定の委譲の承認モードは委譲先のアカウントの名前を使う', facts.mode === '委譲先の承認モード');
      child.dispose();
      mainView.dispose();
    })(t);
  } finally {
    for (const restore of restores) restore();
    await setLanguage(prevLang);
  }
}
