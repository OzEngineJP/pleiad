import { dismissPopup } from './dismiss-popup.mjs';
// リモートの窓の印（docs/specs/remote-relay.md の 1。2026-11-09 承認: 帯のバッジから脇のいちばん下の行へ。案 A）。
// 端末のアプリ（デスクトップ版の desktop/remote-preload.cjs）が window.plyRemote を渡したときだけ描く。
// 脇のいちばん下に差しの青の 1 行「⇄ リモート: ホスト名」を常に出す（閉じるボタンは無い）。
// 押すと接続の情報と「この窓を閉じる」の小さな面が上向きに開く。畳んだレールでは ⇄ を設定の上、
// 700px 以下ではタイトルの下の行に「· ⇄ ホスト名」（.host-sub。モバイル版の殻と同じ置き方）を出す。
// 帯の色は脇と同じ面（style.css の .titlebar。client.mjs の paintTitleBar が読んで OS へ送る）。
// つながらないとき（中継・ホストがオフライン）はバッジに状態を添え、面に「再試行」を出す。取り消されたら本体が読み直して
// プロキシの案内のページを出す（desktop/remote-windows.cjs）。線が止まった（外された・止められた ほか）・Plus が止まっている間も
// 状態を添える（再試行は出さない。何をすればよいかは会話の画面の案内 web/connection-status.mjs）。
import { t, fmt } from './i18n.mjs';
import { el, icon } from './dom.mjs';

const ARROWS = 'M4 8h13l-3-3M20 16H7l3 3';
const RETRYABLE = new Set(['offline', 'host-offline']);
const STATES = new Set(['connecting', 'connected', 'offline', 'host-offline', 'revoked', 'reapprove', 'removed', 'blocked', 'limit', 'update', 'signed-out', 'paused', 'stopped']);

/** plyRemote を画面で使う形に。無い・形が違えば null（ローカルの窓・ブラウザー版） */
export function remoteInfo(remote) {
  if (!remote || typeof remote !== 'object' || typeof remote.hostId !== 'string' || !remote.hostId) return null;
  const text = v => (typeof v === 'string' ? v : '');
  return { hostId: remote.hostId, host: text(remote.hostName) || remote.hostId.slice(0, 8), relay: text(remote.relay), device: text(remote.device), platform: text(remote.platform), shell: text(remote.shell) || 'desktop' };
}

/**
 * モバイル（Android・iOS）のアプリの殻の中か。殻が plyRemote に shell: 'mobile' を付ける。
 * モバイルでは Plus の購入への誘導（値段・プランの案内・Web の購入画面へのリンク）を出さない。
 * ログイン・アカウントの管理・Plus の機能は両 OS で出す
 */
export const inMobileShell = (remote = globalThis.window?.plyRemote) => remoteInfo(remote)?.shell === 'mobile';

/**
 * この窓から通話の音声（/voice-ws）がホストへ届くか。デスクトップのリモートの窓（core/remote/device-proxy.mjs）とローカル・ブラウザーは通す。
 * モバイルのアプリは、殻のプロキシ（DeviceProxy.kt・DeviceProxy.swift）が /voice-ws を通す版だけが plyRemote.voice を付ける。
 * 付けていない古いアプリは /voice-ws を 404 で断るので、マイクを求めずに「アプリを更新する」と知らせる（web/voice/index.mjs・設定 › 通話）
 */
export const shellPassesVoice = (remote = globalThis.window?.plyRemote) => !inMobileShell(remote) || remote.voice === true;

/**
 * バッジと面に出すもの。status は plyRemote.status() / onStatus の値。
 * まだ受け取っていない（無い）間は「接続しています…」を添える（つながる前から平常の形に見せない）。知らない状態はつながっているとみなす
 */
export function badgeView(info, status) {
  const state = status == null ? 'connecting' : STATES.has(status.state) ? status.state : 'connected';
  return {
    host: info.host,
    label: t('remote.badgeLabel'),
    // i18n-dynamic: remote.state.
    stateText: t(`remote.state.${state}`),
    // つながっている間はバッジに状態を書かない（常に出るので短く）。それ以外は添える
    suffix: state === 'connected' ? '' : t(`remote.state.${state}`),
    title: t('remote.badgeTitle', { host: info.host }),
    state,
    connectedAt: Number.isFinite(status?.connectedAt) ? status.connectedAt : null,
    retry: RETRYABLE.has(state),
  };
}

/**
 * バッジ・レールの ⇄・タイトルの下の添え字と面を作る。plyRemote が無ければ何もしない（null）。
 *   remote: window.plyRemote、doc: document
 */
export function setupRemoteBadge({ remote = globalThis.window?.plyRemote, doc = globalThis.document, back } = {}) {
  const info = remoteInfo(remote);
  if (!info || !doc?.body) return null;
  doc.documentElement.classList.add('remote');
  if (info.shell === 'mobile') return setupHostBar({ info, remote, doc, back });

  const badge = el('button', 'remote-badge');
  badge.type = 'button';
  badge.id = 'remoteBadge';
  badge.setAttribute('aria-expanded', 'false');
  badge.setAttribute('aria-controls', 'remotePop');
  const label = el('span', 'lbl'), host = el('span', 'host'), suffix = el('span', 'state');
  badge.append(icon(ARROWS), label, host, suffix);

  // 畳んだレールの ⇄（設定の上に置く）と、700px 以下のタイトルの下の添え字（.host-sub。行の先頭）
  const rail = el('button', 'btn btn-icon remote-rail');
  rail.type = 'button';
  rail.id = 'remoteRail';
  rail.setAttribute('aria-expanded', 'false');
  rail.setAttribute('aria-controls', 'remotePop');
  rail.append(icon(ARROWS));

  const col = doc.querySelector?.('.title-col');
  let sub = null, subHost = null, subState = null;
  if (col) {
    sub = el('button', 'host-sub');
    sub.type = 'button';
    sub.id = 'remoteSub';
    sub.setAttribute('aria-expanded', 'false');
    sub.setAttribute('aria-controls', 'remotePop');
    subHost = el('span', 'host');
    subState = el('span', 'state');
    const arrows = icon(ARROWS);
    arrows.setAttribute('aria-hidden', 'true');
    sub.append(arrows, subHost, subState);
    const line = col.querySelector('.title-sub');
    if (line) line.insertBefore(sub, line.children[0] ?? null); else col.append(sub);
  }

  const pop = el('div', 'pop remote-pop');
  pop.id = 'remotePop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', t('remote.pop.label'));
  const heading = el('b', 'remote-host');
  const facts = el('dl');
  const acts = el('div', 'acts');
  const retry = el('button', 'btn', t('remote.pop.retry'));
  retry.type = 'button';
  const close = el('button', 'btn', t('remote.pop.close'));
  close.type = 'button';
  acts.append(retry, close);
  pop.append(heading, facts, acts);

  let view = badgeView(info, null);
  let opener = badge;
  function paint(status) {
    if (status !== undefined) view = badgeView(info, status);
    label.textContent = view.label;
    host.textContent = view.host;
    suffix.textContent = view.suffix ? `· ${view.suffix}` : '';
    suffix.hidden = !view.suffix;
    badge.title = view.title;
    badge.dataset.state = view.state;
    // レールの ⇄・添え字にも同じ状態を写す（読み上げ名は「リモート: ホスト名 · 状態」）
    const name = `${view.label} ${view.host}${view.suffix ? ` · ${view.suffix}` : ''}`;
    rail.title = view.title;
    rail.setAttribute('aria-label', name);
    rail.dataset.state = view.state;
    if (sub) {
      subHost.textContent = view.host;
      subState.textContent = view.suffix ? ` · ${view.suffix}` : '';
      subState.hidden = !view.suffix;
      sub.title = view.title;
      sub.setAttribute('aria-label', name);
      sub.dataset.state = view.state;
    }
    heading.textContent = view.host;
    const rows = [[t('remote.pop.state'), view.stateText]];
    if (info.relay) rows.push([t('remote.pop.relay'), info.relay]);
    if (view.connectedAt) rows.push([t('remote.pop.connectedAt'), fmt.dateTime(view.connectedAt)]);
    if (info.device) rows.push([t('remote.pop.device'), info.device]);
    facts.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', null, k), el('dd', null, v)]));
    retry.hidden = !view.retry;
  }
  function setOpen(open) {
    pop.hidden = !open;
    // 700px 以下の添え字（#remoteSub）から開いたときは、その行の直下に出す（開いた元に合わせる。2026-11-09 のずれ直し）。
    // 脇の行・レールの ⇄ から開くときは今までどおり窓の下端に固定（style.css の bottom:44px / left:12px）
    if (open && sub && opener === sub && typeof sub.getBoundingClientRect === 'function') {
      const r = sub.getBoundingClientRect();
      const vw = doc.defaultView?.innerWidth ?? 1024;
      const w = Math.min(300, vw - 24);   // style.css の width:min(300px,calc(100vw - 24px)) と同じ
      pop.style.left = `${Math.max(12, Math.min(r.left, vw - w - 12))}px`;
      pop.style.top = `${r.bottom + 6}px`;
      pop.style.bottom = 'auto';
    } else {
      pop.style.left = pop.style.top = pop.style.bottom = '';
    }
    for (const b of [badge, rail, sub]) b?.setAttribute('aria-expanded', String(open));
  }
  const toggle = e => { e.stopPropagation(); opener = e.currentTarget ?? badge; setOpen(pop.hidden); };
  badge.onclick = toggle;
  rail.onclick = toggle;
  if (sub) sub.onclick = toggle;
  pop.addEventListener('click', e => e.stopPropagation());
  dismissPopup({ doc, isOpen: () => !pop.hidden, surfaces: () => [pop],
    opener: () => opener, close: () => setOpen(false) });
  retry.onclick = () => { Promise.resolve(remote.retry?.()).catch(() => {}); };
  close.onclick = () => { remote.closeWindow?.(); };

  // 脇のいちばん下に置く。帯は掴んで窓を動かす場所で、印は脇の中の行
  const side = doc.querySelector('#sidebar');
  if (side) side.append(badge); else doc.body.append(badge);
  doc.querySelector('#railTools')?.append(rail);
  // 面は body の直下（fixed で脇のいちばん下の行の上に開く）。帯は aria-hidden なので、面は帯の外の要素にする
  const bar = doc.querySelector('.titlebar');
  if (bar) bar.after(pop); else doc.body.prepend(pop);
  paint();
  Promise.resolve(remote.status?.()).then(s => { if (s) paint(s); }).catch(() => {});
  remote.onStatus?.(s => paint(s));
  return { badge, pop, rail, sub, paint, view: () => view };
}

const BACK = 'M15 6l-6 6 6 6';

/**
 * モバイル版の殻（docs/specs/remote-relay.md の H1 配置・塗りなし）。
 * ホスト名を 2 か所に置き、見せる方は画面の幅で CSS が決める（style.css の「モバイル版の殻」）:
 *   - 701px 以上: 上端の帯（脇と同じ面）の左に「‹ ⇄ ホスト名」の pill（.host-bar の .remote-badge）
 *   - 700px 以下: タイトルの下に差しの青の添え字「⇄ ホスト名」（.title-col の .host-sub）
 * どちらも押すとホスト一覧へ戻る（殻の backToHosts）。面（接続の情報・この窓を閉じる）は出さない。帯は safe-area の内側に置く
 *   back: 戻る関数（既定は押したときの window.backToHosts。plyRemote.backToHosts があればそちら）
 */
function setupHostBar({ info, remote, doc, back }) {
  doc.documentElement.classList.add('remote-mobile');
  const bar = el('div', 'host-bar');
  bar.id = 'hostBar';
  const badge = el('button', 'remote-badge host-back');
  badge.type = 'button';
  badge.id = 'remoteBadge';
  const host = el('span', 'host'), suffix = el('span', 'state');
  const backIcon = icon(BACK);
  backIcon.classList.add('back');
  badge.append(backIcon, icon(ARROWS), host, suffix);
  bar.append(badge);
  // タイトルの下の添え字（700px 以下）。タイトルの列が無い画面（テスト）では作らない
  const col = doc.querySelector?.('.title-col');
  let sub = null, subHost = null, subState = null;
  if (col) {
    sub = el('button', 'host-sub');
    sub.type = 'button';
    sub.id = 'hostSub';
    subHost = el('span', 'host');
    subState = el('span', 'state');
    const arrows = icon(ARROWS);
    arrows.setAttribute('aria-hidden', 'true');
    sub.append(arrows, subHost, subState);
    // 題の下の 2 行目の先頭（依頼元・端末の AI からの前）に置く
    const line = col.querySelector('.title-sub');
    if (line) line.insertBefore(sub, line.children[0] ?? null); else col.append(sub);
  }

  let view = badgeView(info, null);
  function paint(status) {
    if (status !== undefined) view = badgeView(info, status);
    host.textContent = view.host;
    suffix.textContent = view.suffix ? `· ${view.suffix}` : '';
    suffix.hidden = !view.suffix;
    badge.title = t('remote.backToHostsTitle', { host: view.host });
    badge.setAttribute('aria-label', `${t('remote.backToHosts')}: ${view.host}${view.suffix ? ` · ${view.suffix}` : ''}`);
    badge.dataset.state = view.state;
    if (sub) {
      subHost.textContent = view.host;
      subState.textContent = view.suffix ? ` · ${view.suffix}` : '';
      subState.hidden = !view.suffix;
      sub.title = badge.title;
      sub.setAttribute('aria-label', badge.getAttribute('aria-label'));
      sub.dataset.state = view.state;
    }
  }
  badge.onclick = () => {
    // 殻が後から入れても拾えるよう、押したときに探す
    const fn = back ?? globalThis.window?.backToHosts;
    const go = typeof remote.backToHosts === 'function' ? () => remote.backToHosts() : typeof fn === 'function' ? fn : null;
    if (go) Promise.resolve().then(go).catch(() => {});
  };
  if (sub) sub.onclick = () => badge.onclick();
  doc.body.prepend(bar);
  paint();
  Promise.resolve(remote.status?.()).then(s => { if (s) paint(s); }).catch(() => {});
  remote.onStatus?.(s => paint(s));
  return { bar, badge, sub, pop: null, paint, view: () => view };
}
