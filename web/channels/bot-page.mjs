// bot のページと作成（W4。・docs/specs/host.md「bot のページ」・承認済みのモック 05）。
// #channelsBody の中に section#botView.bot-page を作る。見せるのは show({ kind: 'bot', id }) のとき。
// id が 'new' なら作る 3 段（名前 → 色 → 人格。エージェント・モデル・承認モードは既定。作ったら DM を開く）。
//
// 設定は Chats の入力欄と同じ程度に簡単にする:
//   名前・色（顔を押すと 8 色の面）・人格（自由文）… 離れたときに bots.update。前の版の絵文字・画像は保存に残すが読まない
//   エージェント・モデル・接続先・思考の強さ … 委譲の設定と共通の候補の選択。bots.setRouting
//   承認モード … 入力欄と同じ選択（renderMode）。bots.setMode（人だけ）
//   接続先 … モデルの面の「接続先」の行（入力欄と同じ 1 つの一覧: CLI のログイン → 登録したアカウント → 互換の接続先。週の使用量は公式の枠の行だけ）。
//     bots.setAccount（人だけ）。そのエージェントが接続先を選べ（capabilities.accounts・compatEndpoints。
//     Claude はトークン・Codex などは資格情報）、登録があるか bot が選んでいるときだけ出す。「既定」の札は新しい会話の既定の印なので出さない
//   触れてよいフォルダー … 行（パス・読み書き/読み取り）と［フォルダーを足す］。bots.update の folders（置き換え）
//     実際に書き込みの範囲を限れないモード（範囲 full: Claude の Bypass・Codex の Bypass・Antigravity）だけ「すべてのフォルダー」で非活性（計画 §7.2-2）
//   他の会話に送る … スイッチ（既定 ON）。bots.update の sendToOthers
//   毎晩、記憶を整理する … スイッチ（新しい bot は既定 ON）。bots.update の memory.autoLearn（設定の「記憶」からはここへ来る）
// 右に記憶の一覧（memory-list.mjs）と今週の使用量。操作はすべて host.invoke(op, args)。出来事は botsChanged・memoryChanged・channelsChanged。
// 認証・1 日の上限・長い注記は出さない（接続先は、どれで動くかを選ぶ行だけ。登録・トークン・資格情報・互換の接続先は設定の各エージェントの「接続先」）。
import { el, svgEl } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { createRoutingLevels } from '../routing-levels.mjs';
import { applyPatch } from '../delegation-settings.mjs';
import { moreIcon } from '../icons.mjs';
import { isComposingKey } from '../keyboard.mjs';
import { runMark } from '../arc.mjs';
import { backendLogo } from '../side.mjs';
import { panel, renderMode, folderBrowser, isDanger, resolvedModel, connShown } from '../composer-controls.mjs';
import { compatModelLabel } from '../compat-models.mjs';
import { createMemoryList } from './memory-list.mjs';
import { botIcon } from './bot-icon.mjs';
import { foldRow } from './fold-row.mjs';
import * as M from './bot-model.mjs';

// 線画（composer-controls.mjs のチップと同じ。あちらは内部の定数）
const SHIELD = ['M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z'];
const WARN = ['M12 3.5l9.5 16.5h-19z', 'M12 10v4.5M12 17.2v.3'];
const CARET = ['M7 10l5 5 5-5'];
const FOLDER_ADD = ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M12 11v5M9.5 13.5h5'];
const LOCK = ['M7 11V8a5 5 0 0 1 10 0v3', 'M6 11h12v9H6z'];
const REPLY = ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 6 6v3'];
const PENCIL = ['m15 4 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14z'];
const PLAY = ['M8 5l11 7-11 7z'];

function glyph(paths, cls = 'i') {
  const svg = svgEl('svg', { class: cls, viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  for (const d of paths) svg.append(svgEl('path', { d }));
  return svg;
}
const caret = () => { const g = glyph(CARET); g.classList.add('caret'); return g; };
const message = (e) => (e && typeof e === 'object' && 'message' in e ? e.message : String(e));
const show = (node, on) => { node.hidden = !on; };
// 8 色の名前（作る順: 青 → 橙 → 緑 → 桃 → 紫 → 黄 → 青緑 → 赤）
// i18n-dynamic: channels:bot.color.
const COLOR_NAMES = ['blue', 'orange', 'green', 'pink', 'purple', 'yellow', 'teal', 'red'].map((k) => `channels:bot.color.${k}`);

export function createBotPage(host) {
  const body = document.getElementById('channelsBody');
  if (!body) return {};

  const S = {
    id: null,             // 見せている bot の id。'new' = 作る画面
    bot: null,            // bots.get の行（Bot + state）
    draft: null,          // 作る 3 段の下書き（M.newDraft）。{ step, name, color, persona }
    v: null,              // 今の backend の語彙 { modes, models, efforts }
    vocab: new Map(),     // backend → { modes, models, efforts: Map<model, efforts> }
    bots: new Map(),      // id → Bot（記憶の出どころの字に使う）
    channels: new Map(),  // id → Channel
    sessions: () => new Map((host.state?.sessions ?? []).map((s) => [s.id, s])),
    gone: false,
    connAsked: new Set(), // 接続先の候補（アカウント・互換）を読み始めた backend（host.conn.load。登録が変わったら捨てる）
    connDone: new Set(),  // 読み終えた backend（読み終えるまでは「削除された接続先」と見せない）
    seq: 0,
    chain: Promise.resolve(),   // 保存を 1 本ずつ流す（続けて押しても順番を保つ）
  };
  // メインの頭（#channelsView > .top）は、ほかの面と同じ頭の行のまま使う。bot のページを見せている間は、題（汎用の「Channels」）の代わりに
  // bot の名前の欄、右に ⋮ を置く（docs/design-system.md「メインの頭」。承認済み（2026-11-26））。h2 は読み上げにだけ残す。
  // 流れの部品が show/hide で見出しを替える順（流れ → 自分）の後に付け外しする。頭は流れの有無で置き場所が動くので、その都度引く
  const topEl = () => document.getElementById('channelsPageTitle')?.closest('.top') ?? null;
  const navigate = host.navigate;
  const vm = () => S.bot;
  const unlimited = () => M.foldersUnlimited(S.v?.modes?.[vm()?.mode]);

  // ---------------------------------------------------------------- DOM
  const root = el('section', 'bot-page');
  root.id = 'botView';
  root.hidden = true;

  const av = el('button', 'bp-av');
  av.type = 'button';
  av.setAttribute('aria-label', t('channels:bot.iconLabel'));
  av.title = t('channels:bot.iconLabel');
  const avatar = el('span', 'bp-av-icon');
  const badge = el('span', 'bp-av-edit');
  badge.setAttribute('aria-hidden', 'true');
  badge.append(glyph(PENCIL));
  av.append(avatar, badge);
  const { nameSlot, nameIn, persona, personaBlock } = host.createBotIdentity({
    name: t('channels:bot.nameLabel'), namePlaceholder: t('channels:bot.namePlaceholder'),
    persona: t('channels:bot.persona.label'), personaPlaceholder: t('channels:bot.persona.placeholder'),
    personaTitle: t('channels:bot.persona.title'),
  }, {
    commitName: () => void commitName(),
    restoreName: () => vm()?.name ?? '',
    resizePersona: () => growPersona(),
    commitPersona(value) {
      const cur = vm();
      if (cur && value !== (cur.persona ?? '')) void update({ persona: value });
    },
  });
  const sub = el('div', 'bp-sub');
  const dmBtn = el('button', 'btn bp-dm');
  const moreBtn = el('button', 'btn btn-icon bp-more');
  moreBtn.innerHTML = moreIcon;   // 「…」は縦の 3 点（docs/design-system.md「「…」の形」。web/icons.mjs）
  moreBtn.type = 'button';
  moreBtn.title = t('channels:botDelete.more');
  moreBtn.setAttribute('aria-label', t('channels:botDelete.more'));
  moreBtn.setAttribute('aria-haspopup', 'menu');
  dmBtn.type = 'button';
  dmBtn.append(glyph(REPLY), t('channels:bot.openDm'));
  // 使用量の上限で休んでいる間だけ出す（押すと使用量を読み直し、使える候補があれば休みを解く）
  const wakeBtn = el('button', 'btn btn-quiet bp-wake');
  wakeBtn.type = 'button';
  wakeBtn.append(glyph(PLAY), t('channels:bot.wake'));
  const idBox = el('div', 'bp-id');
  idBox.append(sub);
  // ページの頭（顔・所属と状態・［DM を開く］）。名前と ⋮ はメインの頭の行に置く（show で移し、hide で外す）
  const head = el('div', 'bp-head');
  head.append(av, idBox, el('span', 'bp-spacer'), wakeBtn, dmBtn);
  const placeInTop = () => {
    const top = topEl();
    if (!top) return;
    top.classList.add('bot-top');
    top.querySelector(':scope > h2')?.after(nameSlot);
    top.append(moreBtn);
  };
  const takeFromTop = () => {
    topEl()?.classList.remove('bot-top');
    nameSlot.remove();
    moreBtn.remove();
  };

  // 作る 3 段（名前 → 色 → 人格）。右の面の中ほどに置く。段は点で示す
  const ob = el('div', 'bp-ob');
  ob.hidden = true;
  const { render: renderOnboarding, showColors } = host.createBotOnboarding(ob);

  const err = el('p', 'bp-err');
  err.setAttribute('role', 'alert');
  err.hidden = true;
  // 選んだ接続先が消えた・使えない（入力欄の上の一文と同じ文。保存の失敗とは別に、直すまで出したままにする）
  const connWarn = el('p', 'bp-err bp-conn-warn');
  connWarn.setAttribute('role', 'status');
  connWarn.hidden = true;
  const notice = el('p', 'bp-gone');
  notice.tabIndex = -1;
  notice.hidden = true;

  // 動かし方: モデルと承認モードのチップ（入力欄と同じ面）
  const modeName = el('span', 'v');
  const shield = glyph(SHIELD);
  const warn = glyph(WARN);
  const modeChip = el('button', 'chip fieldish mode');
  modeChip.type = 'button';
  modeChip.id = 'botModeChip';
  modeChip.append(shield, modeName, caret());
  const modePop = el('div', 'pop cpop');
  modePop.id = 'botModePop';
  modePop.setAttribute('role', 'dialog');
  modePop.setAttribute('aria-label', t('chat.composer.mode'));
  modePop.hidden = true;
  const chips = el('div', 'bp-kvr bp-chips');
  chips.append(modeChip);
  const lockNote = el('span', 'bp-locknote');
  const lockText = document.createTextNode(t('channels:bot.modeHumanOnly'));
  lockNote.append(glyph(LOCK), lockText);
  const modeFact = el('p', 'bp-nt bp-fact');
  modeFact.hidden = true;

  // フォルダー
  const folderTitle = el('h4', 'bp-h-folders', t('channels:bot.folders.title'));
  const folderBox = el('div', 'bp-folders');
  const { render: renderFolders, showPicker: showFolderPicker } = host.createBotFolders(folderBox);
  const addBtn = el('button', 'btn bp-addfolder');
  addBtn.type = 'button';
  addBtn.id = 'botAddFolder';
  addBtn.append(glyph(FOLDER_ADD), t('channels:bot.folders.add'));
  const folderNote = el('p', 'bp-locknote bp-folder-note');
  folderNote.hidden = true;

  // 畳んだ行のスイッチ（題と cx-sw のボタンの 1 行）
  const kvSwitch = (rowClass, name, id) => {
    const button = el('button', 'cx-sw');
    button.type = 'button';
    if (id) button.id = id;
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-label', name);
    const row = el('div', `bp-kvr ${rowClass}`);
    row.append(el('span', 'k', name), button);
    return [button, row];
  };
  // 他の会話に送る（題は行の見出し）
  const [sw, sendRow] = kvSwitch('bp-send', t('channels:bot.send.label'), 'botSendSwitch');
  // 毎晩、記憶を整理する（bot ごと。止めているときは OFF に見せ、入れ直すと止めた印も外す）
  const [learn, learnRow] = kvSwitch('bp-learn', t('channels:bot.memory.autoLearn'), 'botLearnSwitch');

  const runBlk = el('div', 'bp-blk');
  const runHead = el('h4', null, t('channels:bot.run.title'));
  runHead.tabIndex = -1;   // スレッドの入力欄の「ロゴ + モデル」の札から来たとき、ここへ移す（host.botFocus。show）
  const routingBody = el('div');
  const routingStatus = el('p', 'bp-nt');
  routingStatus.setAttribute('role', 'status');
  runBlk.append(runHead, routingBody, routingStatus, chips, lockNote, modeFact, folderTitle, folderBox, folderNote, addBtn);

  // 記憶・使用量
  const memory = createMemoryList(host, {
    lookup: () => ({ channels: S.channels, bots: S.bots, sessions: S.sessions() }),
    openSource: (target) => {
      if (target.sessionId) host.openSession?.(target.sessionId);
      else navigate({ kind: 'channel', id: target.channelId, ...(target.threadId ? { threadId: target.threadId } : {}), ...(target.postId ? { postId: target.postId } : {}) });
    },
  });
  const routinesSlot = el('div', 'bp-frow-slot');
  routinesSlot.id = 'botRoutinesSlot';
  const [activity, activityRow] = kvSwitch('bp-activity', t('channels:bot.brain.activity'));
  const every = el('select', 'mem-control');
  const intervalName = t('channels:bot.brain.activityInterval');
  every.setAttribute('aria-label', intervalName);
  const intervalRow = el('div', 'bp-kvr bp-activity');
  intervalRow.append(el('span', 'k', intervalName), every);
  // 同じ形のリンクのボタンは 1 つの組み立てにまとめる（画面の違反の基準を増やさずに済む）
  const linkButton = (label) => el('button', 'btn link', label);
  const openMemory = linkButton(t('channels:bot.memory.open'));
  openMemory.type = 'button';
  openMemory.onclick = () => { memHead.focus({ preventScroll: true }); memHead.scrollIntoView({ block: 'start' }); };
  const openTodo = linkButton(t('channels:bot.todo.open'));
  openTodo.type = 'button';
  let directTodo = null, directTodoBot = null;
  /** 設定からは会話を作らず、bot の一覧をここで開く */
  const openDirectTodo = (bot) => {
    if (!host.todo || !bot?.id) return false;
    if (!directTodo) {
      const entry = el('button', 'btn btn-icon ch-todo');
      entry.type = 'button';
      entry.hidden = true;
      entry.append(el('span', 'entry-dot'));
      directTodo = host.todo({
        host: document.getElementById('channelsView'), header: topEl(), entry, moreButton: openTodo,
        narrow: window.matchMedia('(max-width: 700px)'),
        openTask: (taskId) => {
          const sid = directTodoBot?.dmSessionId;
          if (!sid) return;
          directTodo?.close();
          host.background?.open({ sessions: () => [sid], group: () => ({ name: directTodoBot.name, icon: () => botIcon(directTodoBot, 'th-band-icon') }) }, `t:${taskId}`);
        },
        botForSession: () => directTodoBot,
      });
    }
    directTodoBot = bot;
    return Boolean(directTodo?.openBot(bot));
  };
  openTodo.onclick = () => openDirectTodo(S.bot);
  const foldBlk = el('div', 'bp-blk bp-folds');
  foldBlk.append(sendRow, learnRow, activityRow, intervalRow, openTodo, openMemory, routinesSlot);
  let activitySeq = 0;
  let paused = null;
  function paintActivity() {
    const pulse = S.bot?.pulse;
    activity.disabled = !pulse || paused == null;
    activity.setAttribute('aria-checked', String(pulse?.on === true && paused === false));
    const value = pulse?.everyMin ?? 10;
    const minutes = [...new Set([5, 10, 15, 30, 60, value])].sort((a, b) => a - b);
    every.replaceChildren(...minutes.map((n) => {
      const option = el('option', null, t('channels:bot.brain.intervalMin', { n }));
      option.value = String(n);
      return option;
    }));
    every.value = String(value);
  }
  async function loadActivity() {
    if (!S.bot || S.bot.plain) return;
    const botId = S.bot.id;
    const seq = ++activitySeq;
    try {
      const value = await host.invoke('brain.view', { botId, limit: 1 });
      if (seq === activitySeq && S.bot?.id === botId) { paused = Boolean(value.status?.paused); paintActivity(); }
    } catch { /* 設定を読めない間は操作を止める */ }
  }
  every.onchange = () => update({ pulse: { everyMin: Number(every.value) } });
  activity.onclick = async () => {
    const botId = S.bot?.id;
    if (!botId || activity.disabled) return;
    const on = activity.getAttribute('aria-checked') !== 'true';
    activity.disabled = true;
    if (!on || !S.bot.pulse.on) await update({ pulse: { on } });
    if (on && paused && S.bot?.id === botId && S.bot.pulse.on) {
      try { await host.invoke('brain.pause', { botId, paused: false }); }
      catch (error) { setError(t('channels:bot.saveFailed', { error: message(error) })); }
    }
    if (S.bot?.id === botId) await loadActivity();
  };
  const memHead = el('h4', null, t('channels:bot.memory.title'));
  memHead.tabIndex = -1;
  const memBlk = el('div', 'bp-blk bp-memory');
  memBlk.append(memHead, memory.el);

  const left = el('div', 'bp-col');
  left.append(personaBlock, runBlk);
  const right = el('div', 'bp-col');
  right.append(foldBlk, memBlk);
  const grid = el('div', 'bp-grid');
  grid.append(left, right);
  root.append(head, ob, err, connWarn, notice, grid, modePop);
  body.append(root);

  // ---------------------------------------------------------------- 浮く面（入力欄と同じ。チップは画面の途中にあるので、広い方（なるべく下）に置き直す）
  const place = (p) => {
    const base = p.place.bind(p);
    p.place = () => {
      if (p.pop.hidden) return;
      base();
      const r = p.chip.getBoundingClientRect();
      const above = r.top - 12;
      const below = window.innerHeight - r.bottom - 14;
      if (below >= 400 || below > above) {
        p.pop.style.bottom = 'auto';
        p.pop.style.top = `${Math.round(r.bottom + 6)}px`;
        p.pop.style.maxHeight = `${Math.max(160, Math.round(below))}px`;
      } else p.pop.style.top = 'auto';
    };
    return p;
  };
  const modePanel = place(panel(modeChip, modePop, { width: 360, align: 'right', render: paintModePop }));
  addBtn.setAttribute('aria-haspopup', 'dialog');
  addBtn.setAttribute('aria-expanded', 'false');
  const closeFolderPicker = () => {
    if (addBtn.getAttribute('aria-expanded') !== 'true') return;
    addBtn.setAttribute('aria-expanded', 'false');
    showFolderPicker(null);
  };
  const closeColors = () => {
    if (av.getAttribute('aria-expanded') !== 'true') return;
    av.setAttribute('aria-expanded', 'false');
    showColors(null);
  };
  const closePanels = () => { modePanel.hide(false); closeFolderPicker(); closeColors(); directTodo?.close(); };
  av.setAttribute('aria-expanded', 'false');
  const toggleColors = () => {
    if (!S.bot) return;
    if (av.getAttribute('aria-expanded') === 'true') { closeColors(); return; }
    closePanels();
    av.setAttribute('aria-expanded', 'true');
    showColors({ current: S.bot.color, opener: av, close: closeColors,
      title: t('channels:bot.iconTitle'), colors: COLOR_NAMES.map(key => t(key)),
      icon: (slot, color, className, size) => slot.replaceChildren(botIcon({ color }, className, size)),
      pick(color) { closeColors(); if (color !== S.bot?.color) void update({ color }); },
    });
  };
  av.onclick = toggleColors;
  av.onkeydown = event => {
    if (isComposingKey(event) || !['ArrowDown', 'ArrowUp'].includes(event.key) || av.getAttribute('aria-expanded') === 'true') return;
    event.preventDefault();
    toggleColors();
  };

  let routingData = null;
  let routingSerial = 0;
  const routing = createRoutingLevels({
    root, advancedBody: routingBody, getData: () => routingData,
    paintAdvanced: paintRouting, save: saveRouting, showMenu: host.showMenu,
    labelOf: id => backendLabel(id), modelsOf: (backend, account) => routingModels(backend, account),
    modelName: (backend, model, account) => S.vocab.get(JSON.stringify([backend, account ?? '', botCwd(vm()), '']))?.models?.[model]?.label,
    agents: () => backends().map(b => b.id).filter(id => id !== 'fake'),
    agentOf: id => backends().find(b => b.id === id) ?? null,
    reloadAgents: () => host.reloadRoutingAgents?.(),
    openAccount: host.openRoutingAccount, openConns: host.openRoutingConnections,
    ...host.routing, createCandidateUsage: host.createRoutingCandidateUsage, workingDirectory: () => botCwd(vm()), announceOrder: msg => { routingStatus.textContent = msg; },
    refreshUsage: refreshRouting, allowDefault: true, minCandidates: 1,
  });

  function paintRouting() {
    if (!routing.busy) routing.replace(routingData ? [routing.block()] : []);
  }

  async function routingModels(backend, account = '', { refresh = false } = {}) {
    return (await vocabOf(backend, '', botCwd(vm()), account, '', { refresh })).models;
  }

  async function refreshRouting() {
    const botId = S.id;
    const serial = ++routingSerial;
    if (!botId || S.draft || S.gone || vm()?.plain) return;
    try {
      const latest = await host.invoke('bots.routing', { botId });
      if (serial !== routingSerial || botId !== S.id) return;
      routingData = latest;
      routingStatus.textContent = '';
      paintRouting();
      await Promise.all((latest.candidates ?? []).filter(c => c.backend && !c.endpoint)
        .map(c => routingModels(c.backend, c.account).catch(() => null)));
      if (serial === routingSerial && botId === S.id) paintRouting();
    } catch (e) {
      if (serial === routingSerial && botId === S.id) routingStatus.textContent = t('routing.settings.loadFailed', { error: message(e) });
    }
  }

  function saveRouting(patch) {
    const botId = S.id;
    const { defaults, settings } = routingData;
    const next = applyPatch(settings, patch, defaults);
    routingData = { ...routingData, settings: next };
    const serial = ++routingSerial;
    paintRouting();
    return queue(async () => {
      try {
        const { levels, tiers, efforts, contexts } = next;
        const version = routingData?.version;
        const result = await host.invoke('bots.setRouting', { botId, settings: { levels, tiers, efforts, ...(contexts && Object.keys(contexts).length ? { contexts } : {}) }, ...(version ? { version } : {}) });
        const { routingVersion, ...bot } = result;
        if (routingVersion && S.id === botId) routingData = { ...routingData, version: routingVersion };
        if (S.id === botId) applyBot(bot);
      } catch (e) {
        if (e?.code === 'STALE_SETTINGS') {
          if (serial === routingSerial && S.id === botId) await refreshRouting();
          if (S.id === botId) {
            if (host.notify) host.notify(message(e));
            else setError(message(e));
          }
          return;
        }
        if (S.id === botId) setError(t('channels:bot.saveFailed', { error: message(e) }));
      }
      if (serial === routingSerial && S.id === botId) await refreshRouting();
    });
  }

  // ---------------------------------------------------------------- 語彙（バックエンドごとの承認モード・モデル・エフォート）
  /** bot が走る作業場所（最初のフォルダー。core/bots/sessions.mjs の pickCwd）。モデルの一覧・段はその場所のプロジェクト設定で変わる */
  const botCwd = (b) => b?.folders?.[0]?.path ?? '';
  async function vocabOf(backend, model = '', cwd = '', account = '', endpoint = '', { refresh = false } = {}) {
    // 互換の接続先で動く bot はアカウントを使わない（サーバーは接続先を先に見る）。モデルの一覧は接続先の行（面の compatModelView）が持つので取らない。段は接続先の段
    const acct = endpoint ? '' : account;
    const key = JSON.stringify([backend, acct, cwd, endpoint]);
    const cached = S.vocab.get(key);
    let v = refresh ? null : cached;
    if (!v) {
      const [modes, models] = await Promise.all([
        cached?.modes ? Promise.resolve(cached.modes) : host.loadModes(backend).catch(() => ({})),
        endpoint ? {} : host.loadModels({ backend, ...(acct ? { account: acct } : {}), ...(cwd ? { cwd } : {}) }).catch(() => null),
      ]);
      // 開き直しの読み直し（refresh）が失敗したときは、取れていた一覧を残す。空の一覧は serverside の語彙の accept と同じく前の一覧を消さない
      const keep = cached?.models && (models == null || !Object.keys(models).length);
      v = { modes: modes ?? cached?.modes ?? {}, models: keep ? cached.models : models ?? {}, efforts: cached?.efforts ?? new Map() };
      if (Object.keys(v.modes).length && (endpoint || Object.keys(v.models).length)) S.vocab.set(key, v);
    }
    if (!v.efforts.has(model)) {
      const efforts = await host.routing.loadEfforts({ backend, model, cwd: cwd || undefined, ...(endpoint ? { endpoint } : acct ? { account: acct } : {}) }).catch(() => ({ '': { label: t('chat.next.useDefault') } }));
      v.efforts.set(model, efforts ?? {});
    }
    return { modes: v.modes, models: v.models, efforts: v.efforts.get(model) };
  }
  /** 今の bot（か下書き）の語彙を読み、読み終えたら描き直す。読んでいる間に替わっていたら捨てる */
  async function loadVocab() {
    const cur = vm();
    if (!cur) return;
    const seq = ++S.seq;
    const v = await vocabOf(cur.backend, cur.model ?? '', botCwd(cur), cur.account ?? '', cur.endpoint ?? '');
    if (seq !== S.seq) return;
    S.v = v;
    paintRun();
  }
  const backends = () => host.state?.backends ?? [];
  const backendLabel = (id) => backends().find((b) => b.id === id)?.label ?? id;

  // ---------------------------------------------------------------- bot の接続先
  // 入力欄・子の会話のモーダルと同じ部品（web/composer-controls.mjs の「接続先」の行と一覧）。候補はホストの 1 つの取得口（host.conn）から読む
  const caps = (backend) => backends().find((b) => b.id === backend)?.capabilities ?? {};
  /** 接続先を選べるエージェントか（アカウントを使える・互換の接続先を持てる） */
  const takesConn = (backend) => Boolean(caps(backend).accounts || caps(backend).compatEndpoints);
  /** そのエージェントの接続先の候補（アカウント・互換）を読む。読み終えたら描き直す（開いている面も）。読んでいる最中・読み終えたものは読まない */
  function connLoad(backend) {
    if (!host.conn || !backend || !takesConn(backend) || S.connAsked.has(backend)) return;
    S.connAsked.add(backend);
    Promise.resolve(host.conn.load(backend)).catch(() => {}).finally(() => {
      S.connDone.add(backend);
      if (!vm()) return;
      if (vm().backend === backend) paintRun();
    });
  }
  /**
   * 今の bot（か下書き）の接続先の見え方。入力欄の面と同じ 2 つの口（アカウントの候補・互換の接続先の値）。bot なし（組み込み）には出さない。
   * 「既定」の札は新しい会話の既定の印なので外す。互換を選んでいる間は、アカウントの選び（別に覚えている）を見せない
   */
  function connView() {
    const cur = vm();
    if (!cur || cur.plain || !host.conn) return { accounts: null, endpoint: null };
    const plain = (o) => ({ ...o, isDefault: false });
    const accounts = host.conn.accounts(cur.backend, cur.endpoint ? '' : cur.account ?? '');
    const endpoint = host.conn.endpointView(cur.backend, cur.endpoint ?? '');
    return { accounts: accounts ? accounts.map(plain) : null, endpoint: endpoint ? { ...endpoint, options: endpoint.options.map(plain) } : null };
  }
  const connDone = () => S.connDone.has(vm()?.backend);
  /** チップと見出しに添える接続先の名前（CLI のログイン＝既定と、まだ読んでいないときは出さない） */
  function connName() {
    const cur = vm();
    if (!cur || cur.plain || !connDone()) return '';
    const view = connView();
    if (cur.endpoint) return view.endpoint?.row?.name ?? t('chat.endpoint.deleted');
    if (!cur.account || !view.accounts) return '';
    const chosen = view.accounts.find((a) => a.value === cur.account);
    return chosen && !chosen.gone ? chosen.label : t('chat.endpoint.deleted');
  }
  /** 選んだ接続先が消えた・使えない（アカウントのトークン・資格情報が無い・互換の確認に失敗）ときの一文（入力欄と同じ文） */
  function connWarning() {
    const cur = vm();
    if (!cur || cur.plain || !connDone()) return '';
    const view = connView();
    if (cur.endpoint) {
      const row = view.endpoint?.row;
      return !row ? t('chat.endpoint.deletedWarning') : row.ready === false ? t('chat.endpoint.failedWarning', { name: row.name }) : '';
    }
    if (!cur.account || !view.accounts) return '';
    const chosen = view.accounts.find((a) => a.value === cur.account);
    return !chosen || chosen.gone ? t('chat.endpoint.deletedWarning') : chosen.warn ? t('chat.account.noTokenWarning', { name: chosen.label }) : '';
  }
  function paintConnWarn() {
    const text = connWarning();
    connWarn.textContent = text;
    show(connWarn, Boolean(text) && !S.gone);
  }
  /** 互換の接続先で動く bot の行（読む前・消えているときは null） */
  const endpointRowOf = () => (vm()?.endpoint ? connView().endpoint?.row ?? null : null);
  /** モデルの表示名（互換は接続先の表示名。web/compat-models.mjs） */
  function modelText(cur) {
    const row = endpointRowOf();
    if (row) return compatModelLabel(cur.model || row.roles?.main || '').text;
    return S.v ? resolvedModel(S.v.models, cur.model ?? '').label : '';
  }
  // ---------------------------------------------------------------- 描画
  function paintHead() {
    const cur = vm();
    if (!cur) return;
    paintAvatar();
    if (document.activeElement !== nameIn) nameIn.value = cur.name ?? '';
    // 「Claude · Opus 5.5 · 作業中」
    const parts = [];
    if (cur.backend) {
      parts.push(backendLogo(cur.backend, backendLabel(cur.backend)));
      const model = modelText(cur);
      parts.push(document.createTextNode(`${backendLabel(cur.backend)}${model ? ` · ${model}` : ''}`));
      // CLI のログインでない接続先（アカウント・互換）で動くなら、その名前（「Claude Code · Opus 5.5 · OZ · 待機」）
      const conn = connName();
      if (conn) parts.push(document.createTextNode(' · '), el('span', 'conn-sub', conn));
    }
    if (!S.draft && S.bot) {
      parts.push(el('span', 'dot', '·'));
      if (S.bot.state === 'working') parts.push(runMark(t('channels:bot.state.working')), document.createTextNode(t('channels:bot.state.working')));
      else if (S.bot.state === 'waiting') parts.push(el('span', 'wait', t('channels:bot.state.waiting')));
      // 使用量の上限で休んでいる。いつ解けるかを本文に出す（今日は HH:MM、ほかの日は M/D）
      else if (Number(S.bot.restingUntil) > Date.now()) {
        parts.push(el('span', null, t('channels:bot.state.restingShort', { time: M.restTime(S.bot.restingUntil) })));
      }
      else parts.push(document.createTextNode(t('channels:bot.state.idle')));
    }
    sub.replaceChildren(...parts);
    dmBtn.disabled = !S.bot?.dmChannelId;
    show(wakeBtn, !S.draft && Number(S.bot?.restingUntil) > Date.now());
  }

  function paintChips() {
    const cur = vm();
    if (!cur) return;
    const v = S.v;
    // 接続先も人だけが変えられる（bots.setAccount）。行を出しているときだけ注記に足す
    const view = connView();
    lockText.data = connShown({ accounts: view.accounts, account: cur.account ?? '', endpoint: view.endpoint }) ? t('channels:bot.modeAccountHumanOnly') : t('channels:bot.modeHumanOnly');
    paintConnWarn();
    const m = v?.modes?.[cur.mode];
    const danger = isDanger(m);
    modeName.replaceChildren(el('span', 'full', m?.label ?? cur.mode ?? ''));
    const icon = danger ? warn : shield;
    if (modeChip.firstChild !== icon) modeChip.firstChild.replaceWith(icon);
    modeChip.classList.toggle('danger', danger);
    modeChip.title = danger ? t('composer.mode.dangerTitle') : t('chat.composer.mode');
    modeChip.setAttribute('aria-label', danger ? t('composer.mode.chipAriaDanger', { mode: m?.label ?? cur.mode ?? '' }) : t('composer.mode.chipAria', { mode: m?.label ?? cur.mode ?? '' }));
    modeChip.dataset.value = cur.mode ?? '';
    // 承認モードが 1 つしか選べないバックエンド（Antigravity）は、事実を 1 行添える
    const only = v ? M.onlyMode(v.modes) : null;
    show(modeFact, Boolean(only));
    if (only) modeFact.textContent = t('channels:bot.modeOnly', { backend: backendLabel(cur.backend), mode: v.modes[only]?.label ?? only });
    // 開いている面も描き直す（語彙が届いた・選んだ直後）
    if (modePanel.open) { modePanel.render(); modePanel.place(); }
  }

  function paintFolders() {
    const cur = vm();
    if (!cur) return;
    const lim = unlimited();
    renderFolders({
      folders: (cur.folders ?? []).map(({ path, access }) => {
        const accessLabel = access === 'rw' ? t('channels:bot.folders.rw') : t('channels:bot.folders.ro');
        return { path, accessLabel, toggleLabel: t('channels:bot.folders.toggleAria', { path, access: accessLabel }),
          removeLabel: t('channels:bot.folders.removeAria', { path }) };
      }),
      unlimited: lim,
      allLabel: t('channels:bot.folders.all'), emptyLabel: t('channels:bot.folders.none'),
      toggleTitle: t('channels:bot.folders.toggle'), removeTitle: t('channels:bot.folders.remove'),
      toggle: (path) => update({ folders: M.toggleAccess(S.bot.folders, path) }),
      remove: (path) => update({ folders: M.removeFolder(S.bot.folders, path) }),
    });
    folderBox.classList.toggle('all', lim);
    if (lim) {
      folderNote.textContent = t('channels:bot.folders.unlimited', { mode: S.v?.modes?.[cur.mode]?.label ?? cur.mode });
    }
    show(folderNote, lim);
    addBtn.disabled = lim;
    if (lim) closeFolderPicker();
  }

  function paintSend() {
    const cur = vm();
    if (!cur) return;
    sw.setAttribute('aria-checked', String(cur.sendToOthers !== false));
    learn.setAttribute('aria-checked', String(cur.memory?.autoLearn === true && cur.memory?.paused !== true));
    paintActivity();
  }

  function paintRun() {
    connLoad(vm()?.backend);
    paintChips();
    paintHead();
    paintFolders();
    paintSend();
  }

  function paintAll() {
    const creating = Boolean(S.draft);
    root.classList.toggle('is-new', creating);
    root.classList.toggle('is-gone', S.gone);
    show(ob, creating);
    show(notice, S.gone);
    show(grid, !S.gone && !creating);
    show(head, !S.gone && !creating);
    show(nameIn, !S.gone && !creating);
    show(moreBtn, !S.gone && !creating && !S.bot?.plain);
    if (creating) { memory.setBot(null); paused = null; paintOb(); return; }
    const cur = vm();
    if (cur && document.activeElement !== persona) persona.value = cur.persona ?? '';
    growPersona();
    paintRun();
    memory.setBot(S.bot ?? null);
    loadActivity();
  }

  const growPersona = () => {
    persona.style.height = 'auto';
    persona.style.height = `${Math.min(persona.scrollHeight + 2, 480)}px`;
  };

  const setError = (text) => { err.textContent = text; show(err, Boolean(text)); };

  // ---------------------------------------------------------------- 保存
  /** bots.get の行を取り込む（自分の画面の bot なら描き直す） */
  function applyBot(bot) {
    S.bots.set(bot.id, bot);
    if (S.id !== bot.id) return;
    S.bot = { ...S.bot, ...bot };
    paintAll();
    loadVocab();
  }

  /** 保存を 1 本ずつ流す。失敗は理由を出して、入力欄を保存済みの値に戻す */
  function queue(task) {
    const run = S.chain.catch(() => {}).then(task);
    S.chain = run;
    return run;
  }

  async function update(patch) {
    if (S.draft) return;
    const botId = S.id;
    setError('');
    await queue(async () => {
      try {
        const bot = await host.invoke('bots.update', { botId, ...patch });
        if (S.id === botId) applyBot(bot);
      } catch (e) {
        if (S.id === botId) { setError(t('channels:bot.saveFailed', { error: message(e) })); paintAll(); }
      }
    });
  }

  async function setMode(mode) {
    if (S.draft) return;
    const botId = S.id;
    setError('');
    await queue(async () => {
      try {
        const bot = await host.invoke('bots.setMode', { botId, mode });
        if (S.id === botId) applyBot(bot);
      } catch (e) {
        if (S.id === botId) { setError(t('channels:bot.saveFailed', { error: message(e) })); paintAll(); }
      }
    });
  }

  // ---------------------------------------------------------------- 作る 3 段（名前 → 色 → 人格）
  let createBusy = false;
  let createError = '';
  const onboardingIcon = (slot, color, className, size) => slot.replaceChildren(botIcon({ ...S.draft, color }, className, size));
  const labels = {
    title: t('channels:side.newBot'), name: t('channels:bot.nameLabel'),
    namePlaceholder: t('channels:bot.namePlaceholder'), color: t('channels:bot.color.title'),
    colors: COLOR_NAMES.map(key => t(key)), persona: t('channels:bot.persona.label'),
    personaPlaceholder: t('channels:bot.persona.placeholder'), back: t('channels:bot.onboard.back'),
    next: t('channels:bot.onboard.next'), create: t('channels:bot.createButton'),
  };
  function paintOb(focus = false) {
    if (!S.draft) return;
    renderOnboarding({ draft: S.draft, focus, busy: createBusy, error: createError, labels,
      icon: onboardingIcon, go, create, pick: color => { S.draft.color = color; paintOb(); } });
  }
  function go(step) {
    if (!S.draft || createBusy || step > 1 && !S.draft.name.trim()) return;
    S.draft.step = step;
    createError = '';
    paintOb(true);
  }
  async function create() {
    const d = S.draft;
    if (!d || createBusy) return;
    const name = d.name.trim();
    if (!name) { go(1); return; }
    createError = '';
    createBusy = true;
    paintOb();
    try {
      if (host.botEnablement && !await host.botEnablement.request()) return;
      // エージェント・モデル・承認モードは既定（エージェントは今の入力欄のもの。後から bot のページで変える）
      const backend = backends().find((b) => b.id === host.state?.backendId)?.id ?? backends()[0]?.id;
      const bot = await host.invoke('bots.create', { name, color: d.color, ...(backend ? { backend } : {}), ...(d.persona.trim() ? { persona: d.persona } : {}) });
      S.bots.set(bot.id, bot);
      // 作った後は話しかける場面（DM）を開く。入力欄へのカーソルは DM の流れが開くときに置く（feed.mjs の show）。DM がまだ無ければ bot のページ
      if (S.draft === d) navigate(bot.dmChannelId ? { kind: 'channel', id: bot.dmChannelId } : { kind: 'bot', id: bot.id });
    } catch (e) {
      if (S.draft === d) { createError = t('channels:bot.createFailed', { error: message(e) }); }
    } finally {
      createBusy = false;
      if (S.draft === d) paintOb();
    }
  }

  function paintModePop() {
    const cur = vm();
    renderMode({ pop: modePop, target: { mode: cur.mode, modes: S.v?.modes ?? {} }, on: { mode: (id) => setMode(id) }, hide: () => modePanel.hide() });
  }

  // ---------------------------------------------------------------- フォルダーを足す
  addBtn.onclick = () => {
    if (!S.bot || unlimited()) return;
    if (addBtn.getAttribute('aria-expanded') === 'true') { closeFolderPicker(); return; }
    closePanels();
    addBtn.setAttribute('aria-expanded', 'true');
    const botId = S.id;
    const chooseFolder = window.plyDesktop?.chooseFolder ? async () => {
      const folder = await window.plyDesktop.chooseFolder().catch(() => null);
      return typeof folder === 'string' ? folder : folder?.path ?? folder?.[0] ?? null;
    } : undefined;
    showFolderPicker({
      opener: addBtn, close: closeFolderPicker, chooseFolder,
      labels: {
        title: t('channels:bot.folders.add'), placeholder: t('channels:bot.folders.placeholder'),
        path: t('channels:bot.folders.inputLabel'), choose: t('composer.cwd.choose'),
      },
      pick(path) {
        if (S.id === botId && S.bot && !unlimited()) void update({ folders: M.addFolder(S.bot.folders ?? [], path) });
      },
      async check(path) {
        try {
          const result = await host.listFolders(path);
          return result.path || path;
        } catch (error) {
          throw Error(error.code === 'ENOENT' ? t('composer.cwd.notFound') : message(error));
        }
      },
      browse: (box, err, onChoose) => folderBrowser({
        listFolders: host.listFolders, box, err, onChoose, closed: () => addBtn.getAttribute('aria-expanded') !== 'true',
      }),
    });
  };

  // ---------------------------------------------------------------- 入力
  function paintAvatar() {
    avatar.replaceChildren(botIcon(vm(), 'bp-av-face'));
  }

  const commitName = async () => {
    const cur = vm();
    const name = nameIn.value.trim();
    if (!cur || name === cur.name) { nameIn.value = cur?.name ?? ''; return; }
    if (!name) { nameIn.value = cur.name; return; }
    await update({ name });
    if (document.activeElement !== nameIn) nameIn.value = S.bot?.name ?? '';
  };
  sw.addEventListener('click', () => {
    if (S.draft || !S.bot) return;
    const next = S.bot.sendToOthers === false;
    sw.setAttribute('aria-checked', String(next));
    update({ sendToOthers: next });
  });
  learn.addEventListener('click', () => {
    if (S.draft || !S.bot) return;
    const next = !(S.bot.memory?.autoLearn === true && S.bot.memory?.paused !== true);
    learn.setAttribute('aria-checked', String(next));
    update({ memory: next ? { autoLearn: true, paused: false } : { autoLearn: false } });
  });
  dmBtn.addEventListener('click', () => { if (S.bot?.dmChannelId) navigate({ kind: 'channel', id: S.bot.dmChannelId }); });
  wakeBtn.addEventListener('click', async () => {
    if (wakeBtn.disabled || !S.bot) return;
    const botId = S.id;
    wakeBtn.disabled = true;
    setError('');
    try {
      const r = await host.invoke('bots.wake', { botId });
      if (S.id !== botId) return;
      const bot = await host.invoke('bots.get', { botId });
      if (S.id === botId) applyBot(bot);
      // 起こせたか、まだ全部が上限かをその場に出す（この画面にトーストは無い）
      if (r?.woke) setError(t('channels:bot.woke', { bot: bot?.name ?? S.bot?.name ?? '' }));
      else setError(t('channels:bot.wakeFailed'));
    } catch (e) {
      if (S.id === botId) setError(t('channels:bot.saveFailed', { error: message(e) }));
    } finally {
      wakeBtn.disabled = false;
    }
  });
  moreBtn.addEventListener('click', () => {
    const r = moreBtn.getBoundingClientRect();
    host.showMenu?.(r.left, r.bottom, [{ label: t('channels:botDelete.menu'), danger: true, onClick: () => host.deleteBot(S.bot, moreBtn) }], S.bot?.name);
  });

  // ---------------------------------------------------------------- 読み込み
  async function loadChannels() {
    try {
      const r = await host.invoke('channels.list', {});
      S.channels = new Map((r?.channels ?? []).map((c) => [c.id, c]));
      memory.repaint();
    } catch { /* 出どころの字が簡略になるだけ */ }
  }
  async function loadBots() {
    try {
      const r = await host.invoke('bots.list', {});
      for (const b of r?.bots ?? []) S.bots.set(b.id, b);
      if (S.id && S.id !== 'new' && S.bots.has(S.id)) S.bot = { ...S.bot, ...S.bots.get(S.id) };
    } catch { /* 同上 */ }
  }

  async function open(id) {
    closePanels();
    routingData = null;
    routingStatus.textContent = '';
    paintRouting();
    for (const d of root.querySelectorAll('details.bp-frow')) d.open = false;   // 畳んだ行は開き直すたびに閉じる
    if (S.id !== id) { paused = null; activitySeq++; }
    S.id = id;
    S.gone = false;
    S.v = null;
    S.seq += 1;
    setError('');
    if (id === 'new') {
      // 色は作った順に回すので、先に今の bot を読む（core の bots.create の nextColor と同じ選び方）
      S.bot = null;
      createError = '';
      S.draft = M.newDraft([...S.bots.values()]);
      paintAll();
      paintOb(true);
      await loadBots();
      if (S.id !== 'new' || !S.draft || S.draft.step !== 1 || S.draft.name) return;
      S.draft.color = M.nextColor([...S.bots.values()]);
      paintOb(true);
      return;
    }
    S.draft = null;
    const have = S.bots.get(id) ?? null;
    S.bot = have;
    if (have) { paintAll(); loadVocab(); }
    try {
      const bot = await host.invoke('bots.get', { botId: id });
      if (S.id !== id) return;
      S.bot = bot;
      S.bots.set(id, bot);
      nameIn.value = bot.name;
      persona.value = bot.persona ?? '';
      paintAll();
      refreshRouting();
      await loadVocab();
    } catch (e) {
      if (S.id !== id) return;
      S.gone = true;
      notice.textContent = e?.code === 'BOT_NOT_FOUND' ? t('channels:bot.notFound') : t('channels:bot.loadFailed', { error: message(e) });
      paintAll();
    }
    loadBots();
    loadChannels();
  }

  let refetch = null;
  const refetchSoon = () => {
    clearTimeout(refetch);
    refetch = setTimeout(async () => {
      const id = S.id;
      if (!id || id === 'new' || root.hidden) return;
      try { const bot = await host.invoke('bots.get', { botId: id }); if (S.id === id) applyBot(bot); }
      catch (e) { if (S.id === id && e?.code === 'BOT_NOT_FOUND') { S.gone = true; notice.textContent = t('channels:bot.removed'); paintAll(); } }
    }, 200);
  };

  return {
    show(view) {
      if (view?.kind !== 'bot' || !view.id) { this.hide(); return; }
      root.hidden = false;
      placeInTop();
      // 移ってきた先の節（host.navigate は kind と id しか運ばないので、渡し元が host.botFocus に 1 回分だけ置く。web/channels/agent-run.mjs の openBotRun）
      const focus = host.botFocus?.botId === view.id ? host.botFocus : null;
      host.botFocus = null;
      open(view.id).then(() => {
        if (view.memory && !root.hidden && S.id === view.id) openMemory.click();
        if (focus?.section === 'run' && !root.hidden && S.id === view.id) {
          runHead.scrollIntoView?.({ block: 'start' });
          runHead.focus({ preventScroll: true });
        }
      });
    },
    hide() {
      takeFromTop();
      if (root.hidden) return;
      closePanels();
      root.hidden = true;
      S.id = null;
      routingSerial += 1;
      routingData = null;
      paintRouting();
      S.draft = null;
      memory.setBot(null);
      paused = null;
      activitySeq++;
    },
    onEvent(ev) {
      switch (ev?.type) {
        case 'botsChanged':
          if (ev.removed) { S.bots.delete(ev.removed); if (S.id === ev.removed) { S.gone = true; notice.textContent = t('channels:bot.removed'); paintAll(); } return; }
          if (ev.bot) { S.bots.set(ev.bot.id, { ...S.bots.get(ev.bot.id), ...ev.bot }); if (S.id === ev.bot.id) refetchSoon(); }
          return;
        case 'memoryChanged':
          if (!root.hidden) memory.refresh(ev.layer);
          return;
        case 'todosChanged':
        case 'todoListChanged':
        case 'plusStatus':
          directTodo?.onEvent(ev);
          return;
        case 'brainChanged':
          directTodo?.onEvent(ev);
          if (!root.hidden && ev.botId === S.id) {
            loadActivity();
          }
          return;
        case 'channelsChanged':
          if (!root.hidden) loadChannels();
          return;
        default:
      }
    },
    /**
     * 接続先の登録が変わった（アカウント・互換の接続先。web/client.mjs が一覧を取り直せる状態にしてから呼ぶ）。
     * 候補と語彙を忘れ、見えていれば今の bot の分を読み直す
     */
    connChanged() {
      S.connAsked.clear(); S.connDone.clear(); S.vocab.clear();
      if (!root.hidden && vm()) { connLoad(vm().backend); loadVocab(); refreshRouting(); }
    },
  };
}
