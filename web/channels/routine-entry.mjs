// ルーティンの入口の部品: 見出しの［ルーティン n］・bot のページの畳んだ行「ルーティン」・時刻と状態の言い回し。
// シートは routine-sheet.mjs、一覧のデータは routine-store.mjs。ホストごとの一覧を、開いている面のホストで使い分ける。
import { el, svgEl } from '../dom.mjs';
import { t, fmt } from '../i18n.mjs';
import { getRoutineStore, normalizeRoutineHost, routineHostUnavailable } from './routine-store.mjs';
import { foldRow, loadErrorRow } from '../generated/react.mjs';
import { dayKind, triggerText, lastFailed, sortForSide } from './routine-model.mjs';
import { isOwnHost } from '../host-ref.mjs';

export const CLOCK = 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17zM12 7.5V12l3 2';
const PLUS = 'M12 5v14M5 12h14';

export const glyph = (d, cls = 'i') => {
  const svg = svgEl('svg', { class: cls, viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  for (const p of [].concat(d)) svg.append(svgEl('path', { d: p }));
  return svg;
};

/** 次に動く時刻の言い回し: 今日 23:00 / 明日 9:00 / 10/6（月）9:00 */
export function whenText(at, now = Date.now()) {
  if (!Number.isFinite(at)) return '';
  const time = fmt.time(at, { hour: 'numeric', minute: '2-digit' });
  const kind = dayKind(at, now);
  if (kind === 'today') return t('channels:routines.when.today', { time });
  if (kind === 'tomorrow') return t('channels:routines.when.tomorrow', { time });
  return t('channels:routines.when.date', { date: fmt.dateTime(at, { month: 'numeric', day: 'numeric', weekday: 'short' }), time });
}

/** 実行の状態の言い回し。失敗は「✕ 失敗」、成功を緑の ✓ では見せない（文字だけ） */
export function stateText(state) {
  if (!state) return '';
  // i18n-dynamic: channels:feed.state.
  const label = t(`channels:feed.state.${state}`);
  return state === 'failed' ? `✕ ${label}` : label;
}

const hostDetail = (hostId) => (isOwnHost(hostId) ? {} : { hostId });
const paintAvailability = (button, host, hostId, baseTitle = '') => {
  const reason = routineHostUnavailable(host, hostId);
  button.disabled = Boolean(reason);
  if (reason) button.title = reason;
  else if (baseTitle) button.title = baseTitle;
  else button.removeAttribute('title');
  return !reason;
};

// ---------------------------------------------------------------- チャンネルの見出し［ルーティン n］

/**
 * チャンネルの見出しに置く［ルーティン n］。n はこのチャンネルのルーティンの数（0 なら数を付けない）。
 * 押すと、無ければ作るシート、あれば「そのルーティン… / ルーティンを作る」のメニュー（host.showMenu）。
 * 見出しが描き直されて外れたら、自分で購読をやめる。ほかのホストが届かないときは薄く押せなくし、理由を title に出す
 */
export function headingButton(host, channel, hostId) {
  const at = normalizeRoutineHost(host, hostId);
  const store = getRoutineStore(host, at);
  const detailHost = hostDetail(at);
  const b = el('button', 'btn ch-routines');
  b.type = 'button';
  const count = el('span', 'rt-n');
  b.append(glyph(CLOCK), el('span', 'rtl', t('channels:routines.heading')), count);
  const paint = () => {
    const n = store.forChannel(channel.id).length;
    count.textContent = n ? String(n) : '';
    const label = n ? t('channels:routines.headingTitle', { count: n })
      : store.failed ? t('ui:settings.plus.loadFailed') : store.loaded ? t('channels:routines.headingNone') : t('channels:side.loading');
    paintAvailability(b, host, at, label);
    b.setAttribute('aria-label', n ? `${t('channels:routines.heading')} ${n}` : t('channels:routines.heading'));
  };
  const off = store.subscribe(() => { if (!b.isConnected && off) { off(); return; } paint(); });
  paint();
  b.onclick = (e) => {
    if (b.disabled) return;
    const mine = store.forChannel(channel.id);
    const retry = store.failed && !mine.length;
    if (retry && !store.stopped) { void store.refresh(); return; }
    if (!mine.length && !retry) {
      if (store.loaded) host.openRoutine({ channelId: channel.id, ...detailHost });
      return;
    }
    const r = b.getBoundingClientRect();
    host.showChannelMenu({ x: Math.round(r.left), y: Math.round(r.bottom + 4) }, [
      ...(retry ? [{ label: t('channels:feed.retry'), onClick: () => store.refresh() }] : []),
      ...mine.map((x) => {
        const reason = store.snapshotReason(x.id);
        return { label: `${x.name}${x.paused ? ` · ${t('channels:routines.paused')}` : ''}`,
          disabled: Boolean(reason), title: reason,
          onClick: () => { if (!reason) host.openRoutine({ routineId: x.id, ...detailHost }); } };
      }),
      { label: t('channels:routines.new'), onClick: () => host.openRoutine({ channelId: channel.id, ...detailHost }) },
    ], t('channels:routines.headingMenu', { name: channel.name }), b);
    e.stopPropagation();
  };
  return b;
}

// ---------------------------------------------------------------- bot のページの畳んだ行「ルーティン」

/**
 * bot のページ（web/ui/channels/BotPage.tsx が持つ #botView）の畳んだ行の 1 つ「ルーティン」。右に「なし」「n 件」、開くとその bot のルーティンの行（名前・読み・次の時刻）と［ルーティンを作る］。
 * 置き場は web/ui/channels/BotPage.tsx が用意した #botRoutinesSlot（畳んだ行の並びの 2 番目）。routine-sheet.mjs の show(view) が差し込む
 */
export function botBlock(host) {
  const fold = foldRow({ id: 'botRoutines', title: t('channels:routines.title') });
  const root = fold.el;
  root.classList.add('bp-routines');
  const list = el('div', 'bp-rt-list');
  const add = el('button', 'btn bp-rt-add');
  add.type = 'button';
  add.append(glyph(PLUS), t('channels:routines.new'));
  fold.body.append(list, add);
  let botId = null, channels = new Map();
  let hostId = null, store = null, offStore = null;
  const useStore = (nextHostId) => {
    const at = normalizeRoutineHost(host, nextHostId);
    if (store && at === hostId) return;
    offStore?.();
    hostId = at;
    store = getRoutineStore(host, at);
    offStore = store.subscribe(() => { if (root.isConnected) paint(); });
  };
  const paint = () => {
    const mine = botId ? sortForSide(store.forBot(botId)) : [];
    // bot が無い間（畳んでいる間）はホストを調べない。自分のホストが無い画面では宛先が決まらず NO_HOST になる
    const reason = botId ? routineHostUnavailable(host, hostId) : '';
    fold.setValue(mine.length ? t('channels:bot.fold.count', { n: mine.length })
      : store?.failed ? t('ui:settings.plus.loadFailed') : store?.loaded ? t('channels:bot.fold.none') : t('channels:side.loading'));
    const rows = mine.map((r) => {
      const row = el('button', `bp-rt${r.paused ? ' paused' : ''}`);
      row.type = 'button';
      row.dataset.id = r.id;
      const rowReason = store.snapshotReason(r.id) || reason;
      row.disabled = Boolean(rowReason);
      row.setAttribute('aria-disabled', String(row.disabled));
      if (rowReason) row.title = rowReason;
      const ch = channels.get(r.channelId);
      const meta = [triggerText(r.trigger, t), ch ? `#${ch.name}` : ''].filter(Boolean).join(' · ');
      const when = r.paused ? t('channels:routines.paused') : whenText(r.nextAt);
      row.append(el('span', 'bp-rt-name', r.name), el('span', 'bp-rt-meta', meta));
      if (lastFailed(r)) row.append(el('span', 'bp-rt-fail', stateText('failed')));
      if (when) row.append(el('span', 'bp-rt-when', when));
      row.onclick = () => { if (!row.disabled) host.openRoutine({ routineId: r.id, ...hostDetail(hostId) }); };
      return row;
    });
    if (store?.failed) {
      rows.push(loadErrorRow({ className: '', retryLabel: t('channels:feed.retry'), retry: () => store.refresh() }));
    }
    list.replaceChildren(...rows);
    add.disabled = Boolean(reason);
    if (reason) add.title = reason;
    else add.removeAttribute('title');
  };
  add.onclick = () => { if (!add.disabled) host.openRoutine({ botId, ...hostDetail(hostId) }); };
  return {
    el: root,
    /** bot が替わった（null なら畳む）。channels は id → Channel（名前の字に使う）。hostId はその bot のホスト */
    setBot(id, byId, nextHostId) { if (id) useStore(nextHostId); botId = id; channels = byId ?? channels; root.hidden = !id; if (!id) root.open = false; paint(); },
  };
}
