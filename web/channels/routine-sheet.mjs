import { channelChoices, channelLookup } from './channel-lookup.mjs';
// ルーティンの編集のシート（W5。承認済みのモック 06、docs/specs/host.md）。
// 白い <dialog>#routineSheet（広い画面は浮く面、狭い画面は全画面）。いつ（毎日・毎週・間隔・cron・イベント・webhook）・
// 誰が（bot）・どこで（チャンネル）・何を（指示）・承認モード（入力欄と同じ選択）・承認待ちの期限・知らせ（core/routines/notice.mjs）・［試しに動かす］［取り消す］［作る］。
// 操作はすべて routines.* を開いているホストへ呼ぶ（新しい WS コマンドは足さない）。一覧は routine-store.mjs。出来事 routinesChanged で脇・見出し・bot のページが更新される。
//
// 開く入口は host.openRoutine。detail: { routineId } で編集 / { channelId?, botId? } で新規。
// 部品の口（web/channels/index.mjs）: onEvent(ev)・show(view)。show は bot のページの畳んだ行の置き場（#botRoutinesSlot）へ「ルーティン」の行を差し込む。
//
// ［試しに動かす］は保存してある内容で走る（routines.run { dryRun: true } は routineId を取る）。新しい下書きは、一時停止のまま作ってから走らせ、
// 取り消すと消す（作るを押したら再開）。保存済みのルーティンは、直した内容を先に保存してから走らせる。
// i18n-dynamic: channels:routines.notify.
import { storedDirectory } from '../items/screen.mjs';
import { remoteBridge } from '../shell-bridge.mjs';
import { el } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { remoteInfo } from '../remote-shell.mjs';
import { hostTimeText } from '../schedule-times.mjs';
import { runMark } from '../arc.mjs';
import { backendLogo } from '../side.mjs';
import { panel, renderMode, isDanger } from '../composer-controls.mjs';
import { onlyMode } from './bot-model.mjs';
import { botIcon } from './bot-icon.mjs';
import { sideChannels } from './side-model.mjs';
import { getRoutineStore, invokeRoutineHost, normalizeRoutineHost, routineHookUrl, routineHostState, routineStoreEvent } from './routine-store.mjs';
import { glyph, CLOCK, whenText, stateText, botBlock } from './routine-entry.mjs';
import * as M from './routine-model.mjs';
import { hostOrOwnOrNull, isOwnHost } from '../host-ref.mjs';

const SHIELD = 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z';
const WARN = ['M12 3.5l9.5 16.5h-19z', 'M12 10v4.5M12 17.2v.3'];
const CARET = 'M7 10l5 5 5-5';
const GLYPH = (d) => glyph(d);

const message = (e) => (e && typeof e === 'object' && 'message' in e ? e.message : String(e));
const DELETE_CONFIRM_MS = 4000;

export function createRoutineSheet(host, { onClose }) {
  let sheet = null;          // 開いているシート { onEvent(ev), focus() }
  let opening = 0;
  let routineId = null;
  let sheetHostId = null;

  const detailHost = (detail = {}) => normalizeRoutineHost(host, detail.hostId ?? host.viewHostId?.());

  async function open(detail = {}) {
    // 閉じた直後（close の出来事が届く前）に次の入口が来ても、閉じたシートは「開いている」と見なさない
    const targetId = detail.routineId ?? null;
    const at = detailHost(detail);
    if (host.blockedHost?.(at)) return;
    if (sheet?.isOpen() && routineId === targetId && sheetHostId === at) { sheet.focus(); return; }
    if (!isOwnHost(at) && routineHostState(host, at) !== 'ready') return;
    const store = getRoutineStore(host, at);
    if (targetId && store.snapshotReason(targetId)) return;
    const ticket = ++opening;
    const oldSheet = sheet;
    sheet = null;
    oldSheet?.close();
    const invokeAt = (op, args) => invokeRoutineHost(host, at, op, args);
    const read = (op, args) => invokeAt(op, args).catch(() => null);
    const [bl, cl, fresh] = await Promise.all([
      read('bots.list', {}), channelChoices(args => read('channels.list', args)),
      detail.routineId ? read('routines.get', { routineId: detail.routineId }) : null,
    ]);
    if (ticket !== opening || (targetId && store.snapshotReason(targetId))) return;
    sheetHostId = at;
    const routine = detail.routineId ? (fresh?.id ? fresh : store.get(detail.routineId)) : null;
    if (detail.routineId && !routine) return;   // 消えている
    const choices = { bots: bl?.bots ?? [], channels: cl.channels };
    const { bots, channels } = store.fromPlace ? storedDirectory(host.items, choices) : choices;
    const made = buildSheet({ host, invokeBase: invokeAt, store, hostId: at, routine, bots: bots.filter(b => !b.plain), channels, channelId: detail.channelId, botId: detail.botId, done: () => {
      if (sheet !== made) return;
      sheet = null;
      if (targetId) onClose();
    } });
    sheet = made;
    routineId = targetId;
  }
  function dismiss() {
    opening++;
    const previous = sheet;
    sheet = null;
    previous?.close();
  }
  // ---- bot のページに畳んだ行「ルーティン」を差し込む（web/ui/channels/BotPage.tsx が畳んだ行の並びの 2 番目に用意した置き場 #botRoutinesSlot）
  const block = botBlock(host);
  let channelsById = new Map();
  let blockRevision = 0;
  async function mountBlock(botId, nextHostId) {
    const at = normalizeRoutineHost(host, nextHostId);
    const revision = ++blockRevision;
    const slot = document.getElementById('botRoutinesSlot');
    if (!slot) return;
    if (block.el.parentNode !== slot) slot.append(block.el);
    const repaint = () => {
      if (revision === blockRevision) block.setBot(botId === 'new' ? null : botId, channelsById, at);
    };
    channelsById = channelLookup(args => invokeRoutineHost(host, at, 'channels.list', args), repaint);
    repaint();
  }

  return {
    onEvent(ev) {
      routineStoreEvent(host, ev);
      sheet?.onEvent?.(ev);
    },
    show(view) {
      const at = hostOrOwnOrNull(view?.hostId);
      if (view?.kind === 'bot' && view.id && view.id !== 'new' && at && !host.blockedHost?.(at)) mountBlock(view.id, at);
      else { blockRevision++; block.setBot(null); }
    },
    open,
    dismiss,
    hide() { block.setBot(null); dismiss(); },
  };
}

// ====================================================================================================================
// シート

function buildSheet({ host, invokeBase, store, hostId, routine, bots, channels, channelId, botId, done }) {
  let isNew = !routine;
  // 「bot を使う」の確認は、ルーティンを置くホストの設定で（ほかのホストのルーティンで、この PC の bot を ON にしない）
  const enablement = () => (host.botEnablementOn ? host.botEnablementOn(hostId) : host.botEnablement);
  const botOf = (id) => bots.find((b) => b.id === id) ?? null;
  const channelOptions = () => {
    const live = sideChannels(channels).filter((c) => !c.archivedAt);
    const dms = channels.filter((c) => c.kind === 'dm' && !c.archivedAt);
    const cur = D.channelId && !live.some((c) => c.id === D.channelId) ? channels.find((c) => c.id === D.channelId) : null;
    return [...live, ...dms, ...(cur && !dms.includes(cur) ? [cur] : [])];
  };
  const channelOf = (id) => channels.find((c) => c.id === id) ?? null;
  const backendLabel = (id) => host.state?.backends?.find((b) => b.id === id)?.label ?? id;

  // ---- 下書き
  const pickedChannel = channelOf(channelId);
  const startBot = botOf(botId) ?? botOf(pickedChannel?.kind === 'dm' ? pickedChannel.botId : pickedChannel?.members?.[0]) ?? bots[0] ?? null;
  const startChannel = pickedChannel && !pickedChannel.archivedAt ? pickedChannel
    : sideChannels(channels).find((c) => !c.archivedAt && (startBot ? c.members?.includes(startBot.id) : true)) ?? sideChannels(channels).find((c) => !c.archivedAt)
    ?? (startBot?.dmChannelId ? channelOf(startBot.dmChannelId) : null);
  const D = isNew ? M.newDraft({ botId: startBot?.id ?? '', channelId: startChannel?.id ?? '' }) : M.fromRoutine(routine);
  let orig = structuredClone(D);          // 保存済み（か開いた時点）の内容。取り消しの確認と、試しに動かす前の保存の要否に使う
  let current = routine;                  // サーバーが持つ今のルーティン（paused・last を出す）
  // 動かす・webhook の秘密を作るのは、そのルーティンが動くホストだけ（定義はどのホストからでも直せる）
  const invokeRunner = (op, args) => (current?.hostId ? invokeRoutineHost(host, current.hostId, op, args) : invokeBase(op, args));
  let modeTouched = !isNew;
  let busy = false, tried = false;
  let tempCreated = false, finalized = false;     // 試しのために一時停止で作った下書き
  const vocab = new Map();                         // backend → modes

  // ---- DOM
  const surface = host.openRoutineDialog({
    title: t('channels:routines.title'),
    save: isNew ? t('channels:routines.create') : t('channels:routines.save'), tryRun: t('channels:routines.try.button'),
    name: t('channels:routines.name.label'), namePlaceholder: t('channels:routines.name.placeholder'),
    state: t('channels:routines.state.label'), trigger: t('channels:routines.when.label'),
    who: t('channels:routines.who.label'), prompt: t('channels:routines.prompt.label'),
    promptPlaceholder: t('channels:routines.prompt.placeholder'), mode: t('channels:routines.mode.label'),
    timeout: t('channels:routines.timeout.label'), notify: t('channels:routines.notify.label'),
  }, isNew, CLOCK, {
    escape() {
      if (!modePanel.open) return true;
      modePanel.hide();
      return false;
    },
    cancel: closeSheet, save, tryRun, remove,
    editName() { fName.fe.hidden = true; },
    editPrompt() { fPrompt.fe.hidden = true; },
  });
  const { dialog: dlg, form } = surface;
  const find = selector => form.querySelector(selector);
  const fld = (key, ...nodes) => {
    const f = find(`[data-fld="${key}"]`);
    const fe = f.querySelector('.fe');
    fe.before(...nodes);
    return { f, fe };
  };

  // 名前
  const nameIn = find('#rsName');
  const fName = fld('name');

  // 状態（保存済みだけ）と前回
  const stateSeg = el('div', 'seg');
  stateSeg.setAttribute('role', 'group');
  stateSeg.setAttribute('aria-label', t('channels:routines.state.label'));
  const onBtn = el('button', null, t('channels:routines.state.on'));
  const offBtn = el('button', null, t('channels:routines.state.off'));
  onBtn.type = offBtn.type = 'button';
  onBtn.dataset.state = 'on';
  offBtn.dataset.state = 'off';
  stateSeg.append(onBtn, offBtn);
  const lastLine = el('span', 'rs-last');
  const openChannelBtn = el('button', 'btn btn-quiet rs-open');
  openChannelBtn.type = 'button';
  openChannelBtn.textContent = t('channels:routines.openChannel');
  const stateRow = el('div', 'row2');
  stateRow.append(stateSeg, lastLine, openChannelBtn);
  const fState = fld('state', stateRow);

  // いつ
  const kindSeg = el('div', 'seg rs-kinds');
  kindSeg.setAttribute('role', 'group');
  kindSeg.setAttribute('aria-label', t('channels:routines.when.label'));
  for (const k of M.KINDS) {
    const b = el('button', null, t(`channels:routines.kind.${k}`));   // i18n-dynamic: channels:routines.kind.
    b.type = 'button';
    b.dataset.when = k;
    if (M.DISABLED_KINDS.includes(k)) { b.disabled = true; b.title = t('channels:routines.kind.soon'); }
    kindSeg.append(b);
  }
  const whenBody = el('div', 'rs-when');
  const fWhen = fld('trigger', kindSeg, whenBody);

  // 誰が・どこで
  const botChip = chipButton('rsBotChip');
  const chChip = chipButton('rsChannelChip');
  const whoRow = el('div', 'row2');
  whoRow.append(botChip.btn, el('span', 'weak', t('channels:routines.who.ga')), chChip.btn);
  if (t('channels:routines.who.de')) whoRow.append(el('span', 'weak', t('channels:routines.who.de')));   // 言語によっては後ろの語が要らない
  const botNote = el('p', 'nt');
  botNote.hidden = true;
  const fWho = fld('who', whoRow, botNote);

  // 何を
  const promptIn = find('#rsPrompt');
  const fPrompt = fld('prompt');

  // 承認モード
  const modeChip = chipButton('rsModeChip');
  const modeRow = el('div', 'row2');
  modeRow.append(modeChip.btn);
  const modeNote = el('p', 'nt');
  fld('mode', modeRow, modeNote);

  // 承認待ちで
  const timeoutChip = chipButton('rsTimeoutChip');
  const timeoutRow = el('div', 'row2');
  timeoutRow.append(el('span', null, t('channels:routines.timeout.before')), timeoutChip.btn, el('span', null, t('channels:routines.timeout.after')));
  fld('timeout', timeoutRow);

  // 知らせ
  const notifyChip = chipButton('rsNotifyChip');
  find('#rsNotifyRow').append(notifyChip.btn);
  const notifyNote = find('#rsNotifyNote');

  // 足
  const err = find('.rs-err');
  const res = find('#rsTry');
  const delBtn = find('#rsDelete');
  const tryBtn = find('#rsTryBtn');
  const saveBtn = find('#rsSave');

  // ---- 選べる面（入力欄の .cpop と同じ。チップの下に出す）
  const placed = (p) => {
    const base = p.place.bind(p);
    p.place = () => {
      if (p.pop.hidden) return;
      base();
      const r = p.chip.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 14;
      const above = r.top - 12;
      if (below >= 240 || below > above) {
        p.pop.style.bottom = 'auto';
        p.pop.style.top = `${Math.round(r.bottom + 6)}px`;
        p.pop.style.maxHeight = `${Math.max(160, Math.round(below))}px`;
      } else p.pop.style.top = 'auto';
    };
    return p;
  };
  let choiceOpener = null;
  let triggerChoice = null;
  const closeChoices = () => {
    if (!choiceOpener) return;
    choiceOpener.setAttribute('aria-expanded', 'false');
    choiceOpener = null;
    surface.choose(null);
    if (triggerChoice) {
      triggerChoice = null;
      paintTrigger();
    }
  };
  const openChoices = (opener, { title, width, items }) => {
    modePanel.hide(false);
    choiceOpener = opener;
    choiceOpener.setAttribute('aria-expanded', 'true');
    surface.choose({ title, width, opener, onClose: closeChoices,
      items: items.map(({ avatar, ...item }) => ({ ...item,
        paintAvatar: avatar ? slot => slot.replaceChildren(botIcon(avatar, 'av xs')) : undefined,
      })),
    });
  };
  const chooser = (chip, { title, width = 300, items, when }) => {
    chip.btn.dataset.title = title;
    chip.btn.setAttribute('aria-label', `${title}: ${chip.label.textContent}`);
    chip.btn.setAttribute('aria-haspopup', 'listbox');
    chip.btn.setAttribute('aria-expanded', 'false');
    const open = () => {
      if (when && !when()) return;
      closeChoices();
      openChoices(chip.btn, { title, width, items: items() });
    };
    chip.btn.onclick = () => choiceOpener === chip.btn ? closeChoices() : open();
    chip.btn.onkeydown = (event) => {
      if (choiceOpener || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      open();
    };
  };

  // ---- 値の描画
  const labelOf = (chip, ...nodes) => {
    chip.label.replaceChildren(...nodes);
    if (chip.btn.dataset.title) chip.btn.setAttribute('aria-label', `${chip.btn.dataset.title}: ${chip.label.textContent}`);   // 面の名前 + 今の値
  };
  function paintBot() {
    const b = botOf(D.botId);
    if (!b) { labelOf(botChip, document.createTextNode(t('channels:routines.who.pickBot'))); return; }
    const av = botIcon(b, 'av xs');
    av.setAttribute('aria-hidden', 'true');
    labelOf(botChip, av, document.createTextNode(b.name));
    if (b.backend) botChip.label.append(backendLogo(b.backend, backendLabel(b.backend)));
    botChip.btn.setAttribute('aria-label', t('channels:routines.who.botAria', { name: b.name }));
  }
  function paintChannel() {
    const c = channelOf(D.channelId);
    if (!c) { labelOf(chChip, document.createTextNode(t('channels:routines.who.pickChannel'))); return; }
    const b = c.kind === 'dm' ? botOf(c.botId) : null;
    if (b) labelOf(chChip, botIcon(b, 'av xs'), document.createTextNode(c.name));
    else labelOf(chChip, document.createTextNode(c.kind === 'dm' ? c.name : `# ${c.name}`));
    chChip.btn.setAttribute('aria-label', t('channels:routines.who.channelAria', { name: c.name }));
  }
  function paintMode() {
    const modes = vocab.get(botOf(D.botId)?.backend) ?? {};
    const m = modes[D.mode];
    const danger = isDanger(m);
    modeChip.lead.replaceChildren(GLYPH(danger ? WARN : SHIELD));
    modeChip.lead.hidden = false;
    modeChip.btn.classList.toggle('danger', danger);
    labelOf(modeChip, document.createTextNode(m?.label ?? (D.mode || '…')));
    modeChip.btn.setAttribute('aria-label', t(danger ? 'composer.mode.chipAriaDanger' : 'composer.mode.chipAria', { mode: m?.label ?? D.mode }));
    modeChip.btn.dataset.value = D.mode;
    const only = onlyMode(modes);
    modeNote.textContent = danger ? t('channels:routines.mode.danger')
      : only ? t('channels:routines.mode.only', { backend: backendLabel(botOf(D.botId)?.backend), mode: modes[only]?.label ?? only })
        : t('channels:routines.mode.hint');
    modeNote.classList.toggle('strong', danger);
  }
  function paintTimeout() {
    labelOf(timeoutChip, document.createTextNode(M.minutesText(D.approvalTimeoutMin, t)));
  }
  function paintNotify() {
    labelOf(notifyChip, t(`channels:routines.notify.${D.notify}.main`));
    notifyChip.btn.dataset.value = D.notify;
    notifyNote.textContent = t(`channels:routines.notify.${D.notify}.sub`);
  }
  function paintState() {
    if (isNew) return;
    const paused = Boolean(current?.paused);
    onBtn.classList.toggle('on', !paused);
    offBtn.classList.toggle('on', paused);
    onBtn.setAttribute('aria-pressed', String(!paused));
    offBtn.setAttribute('aria-pressed', String(paused));
    const last = current?.last;
    lastLine.textContent = last ? t('channels:routines.last', { state: stateText(last.state), when: whenText(last.at) }) : t('channels:routines.neverRan');
    lastLine.classList.toggle('fail', last?.state === 'failed');
    openChannelBtn.hidden = !channelOf(D.channelId);
  }
  const syncKinds = () => { for (const b of kindSeg.querySelectorAll('button')) { const on = b.dataset.when === D.trigger.kind; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } };

  // ---- いつ（種類ごとの欄）
  // 次の時刻は、動く時刻を見ている端末の時刻帯で出す（サイドバーと同じ）。ルーティンの時刻帯がこの端末と違うときは、その時刻帯での時刻も添える
  const nextWhen = (tr, next) => {
    const there = hostTimeText(next, tr.timeZone);
    return t('channels:routines.next', { when: whenText(next) }) + (there ? ` (${there})` : '');
  };
  function nextText(tr) {
    if (tr.kind === 'cron') {
      if (!M.parseCron(tr.expr)) return t('channels:routines.cron.hint');
      const described = M.describeCron(tr.expr);
      const next = M.nextRun(tr);
      return [described ? cronText(described) : '', next ? nextWhen(tr, next) : t('channels:routines.nextNone')].filter(Boolean).join(' · ');
    }
    if (tr.kind === 'daily' || tr.kind === 'weekly') {
      const next = M.nextRun(tr);
      return next ? nextWhen(tr, next) : '';
    }
    if (tr.kind === 'interval') return t('channels:routines.interval.hint');
    if (tr.kind === 'event') return t(`channels:routines.event.hint.${tr.on}`);   // i18n-dynamic: channels:routines.event.hint.
    return '';
  }
  const cronText = (d) => (d.kind === 'daily' ? t('channels:routines.cron.daily', { time: M.timeText(d.at) })
    : d.kind === 'weekdays' ? t('channels:routines.cron.weekdays', { time: M.timeText(d.at) })
      : t('channels:routines.cron.weekly', { days: M.daysText(d.days, t), time: M.timeText(d.at) }));

  // 時刻・曜日・式などを直したら、入れた時刻はこの端末の時刻帯で読む（直さない限り、ルーティンの今の時刻帯のまま）
  function updateTrigger(fields) {
    if (Object.entries(fields).some(([key, value]) => D.trigger[key] !== value)) {
      Object.assign(D.trigger, fields, { timeZone: M.deviceZone() });
    }
    paintTrigger();
  }

  function paintTrigger() {
    const savedHook = current?.trigger?.kind === 'webhook' ? current.trigger.hookId : null;
    surface.paintTrigger(whenBody, {
      trigger: D.trigger, next: nextText(D.trigger), selected: triggerChoice,
      t, update: updateTrigger, choose: chooseTrigger,
      webhook: savedHook ? {
        url: routineHookUrl(current.hostId || hostId, savedHook, host.plusBrowser?.() || remoteInfo(remoteBridge(window)) ? null : location.origin),
        rotate: rotateWebhookSecret, reportError: error => showFail(message(error)),
      } : null,
    });
  }

  function chooseTrigger(key, opener) {
    const wasOpen = choiceOpener === opener;
    closeChoices();
    if (!opener || wasOpen) return;
    const tr = D.trigger;
    let title, items;
    if (key === 'weekdays') {
      title = t('channels:routines.daily.label');
      items = [
        { key: 'every', main: t('channels:routines.daily.everyday'), on: !tr.weekdaysOnly, pick: () => updateTrigger({ weekdaysOnly: false }) },
        { key: 'weekdays', main: t('channels:routines.daily.weekdays'), on: tr.weekdaysOnly, pick: () => updateTrigger({ weekdaysOnly: true }) },
      ];
    } else if (key === 'every') {
      title = t('channels:routines.interval.label');
      const list = M.INTERVAL_MINUTES.includes(tr.minutes) ? M.INTERVAL_MINUTES
        : [...M.INTERVAL_MINUTES, tr.minutes].filter(value => value >= 1).sort((a, b) => a - b);
      items = list.map(minutes => ({
        key: `min:${minutes}`, main: t('channels:routines.text.interval', { every: M.minutesText(minutes, t) }),
        on: minutes === tr.minutes, pick: () => updateTrigger({ minutes }),
      }));
    } else {
      title = t('channels:routines.interval.windowLabel');
      items = [
        { key: 'allday', main: t('channels:routines.interval.allDay'), on: !tr.window, pick: () => {
          delete D.trigger.window;
          D.trigger.timeZone = M.deviceZone();
          paintTrigger();
        } },
        { key: 'window', main: t('channels:routines.interval.window'), on: Boolean(tr.window),
          pick: () => updateTrigger({ window: tr.window ?? { from: '09:00', to: '19:00' } }) },
      ];
    }
    triggerChoice = key;
    paintTrigger();
    openChoices(opener, { title, width: 220, items });
  }

  function paintWhen() {
    closeChoices();
    syncKinds();
    paintTrigger();
  }

  async function rotateWebhookSecret() {
    if (busy) return null;
    setBusy(true);
    try {
      const result = await invokeRunner('routines.rotateSecret', { routineId: D.id });
      return closed ? null : result.secret;
    } finally {
      setBusy(false);
    }
  }

  // ---- 選べる面の定義
  chooser(botChip, { title: t('channels:routines.who.label'), width: 300, items: () => bots.map((b) => ({
    key: `bot:${b.id}`, main: b.name, avatar: b, sub: backendLabel(b.backend), on: b.id === D.botId, pick: () => setBot(b.id),
  })), when: () => bots.length > 0 });
  chooser(chChip, { title: t('channels:routines.where.label'), width: 300, items: () => channelOptions().map((c) => ({
    key: `channel:${c.id}`, main: c.kind === 'dm' ? c.name : `# ${c.name}`, avatar: c.kind === 'dm' ? botOf(c.botId) : null, sub: c.kind === 'dm' ? t('channels:routines.where.dm') : c.purpose || '', on: c.id === D.channelId,
    pick: () => { D.channelId = c.id; paintChannel(); paintState(); },
  })), when: () => channelOptions().length > 0 });
  const modePop = el('div', 'pop cpop');
  modePop.id = 'rsModePop';
  modePop.setAttribute('role', 'dialog');
  modePop.setAttribute('aria-label', t('channels:routines.mode.label'));
  modePop.hidden = true;
  dlg.append(modePop);
  const modePanel = placed(panel(modeChip.btn, modePop, { width: 340, render: () => renderMode({ pop: modePop, target: { mode: D.mode, modes: vocab.get(botOf(D.botId)?.backend) ?? {} }, on: { mode: (id) => { D.mode = id; modeTouched = true; paintMode(); } }, hide: () => modePanel.hide() }) }));
  chooser(timeoutChip, { title: t('channels:routines.timeout.label'), width: 220, items: () => {
    const list = M.TIMEOUT_MINUTES.includes(D.approvalTimeoutMin) ? M.TIMEOUT_MINUTES : [...M.TIMEOUT_MINUTES, D.approvalTimeoutMin].sort((a, b) => a - b);
    return list.map((m) => ({ key: `timeout:${m}`, main: M.minutesText(m, t), on: m === D.approvalTimeoutMin, pick: () => { D.approvalTimeoutMin = m; paintTimeout(); } }));
  } });
  chooser(notifyChip, { title: t('channels:routines.notify.label'), width: 300, items: () => M.NOTIFY_LEVELS.map((level) => ({
    key: `notify:${level}`, main: t(`channels:routines.notify.${level}.main`), sub: t(`channels:routines.notify.${level}.sub`), on: level === D.notify,
    pick: () => { D.notify = level; paintNotify(); },
  })) });
  const closePops = () => { closeChoices(); modePanel.hide(false); };

  // ---- bot を替えたとき: 語彙（承認モード）を読み、モードを整える
  async function ensureVocab(backend) {
    if (!backend || vocab.has(backend)) return;
    const modes = await host.loadModes(backend).catch(() => null);
    if (modes && Object.keys(modes).length) vocab.set(backend, modes);
  }
  async function setBot(id) {
    D.botId = id;
    const b = botOf(id);
    paintBot();
    botNote.hidden = true;
    await ensureVocab(b?.backend);
    if (D.botId !== id) return;
    const modes = vocab.get(b?.backend) ?? {};
    if (Object.keys(modes).length) {
      D.mode = modeTouched ? M.validRoutineMode(modes, D.mode) : M.defaultRoutineMode(modes, b?.mode);
      if (isNew) orig.mode = D.mode;
    }
    paintMode();
  }

  // ---- 検査の表示
  const clearErrors = () => {
    err.hidden = true;
    for (const f of [fName, fWhen, fWho, fPrompt]) { f.fe.hidden = true; f.fe.textContent = ''; }
  };
  const FIELD_OF = { name: fName, trigger: fWhen, bot: fWho, channel: fWho, prompt: fPrompt };
  function showErrors(errors) {
    clearErrors();
    let first = null;
    for (const [key, code] of Object.entries(errors)) {
      const f = FIELD_OF[key];
      if (!f) continue;
      f.fe.textContent = t(`channels:routines.error.${code}`);   // i18n-dynamic: channels:routines.error.
      f.fe.hidden = false;
      first ??= key;
    }
    const focusTarget = { name: nameIn, prompt: promptIn, bot: botChip.btn, channel: chChip.btn, trigger: whenBody.querySelector('input,button') ?? kindSeg.querySelector('button.on') }[first];
    focusTarget?.focus();
  }
  const showFail = (text) => { err.textContent = text; err.hidden = false; };

  // ---- 保存・試し・削除
  const syncFields = () => { D.name = nameIn.value; D.prompt = promptIn.value; };
  const dirty = () => { syncFields(); return !M.sameDraft(D, orig); };
  const setBusy = (on) => { busy = on; saveBtn.disabled = tryBtn.disabled = delBtn.disabled = on; };

  const valid = () => {
    syncFields();
    const v = M.validate(D);
    if (!v.ok) { showErrors(v.errors); return false; }
    clearErrors();
    return true;
  };

  /** サーバーへ今の内容を置く。新規は一時停止で作る（asTrial）。保存済みは直しがあれば更新。返り: routineId */
  async function persist({ asTrial }) {
    const fields = M.fieldsOf(D);
    if (!D.id) {
      let r = await invokeBase('routines.create', { ...fields, paused: asTrial });
      if (asTrial && r && !r.paused) r = await invokeBase('routines.pause', { routineId: r.id }).catch(() => r);
      D.id = r.id;
      D.trigger = structuredClone(r.trigger);
      current = r;
      store.put(r);
      tempCreated = asTrial;
      orig = structuredClone(D);
      return r.id;
    }
    if (dirty()) {
      const r = await invokeBase('routines.update', { routineId: D.id, ...fields });
      current = { ...current, ...r };
      D.trigger = structuredClone(r.trigger);
      store.put(current);
      orig = structuredClone(D);
    }
    return D.id;
  }

  async function save() {
    if (busy || !valid()) return;
    if (!D.id && enablement() && !await enablement().request(saveBtn)) return;
    setBusy(true);
    try {
      const wasTrial = tempCreated;
      const newHook = D.trigger.kind === 'webhook' && current?.trigger?.kind !== 'webhook';
      const id = await persist({ asTrial: false });
      if (wasTrial) {
        const r = await invokeBase('routines.resume', { routineId: id });
        current = { ...current, ...r };
        store.put(current);
      }
      finalized = true;
      if (newHook) {
        isNew = false; fState.f.hidden = false; delBtn.hidden = false;
        saveBtn.textContent = t('channels:routines.save');
        paintState(); paintWhen();
      } else closeSheet();
    } catch (e) {
      showFail(t('channels:routines.saveFailed', { error: message(e) }));
    } finally {
      setBusy(false);
    }
  }

  async function tryRun() {
    if (busy || !valid()) return;
    if (enablement() && !await enablement().request(document.activeElement)) return;
    setBusy(true);
    tried = true;
    res.replaceChildren(runMark(t('channels:feed.state.working')), document.createTextNode(t('channels:routines.try.running')));
    res.classList.remove('fail');
    try {
      const id = await persist({ asTrial: true });
      if (closed) { dropTemp(); return; }   // 作っている間に閉じられた
      const r = await invokeRunner('routines.run', { routineId: id, dryRun: true });
      if (!dlg.isConnected) return;
      const state = typeof r?.state === 'string' ? r.state : 'done';
      const summary = typeof r?.summary === 'string' ? r.summary : typeof r?.text === 'string' ? r.text : '';
      res.replaceChildren(document.createTextNode([stateText(state), summary].filter(Boolean).join(' · ')));
      res.classList.toggle('fail', state === 'failed');
    } catch (e) {
      if (!dlg.isConnected) return;
      res.textContent = t('channels:routines.try.failed', { error: message(e) });
      res.classList.add('fail');
    } finally {
      if (dlg.isConnected) setBusy(false);
    }
  }

  let deleteArmed = 0;
  function paintDelete() {
    delBtn.textContent = deleteArmed ? t('channels:routines.deleteConfirm') : t('channels:routines.delete');
    delBtn.classList.toggle('armed', Boolean(deleteArmed));
  }
  async function remove() {
    if (busy || !D.id) return;
    if (!deleteArmed) {
      deleteArmed = setTimeout(() => { deleteArmed = 0; paintDelete(); }, DELETE_CONFIRM_MS);
      paintDelete();
      return;
    }
    clearTimeout(deleteArmed);
    deleteArmed = 0;
    setBusy(true);
    try {
      await invokeBase('routines.delete', { routineId: D.id });
      store.drop(D.id);
      finalized = true;
      closeSheet();
    } catch (e) {
      showFail(t('channels:routines.deleteFailed', { error: message(e) }));
      paintDelete();
    } finally {
      setBusy(false);
    }
  }

  async function setPaused(paused) {
    if (isNew || busy || Boolean(current?.paused) === paused) return;
    setBusy(true);
    clearErrors();
    try {
      const r = await invokeBase(paused ? 'routines.pause' : 'routines.resume', { routineId: D.id });
      current = { ...current, ...r };
      store.put(current);
      paintState();
    } catch (e) {
      showFail(t('channels:routines.saveFailed', { error: message(e) }));
    } finally {
      setBusy(false);
    }
  }

  // ---- 閉じる（試しのために作った下書きは、確定しなければ消す）
  let closed = false;
  /** 試すために作った下書きを、確定しないまま閉じたら消す */
  function dropTemp() {
    if (!tempCreated || finalized || !D.id) return;
    const id = D.id;
    tempCreated = false;
    invokeBase('routines.delete', { routineId: id }).then(() => store.drop(id)).catch(() => {});
  }
  // Esc・［取り消す］・× のどれで閉じても通る後始末
  function closeSheet() {
    if (closed) return;
    closed = true;
    closePops();
    clearTimeout(deleteArmed);
    dropTemp();
    surface.close();
    queueMicrotask(done);
  }
  // 背後の押下: 打った内容があれば閉じない（誤って押して失わないように）
  dlg.addEventListener('click', (e) => { if (e.target === dlg && !dirty() && !tried) closeSheet(); });

  // ---- 入力
  onBtn.onclick = () => setPaused(false);
  offBtn.onclick = () => setPaused(true);
  openChannelBtn.onclick = () => {
    closeSheet();
    host.navigate({ kind: 'channel', id: D.channelId, ...(isOwnHost(hostId) ? {} : { hostId }) });
  };
  kindSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-when]');
    if (!b || b.disabled) return;
    D.trigger = M.switchKind(D.trigger, b.dataset.when);
    fWhen.fe.hidden = true;
    paintWhen();
  });

  // ---- 初期表示
  nameIn.value = D.name;
  promptIn.value = D.prompt;
  paintBot();
  paintChannel();
  paintTimeout();
  paintNotify();
  paintWhen();
  paintDelete();
  paintState();
  if (!bots.length) { botNote.textContent = t('channels:routines.who.noBots'); botNote.hidden = false; }
  (async () => {
    const b = botOf(D.botId);
    await ensureVocab(b?.backend);
    if (closed) return;
    const modes = vocab.get(b?.backend) ?? {};
    if (Object.keys(modes).length) {
      D.mode = isNew ? M.defaultRoutineMode(modes, b?.mode) : M.validRoutineMode(modes, D.mode);
      orig.mode = D.mode;
    }
    paintMode();
  })();
  paintMode();
  (isNew ? nameIn : promptIn).focus();

  return {
    isOpen: () => dlg.open,
    close: closeSheet,
    focus() { (dlg.querySelector('input,textarea') ?? dlg).focus(); },
    onEvent(ev) {
      if (ev?.type !== 'routinesChanged' || !D.id) return;
      if (normalizeRoutineHost(host, ev.hostId) !== hostId) return;
      if (ev.removed === D.id && !finalized) { finalized = true; closeSheet(); return; }
      if (ev.routine?.id === D.id) { current = { ...current, ...ev.routine }; paintState(); }
    },
  };
}

// ---------------------------------------------------------------- 部品

/** 押すチップ（.chip.fld-chip）。label に字を入れ替える。見た目は style.css の .chip */
function chipButton(id) {
  const btn = el('button', 'chip fld-chip');
  btn.type = 'button';
  btn.id = id;
  const lead = el('span', 'lead');
  lead.hidden = true;
  const label = el('span', 'v');
  const caret = GLYPH(CARET);
  caret.classList.add('caret');
  btn.append(lead, label, caret);
  return { btn, label, lead };
}
