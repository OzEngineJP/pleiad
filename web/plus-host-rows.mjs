// Plus のブラウザーの脇のいちばん下: 開いている PC の窓の行と、PC の一覧を開く「リモート ›」の入口（docs/design-system.md「PC の窓」）。
// デスクトップのリモートの印（web/remote-badge.mjs の脇のいちばん下の行）と同じ形・同じ置き場所で、同じ画面には並ばない。
//   窓の行（⇄ ホスト名 · 状態）: 押すと、最小化と前に出すを切り替える（前に出ていれば最小化、そうでなければ前に出す）
//   リモート ›: 押すと PC の一覧の面が上に開く（PC の行・更新が必要な PC の案内・0 件時はワークスペースごとの案内）。PC の行を押すと、その PC の窓を開く
// 700px 以下では、同じ行を引き出しの下に置く（行は 44px の高さ）。
import { t as translate } from './i18n.mjs';
import { el, icon, chevron } from './dom.mjs';
import { dismissPopup } from './dismiss-popup.mjs';
import { deviceIcon, rmIcon } from './remote-parts.mjs';

const SWAP = 'M4 8h13l-3-3M20 16H7l3 3';

/**
 * PC の一覧の行の補足（「オフライン」「許可が要ります」など）。何も言うことが無ければ空
 * @param {{ status?: string, updateRequired?: boolean, approved?: boolean }} host
 */
export function hostSub(host, t = translate) {
  if (host.updateRequired) return t('app.hostRows.update');
  if (host.status === 'offline') return t('app.hostRows.offline');
  return host.approved ? '' : t('app.hostRows.approve');
}

/**
 * @param {object} o
 * @param {HTMLElement} o.side  行を末尾に付ける脇（#sidebar）
 * @param {ReturnType<typeof import('./window-model.mjs').createWindowModel>} o.model
 * @param {() => { id: string, name?: string, kind: string, status?: string, approved?: boolean, updateRequired?: boolean }[]} o.hosts  いまのホストの一覧
 * @param {() => string[]} [o.updatesRequired]  版が古くて開けない PC の名前の一覧（組織のワークスペース）
 * @param {() => { kind?: string, name?: string } | null | undefined} [o.workspace]  今のワークスペース
 * @param {(id: string) => string} [o.stateOf]  窓の帯の状態の文字
 * @param {(id: string) => void} o.onToggle  窓の行が押された
 * @param {(hostId: string) => void} o.onOpenHost  PC の一覧の行が押された
 * @param {() => void} [o.onOpenList]  一覧の面を開くとき（ホストの一覧を読み直す）
 * @param {() => boolean} [o.narrow]
 */
export function createHostRows({ doc = document, side, model, hosts, updatesRequired = () => [], workspace = () => null,
  stateOf = () => '', onToggle, onOpenHost, onOpenList = () => {}, narrow = () => false, t = translate }) {
  const area = el('div', 'rm-area');
  area.id = 'plusHostRows';
  const entry = el('button', 'rm-item entry');
  entry.type = 'button';
  entry.id = 'plusHostEntry';
  entry.setAttribute('aria-haspopup', 'dialog');
  entry.setAttribute('aria-expanded', 'false');
  entry.setAttribute('aria-controls', 'plusHostPop');
  const entryLabel = el('span', 'host', t('app.hostRows.entry'));
  entry.append(icon(SWAP), entryLabel, chevron());
  area.append(entry);

  const pop = el('div', 'pcpop');
  pop.id = 'plusHostPop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', t('app.hostRows.label'));
  const head = el('div', 'hd', t('app.hostRows.heading'));
  const list = el('div', 'rm-list');
  pop.append(head, list);

  function emptyMessage() {
    const ws = workspace();
    if (ws?.kind === 'personal') return t('app.hostRows.nonePersonal');
    const name = String(ws?.name ?? '').trim();
    if (name) return t('app.hostRows.noneOrg', { name });
    return t('app.hostRows.none');
  }

  function paintPop() {
    const pcs = hosts().filter(host => host.kind === 'pc');
    const stale = (updatesRequired() ?? []).map(name => String(name ?? '').trim()).filter(Boolean);
    const items = pcs.map(host => {
      const row = el('button', 'rm-row');
      row.type = 'button';
      row.dataset.host = host.id;
      const name = el('span', 'nm', host.name || host.id);
      const sub = hostSub(host, t);
      const text = el('span', 'tx');
      text.append(name);
      if (sub) text.append(el('span', 'sb', sub));
      row.append(rmIcon(deviceIcon({ name: host.name })), text, chevron());
      row.onclick = () => { setOpen(false); onOpenHost(host.id); };
      return row;
    });
    for (const name of stale) {
      const row = el('div', 'rm-row rm-row-static');
      row.dataset.updateRequired = name;
      const text = el('span', 'tx');
      text.append(el('span', 'sb', t('app.hostRows.updateRequired', { name })));
      row.append(rmIcon(deviceIcon({ name })), text);
      items.push(row);
    }
    list.replaceChildren(...(items.length ? items : [el('p', 'none', emptyMessage())]));
  }

  function setOpen(open) {
    if (open) {
      onOpenList();
      paintPop();
      // 広い画面では、入口の行の上・脇のレールの右に出す（狭い画面は CSS で下端に広げる）
      if (!narrow()) {
        const row = entry.getBoundingClientRect();
        const bound = side.getBoundingClientRect();
        pop.style.left = `${Math.round(bound.left + 62)}px`;
        pop.style.bottom = `${Math.max(8, Math.round((doc.defaultView?.innerHeight ?? 800) - row.top + 8))}px`;
      } else pop.style.left = pop.style.bottom = '';
    }
    pop.hidden = !open;
    entry.setAttribute('aria-expanded', String(open));
    entry.classList.toggle('on', open);
  }

  entry.onclick = event => { event.stopPropagation(); setOpen(pop.hidden); };
  pop.addEventListener('click', event => event.stopPropagation());
  const undismiss = dismissPopup({ doc, isOpen: () => !pop.hidden, surfaces: () => [pop], opener: () => entry, close: () => setOpen(false) });

  /** 窓の行を、モデルの今に合わせて並べ直す（開いている窓。最小化していても残る） */
  function paint() {
    const rows = model.list().map(win => {
      const row = el('button', 'rm-item win-row');
      row.type = 'button';
      row.dataset.host = win.id;
      row.classList.toggle('cur', win.front && !win.min);
      row.classList.toggle('minned', win.min);
      const state = stateOf(win.id);
      row.append(icon(SWAP), el('span', 'host', win.label));
      if (state) row.append(el('span', 'state', state));
      row.title = win.label;
      row.setAttribute('aria-pressed', String(win.front && !win.min));
      row.onclick = () => onToggle(win.id);
      return row;
    });
    area.replaceChildren(...rows, entry);
    if (!pop.hidden) paintPop();
  }

  const stop = model.subscribe(paint);
  paint();
  side.append(area);
  // 面は body の直下（脇の下端に重ねる。脇の overflow に切られない）
  doc.body.append(pop);

  return {
    area, entry, pop, paint,
    setOpen,
    dispose() {
      stop();
      undismiss();
      area.remove();
      pop.remove();
    },
  };
}
