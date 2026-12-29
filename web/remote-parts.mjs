// 設定のホストと端末まわり（web/remote-hosts.mjs の ほかの PC へ、web/plus-settings.mjs など）が使う DOM の部品。
// 行・まとまりの見出し・詳しい画面・＋ の流れのダイアログ（アプリを入れる › つなぎ方 › つなぐ › 完了）。見え方は web/manage-panel.css の .rm-*。
// 名前・コードは相手の端末から来るので、文字は必ず textContent で入れる（el / svgEl）。
import { el, svgEl, dialogCloseButton } from './dom.mjs';
import { t } from './i18n.mjs';
import { closeDialog, openDialog } from './motion.mjs';
import { openExternalLink } from './link-open.mjs';
import { isPersonalKind } from './workspace-key.mjs';

/** 16×16 の線画（svg.i と同じ線幅・丸端）。端末の種類と、画面の小さな印 */
const ICONS = {
  phone: [['rect', { x: 4.25, y: 1.5, width: 7.5, height: 13, rx: 1.6 }], ['path', { d: 'M7 12.4h2' }]],
  tablet: [['rect', { x: 2.5, y: 1.5, width: 11, height: 13, rx: 1.6 }], ['path', { d: 'M7 12.4h2' }]],
  laptop: [['path', { d: 'M3.5 10V4.6c0-.6.4-1 1-1h7c.6 0 1 .4 1 1V10M1.5 12.5h13' }]],
  monitor: [['rect', { x: 1.75, y: 2.5, width: 12.5, height: 8.5, rx: 1.2 }], ['path', { d: 'M6 14h4M8 11v3' }]],
  cloud: [['path', { d: 'M4.2 11.6h7.3a2 2 0 0 0 .3-4 2.8 2.8 0 0 0-5.4-.7 1.9 1.9 0 0 0-2.2 4.7z' }]],
  chevron: [['path', { d: 'm6.5 4 4 4-4 4' }]],
  back: [['path', { d: 'm9.5 4-4 4 4 4' }]],
  plus: [['path', { d: 'M8 3v10M3 8h10' }]],
  external: [['path', { d: 'M7 3.5H4.5c-.6 0-1 .4-1 1v7c0 .6.4 1 1 1h7c.6 0 1-.4 1-1V9M9.5 3h3.5v3.5M13 3 8 8' }]],
  check: [['path', { d: 'm3.5 8.5 3 3 6-7' }]],
  gear: [['circle', { cx: 8, cy: 8, r: 2 }], ['path', { d: 'M6.5 1.5h3l.4 2 1 .6 1.9-.6 1.5 2.6-1.5 1.3v1.2l1.5 1.3-1.5 2.6-1.9-.6-1 .6-.4 2h-3l-.4-2-1-.6-1.9.6-1.5-2.6 1.5-1.3V7.4L1.7 6.1l1.5-2.6 1.9.6 1-.6z' }]],
  copy: [['rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.4 }], ['path', { d: 'M10.5 3.2V3c0-.6-.4-1-1-1H3.5c-.6 0-1 .4-1 1v6c0 .6.4 1 1 1h.2' }]],
  user: [['circle', { cx: 8, cy: 5.8, r: 2.6 }], ['path', { d: 'M2.8 14c.7-2.5 2.8-4 5.2-4s4.5 1.5 5.2 4' }]],
};

export function rmIcon(name, cls = '') {
  const svg = svgEl('svg', { class: `i${cls ? ` ${cls}` : ''}`, viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  for (const [tag, attrs] of ICONS[name] ?? []) svg.append(svgEl(tag, attrs));
  return svg;
}

/** 中継の URL の見せる部分（ホスト名）。読めなければそのまま */
export function relayHost(url) {
  const s = String(url ?? '').trim();
  if (!s) return '';
  try { return new URL(s).host || s; } catch { return s; }
}

/**
 * 端末の行の絵。スマホ・タブレット・PC。タブレットは種類（platform）では分からないので名前で見分ける（iPad・Tab・タブレット）。
 * PC は名前に laptop / book があればノート、無ければ画面
 */
export function deviceIcon({ platform, name } = {}) {
  const p = String(platform ?? '').toLowerCase(), n = String(name ?? '');
  if (p === 'ios' || p === 'android') return /ipad|tablet|\btab\b|タブレット/i.test(n) ? 'tablet' : 'phone';
  return /laptop|book|ノート/i.test(n) ? 'laptop' : 'monitor';
}

export function button(text, onclick, className = 'btn') {
  const b = el('button', className, text);
  b.type = 'button';
  if (onclick) b.onclick = onclick;
  return b;
}

/** 絵と文字のボタン（「＋ 端末を追加」「コピー」） */
export function iconButton(iconName, text, onclick, className = 'btn') {
  const b = button('', onclick, className);
  b.append(rmIcon(iconName), document.createTextNode(text));
  return b;
}

/** まとまりの見出し（「自分の中継サーバー」）。行の名前より小さく弱い。右側にトグル等の要素を置ける */
export function groupHead(text, tail = null) {
  const gh = el('div', 'rm-gh', text);
  if (tail) {
    const span = el('span', 'rm-gt');
    span.append(tail);
    gh.append(span);
  }
  return gh;
}

/**
 * 一覧の 1 行。押すと onclick。sub は弱い字の 2 行目。› の位置は、その行の詳しい画面を開くなら名前の左（detail）、
 * ほかのページへ移るなら右の端。off は使えなくなった行（名前も弱い字）
 */
export function listRow({ icon, name, sub = '', onclick, key, detail = false, off = false }) {
  const row = onclick ? button('', onclick, `rm-row${off ? ' rm-off' : ''}`) : el('div', 'rm-row');
  if (key) row.dataset.fk = key;
  const text = el('span', 'rm-rt');
  const label = el('span', 'rm-nm', name);
  if (detail) {
    const lead = el('span', 'rm-lead-nm');
    lead.append(rmIcon('chevron'), label);
    text.append(lead);
  } else text.append(label);
  if (sub) text.append(el('span', 'rm-sub', sub));
  row.append(rmIcon(icon), text);
  if (onclick && !detail) {
    const end = el('span', 'rm-end');
    end.append(rmIcon('chevron'));
    row.append(end);
  }
  return row;
}

/** 設定のスイッチの行（SettingRow と同じ見た目）。行のどこを押しても切り替わる */
export function switchRow({ label, reason = '', checked, disabled, key, onToggle }) {
  const row = el('div', 'setting-row setting-row-clickable');
  const info = el('div', 'setting-row-info'), name = el('div', 'setting-row-name'), actions = el('div', 'setting-row-actions');
  name.append(el('span', 'setting-row-label', label));
  info.append(name);
  if (reason) info.append(el('small', 'setting-row-desc setting-row-strong', reason));
  const sw = switchButton(label, onToggle);
  sw.setAttribute('aria-checked', String(checked));
  sw.disabled = disabled;
  sw.dataset.fk = key;
  actions.append(sw);
  row.append(info, actions);
  row.onclick = e => { if (!sw.contains(e.target)) sw.click(); };
  return row;
}

/** 詳しい画面の頭（一覧のタブの名前の「‹ ほかの PC」と、絵つきの名前） */
export function detailHead({ icon, name, onBack }) {
  const back = button('', onBack, 'rm-back');
  back.dataset.fk = 'back';
  back.append(rmIcon('back'), document.createTextNode(t('settings.tab.hosts')));
  const title = el('h3', 'rm-dt-name');
  title.append(rmIcon(icon), el('span', null, name));
  return [back, title];
}

/** 項目と値の表。値が空の行は出さない */
export function keyValues(pairs) {
  const dl = el('dl', 'rm-kv');
  for (const [k, v] of pairs) {
    if (!v) continue;
    const dd = el('dd', null, typeof v === 'object' ? null : v);
    if (typeof v === 'object') dd.append(v);
    dl.append(el('dt', null, k), dd);
  }
  return dl;
}

/**
 * 一覧の PC の行の右に歯車を付け、開いていれば「この PC を使うワークスペース」の選択を下に出す。
 * 文字は呼び出し側が渡す（labels）。切り替えは onToggle(workspace, enabled)、歯車は onGear
 */
export function workspaceBox({ row, opened, busy, failed, rows, labels, onGear, onToggle }) {
  const box = el('div');
  const header = el('div', 'hs-other-ws-head');
  const gear = button('', onGear, 'btn btn-icon hs-other-ws-gear');
  gear.append(rmIcon('gear'));
  gear.title = labels.title;
  gear.setAttribute('aria-label', labels.button);
  gear.setAttribute('aria-expanded', String(opened));
  gear.dataset.fk = labels.gearKey;
  header.append(row, gear);
  box.append(header);
  if (!opened) return box;
  const fieldset = el('fieldset', 'hs-other-ws');
  fieldset.setAttribute('aria-busy', String(Boolean(busy)));
  fieldset.append(el('legend', null, labels.title));
  for (const workspace of rows) {
    fieldset.append(switchRow({
      label: isPersonalKind(workspace.kind) ? labels.personal : workspace.name,
      reason: workspace.reason === 'pc_not_allowed' ? labels.pcNotAllowed : '',
      checked: workspace.enabled, disabled: Boolean(busy) || workspace.reason !== null,
      key: `${labels.gearKey}-${workspace.id}`, onToggle: () => onToggle(workspace, !workspace.enabled),
    }));
  }
  for (const [show, text, role] of [[busy && !rows.length, labels.loading, 'status'], [failed, labels.failed, 'alert']]) {
    if (!show) continue;
    const line = el('p', null, text);
    line.setAttribute('role', role);
    fieldset.append(line);
  }
  box.append(fieldset);
  return box;
}

/** スイッチ（.cx-sw）。名前は読み上げ用に aria-label へ */
export function switchButton(label, onclick) {
  const sw = button('', onclick, 'cx-sw');
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-label', label);
  return sw;
}

/** 外へのリンク（pleiad.dev・中継サーバーの立て方）。アプリの中では既定のブラウザーか内蔵ブラウザーで開く */
export function externalLink(text, url) {
  const a = el('a', 'rm-ext');
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  a.append(document.createTextNode(text), rmIcon('external'));
  a.onclick = e => { e.preventDefault(); e.stopPropagation(); openExternalLink(url); };
  return a;
}

export const INSTALL_URL = 'https://pleiad.dev/';

/** アプリを入れる の段の PC の中身（大きな画面の絵と「相手の PC に Pleiad を入れます」と pleiad.dev） */
export function installPcBody() {
  const box = el('div', 'rm-inst');
  const big = el('span', 'rm-big-ic');
  big.append(rmIcon('monitor'));
  const stack = el('div', 'rm-stack');
  stack.append(el('p', 'rm-lead', t('settings.remote.wizard.installPc')), externalLink('pleiad.dev', INSTALL_URL));
  box.append(big, stack);
  return box;
}

/** つなぎ方 の段で選ぶ接続方法。{ current, onPick, items } */
export function methodOptions({ current, onPick, items }) {
  const opts = el('div', 'rm-opts');
  opts.setAttribute('role', 'radiogroup');
  opts.setAttribute('aria-label', t('settings.remote.detail.method'));

  for (const item of items) {
    const val = item.value ?? item.key;
    const lbl = item.label ?? item.name;
    const isChecked = val === current;
    const option = el('div', 'rm-row rm-opt');
    option.setAttribute('role', 'radio');
    option.setAttribute('aria-checked', String(isChecked));
    option.dataset.fk = val;
    if (item.disabled) {
      option.setAttribute('aria-disabled', 'true');
    } else {
      option.tabIndex = isChecked ? 0 : -1;
      option.onclick = () => onPick(val);
      option.onkeydown = e => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.isComposing) {
          e.preventDefault();
          onPick(val);
          return;
        }
        if (!['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const radios = [...opts.querySelectorAll('[role="radio"]:not([aria-disabled="true"])')];
        const next = (radios.indexOf(option) + (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : radios.length - 1)) % radios.length;
        onPick(radios[next].dataset.fk);
        opts.querySelector(`[data-fk="${radios[next].dataset.fk}"]`)?.focus();
      };
    }
    const text = el('span', 'rm-rt');
    text.append(el('span', 'rm-nm', lbl));
    if (item.sub) {
      const s = el('span', 'rm-sub');
      s.append(item.sub);
      text.append(s);
    }
    option.append(el('span', `rm-rd${isChecked ? ' on' : ''}`), text);
    opts.append(option);
  }
  return opts;
}

/** 完了 の段の中身（チェックの丸と「{name} をつなぎました」） */
export function doneBody(name) {
  const done = el('div', 'rm-done');
  const ck = el('span', 'rm-ck');
  ck.append(rmIcon('check'));
  done.append(ck, el('p', 'rm-lead', t('settings.remote.wizard.done', { name })));
  return done;
}

export function errorLine(text) {
  const p = el('p', 'rm-err', text);
  p.setAttribute('role', 'alert');
  return p;
}

export function spinner() {
  const spin = svgEl('svg', { class: 'rm-spin', viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  spin.append(svgEl('circle', { class: 'rm-spin-track', cx: 8, cy: 8, r: 6 }), svgEl('path', { class: 'rm-spin-arc', d: 'M8 2a6 6 0 0 1 6 6' }));
  return spin;
}

/** 待っている間の一行（回る印と文字） */
export function waitLine(text) {
  const p = el('p', 'rm-wait');
  p.setAttribute('role', 'status');
  p.append(spinner(), el('span', null, text));
  return p;
}

/** 入力欄（見出しつき）。note は欄の下の弱い字（環境変数の値を使っている、など） */
export function field(labelText, input, note = null) {
  const label = el('label', 'rm-field');
  label.append(el('span', 'rm-flabel', labelText), input);
  if (note) label.append(note);
  return label;
}

export function textInput({ type = 'text', placeholder = '', autocomplete = 'off', key, mono = false } = {}) {
  const i = document.createElement('input');
  i.type = type; i.placeholder = placeholder; i.autocomplete = autocomplete; i.spellcheck = false;
  i.className = `rm-inp${mono ? ' rm-mono' : ''}`;
  if (key) i.dataset.fk = key;
  return i;
}

/** 確認コードの見出しと大きな数字 */
export function confirmCode(code) {
  const box = el('div');
  box.append(el('span', 'rm-flabel', t('settings.remote.wizard.codeLabel')), el('p', 'rm-ccode', code));
  return box;
}

export const STEP_KEYS = ['install', 'method', 'connect', 'done'];

/**
 * ＋ の流れのダイアログ。やめる・閉じるは右上の ✖（文字のボタンは置かない）。下の並びは（空き）|「戻る」「次へ」で、閉じる段は「戻る」だけ（完了の段は下の並びなし）。
 * 閉じる段は、完了の段（steps の 'done'）か、render で closing を渡した段（端末を追加 の つなぐ。待ちながら閉じられる）。
 * 中身は render で渡す。sig が前と同じなら作り直さない（状態の知らせのたびに打ち込み中の欄や居場所を崩さない）
 * @param onCancel ✖・Esc
 * @param steps    段の名前（settings.remote.wizard.steps.*）。端末を追加 は install・method・connect の 3 段（承認 2026-10-21）
 */
export function createWizard({ id, onCancel, steps: stepKeys = STEP_KEYS }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'rm-wiz';
  dialog.id = id;
  dialog.setAttribute('aria-labelledby', `${id}Title`);
  dialog.addEventListener('cancel', e => { e.preventDefault(); onCancel(); });
  document.body.append(dialog);
  let sig = null;

  /**
   * @param o.title    「端末を追加」「PC を追加」
   * @param o.step     段の番号（0 から）
   * @param o.body     中身の要素の配列
   * @param o.next     { label?, disabled?, onclick }。閉じる段で渡さなければ置かない
   * @param o.back     戻る（0 段目は場所だけ取って見せない。閉じる段では closing: true で渡した段だけ出す）
   * @param o.closing  この段の下の並びを「戻る」だけにする（既定は 'done' の段だけ）
   * @param o.sig      中身の見え方を決める値。同じなら作り直さない（next.disabled は作り直さずに直す）
   */
  function render(o) {
    const closing = o.closing ?? stepKeys[o.step] === 'done';
    const nextSig = JSON.stringify([o.title, o.step, o.sig ?? null, o.next?.label ?? '', closing, o.closing === true && Boolean(o.back)]);
    if (dialog.open && nextSig === sig) {
      // 押せるかどうかだけ変わったときは、ボタンだけ直す（打ち込み中の欄を作り直さない）
      const next = dialog.querySelector('[data-fk=next]');
      if (next) next.disabled = Boolean(o.next?.disabled);
      return false;
    }
    sig = nextSig;
    const focusKey = dialog.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    const title = el('h2', 'rm-wiz-t', o.title);
    title.id = `${id}Title`;
    const steps = el('ol', 'rm-stp');
    steps.setAttribute('aria-label', t('settings.remote.wizard.steps.label'));
    stepKeys.forEach((key, i) => {
      const li = el('li', i < o.step ? 'done' : i === o.step ? 'cur' : '');
      if (i === o.step) li.setAttribute('aria-current', 'step');
      const n = el('span', 'rm-n');
      if (i < o.step) n.append(rmIcon('check')); else n.textContent = String(i + 1);
      // i18n-dynamic: settings.remote.wizard.steps.
      li.append(n, document.createTextNode(t(`settings.remote.wizard.steps.${key}`)));
      steps.append(li);
    });
    const body = el('div', 'rm-wiz-b');
    body.append(...o.body);
    const foot = el('div', 'rm-wiz-f');
    const next = button(o.next?.label ?? t('settings.remote.wizard.next'), o.next?.onclick, 'btn btn-primary');
    next.dataset.fk = 'next';
    next.disabled = Boolean(o.next?.disabled);
    const x = dialogCloseButton(onCancel, 'dialog-close-corner');
    x.dataset.fk = 'close';
    if (closing) {
      foot.append(el('span', 'rm-sp'));
      if (o.closing === true && o.back) {
        const back = button(t('settings.remote.wizard.back'), o.back, 'btn btn-quiet');
        back.dataset.fk = 'back';
        foot.append(back);
      }
      if (o.next?.onclick) foot.append(next);
    } else {
      const back = button(t('settings.remote.wizard.back'), o.back, 'btn btn-quiet');
      back.dataset.fk = 'back';
      if (o.step === 0 || !o.back) { back.classList.add('rm-hide'); back.tabIndex = -1; back.setAttribute('aria-hidden', 'true'); }
      foot.append(el('span', 'rm-sp'), back, next);
    }
    dialog.replaceChildren(title, x, steps, body, ...(foot.querySelector('button') ? [foot] : []));
    if (!dialog.open) openDialog(dialog);
    const again = focusKey && dialog.querySelector(`[data-fk="${focusKey}"]`);
    // 居場所は前と同じ部品へ。無ければ最初の入力欄、それも無ければ「次へ」（押せなければ ✖）
    (again && !again.disabled ? again : body.querySelector('input:not([disabled])') ?? (next.isConnected && !next.disabled ? next : x))?.focus();
    return true;
  }
  function close() { sig = null; if (dialog.open) closeDialog(dialog); }
  return { dialog, render, close, get open() { return dialog.open; } };
}

export function focusRemoteControl(root, { keys, whenOutside }) {
  if (whenOutside && root.contains(document.activeElement)) return;
  const controls = Array.from(root.querySelectorAll('[data-fk]'));
  for (const key of keys) {
    const control = controls.find(control => control.dataset.fk === key);
    if (control) { control.focus(); break; }
  }
}

/**
 * 一覧の面を描き直す。前と同じ見え方なら触らない。居場所（data-fk の付いた部品）は描き直した後も同じ部品へ戻す
 */
export function paintInto(root, sig, build) {
  if (root.dataset.sig === sig) return;
  root.dataset.sig = sig;
  const active = root.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
  root.replaceChildren(...build());
  if (active) root.querySelector(`[data-fk="${CSS.escape(active)}"]`)?.focus();
}
