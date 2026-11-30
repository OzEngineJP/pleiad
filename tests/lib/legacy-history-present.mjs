// Previous history renderer for DOM parity fixtures.
import { fileReference, baseName } from '../../web/file-reference.mjs';
import { langFromPath, esc, fileAnchor } from '../../web/md-render.mjs';
import { codeBlock, presentImg, withCsp } from '../../web/render.mjs';
import { visualizationFrame, openVisualizationTab, visualizationBundleNotice, visualizationOsAllowed } from '../../web/visualize-frame.mjs';
import { wireWiden } from '../../web/visualize-widen.mjs';
import { el } from "../../web/dom.mjs";
import { t } from "../../web/i18n.mjs";
import { moreIcon, panelIcon, openInBrowserIcon } from '../../web/icons.mjs';
import { isLazy, presentBodyUrl, fetchPresentBody, whenNear } from '../../web/present-lazy.mjs';
import { renderWorktreeLine } from '../../web/worktree-ui.mjs';
import { renderChromeHandoverLine, renderChromeClosedLine } from '../../web/chrome-control.mjs';
import { renderChromeProfileLine } from '../../web/chrome-profile-menu.mjs';
import { renderChromeDownloadLine } from '../../web/chrome-downloads.mjs';
import { renderSettingsChangeLine } from '../../web/settings-trace.mjs';

// iframe の中身の高さは sandbox かつスクリプト無しでは測れない。
// 妥協案として固定高 + 縦スクロールにし、段階的に高さを選べるようにする。
const HEIGHTS = [["small", 240], ["medium", 440], ["large", 760]];

// i18n-dynamic: timeline.present.kind.
// i18n-dynamic: timeline.present.height.
const kindLabel = (kind) => (kind === "html" ? "HTML" : t(`timeline.present.kind.${kind}`));

/**
 * 本文が印のままの提示（ADR 0182）の枠。見える近くに来るまで本文を取らず、高さは本物の枠（iframe の既定 150px）と同じにして、
 * 差し替えても下の行が動かないようにする。取れなかったときは押すともう一度取る
 */
function lazyHold() {
  const hold = el('div', 'present-lazy');
  const shimmer = () => {
    hold.replaceChildren(el('span', 'history-line'));
    hold.removeAttribute('role');
    hold.setAttribute('aria-busy', 'true');
    hold.setAttribute('aria-label', t('timeline.present.loadingBody'));
  };
  shimmer();
  hold.failed = (retry) => {
    hold.replaceChildren(el('div', 'present-note', t('timeline.present.bodyFailed')));
    hold.removeAttribute('aria-busy');
    hold.setAttribute('role', 'button');
    hold.tabIndex = 0;
    hold.onclick = () => { hold.onclick = null; hold.tabIndex = -1; shimmer(); retry(); };
  };
  return hold;
}

/** 印の本文を、近づいたときに取って place(text) に渡す。取れなければ枠を「もう一度」にする */
function loadWhenNear(hold, ev, place) {
  const run = () => fetchPresentBody(ev, 'content').then(place, () => hold.failed(run));
  whenNear(hold, run);
}

/**
 * present イベントをカード要素にする。
 * @param {{kind:"image"|"html"|"text"|"file", caption?:string, path?:string,
 *          content?:string, dataUri?:string, truncated?:boolean}} ev
 * @returns {HTMLElement}
 */
export function renderPresent(ev) {
  const e = ev ?? {};
  // 返答の下の変更の行（kind: 'git'。ADR 0085）は、記録をやめた（ADR 0354）。古い保存分はここへ来る前に省く（web/timeline.mjs）が、
  // 来ても「未知の種類」のカードにせず、何も出さない
  if (e.kind === 'git') { const none = el('div'); none.hidden = true; return none; }
  // worktree で始めた印の行（ADR 0089）
  if (e.kind === 'worktree') return renderWorktreeLine(e);
  // 引き継いで戻した行（エージェントの Chrome の窓。ADR 0154）
  if (e.kind === 'chromeHandover') return renderChromeHandoverLine(e);
  // エージェントが Chrome のプロフィールを切り替えた行
  if (e.kind === 'chromeProfile') return renderChromeProfileLine(e);
  if (e.kind === 'chromeClosed') return renderChromeClosedLine(e);
  // Chrome のウィンドウで終わったダウンロードの行（docs/inapp-browser.md「ダウンロード」）
  if (e.kind === 'chromeDownload') return renderChromeDownloadLine(e);
  // 作業中に設定を変えた跡の行（docs/design-system.md「作業中の設定の変更」・ADR 0341）
  if (e.kind === 'settingsChange') return renderSettingsChangeLine(e);
  const kind =["image", "html", "text", "file", "visualization"].includes(e.kind) ? e.kind : "text";
  const card = el("figure", `present present-${kind}`);

  const cap = el("figcaption", "present-cap");
  cap.append(el("span", "present-kind", kindLabel(kind)));
  cap.append(el("span", "present-title", e.caption ?? ""));
  card.append(cap);

  const body = el("div", "present-body");
  card.append(body);

  if (kind === 'visualization' && !e.truncated) {
    if (e.error) body.append(el('div', 'present-note', e.error));
    else {
      card.classList.add('visualize-seamless');
      card.addEventListener('pointerleave', () => card.classList.remove('point'));
      card.setAttribute('aria-label', t('timeline.present.namedVisualization', { title: e.caption || kindLabel(kind) }));
      cap.remove();
      const lazyContent = isLazy(e, 'content');
      if (lazyContent) {
        const hold = lazyHold();
        body.append(hold);
        loadWhenNear(hold, e, (text) => hold.replaceWith(visualizationFrame(text, e.caption, { conversation: true, bundle: e.bundle })));
      } else body.append(visualizationFrame(e.content ?? '', e.caption, { conversation: true, bundle: e.bundle }));
      // 本文が印のままの提示は、保存・サイドパネル・ブラウザーで開くを押したときに本文を取ってから渡す
      const withContent = (use) => lazyContent ? fetchPresentBody(e, 'content').then(use).catch(() => {}) : use(e.content ?? '');
      const controls = el('span', 'present-tools');
      controls.setAttribute('role', 'group');
      controls.setAttribute('aria-label', t('filePreview.visual.actions'));
      controls.append(el('span', 'visualize-title', `${kindLabel(kind)} · ${e.caption ?? ''}`));
      // 見出し行は狭いので、操作はアイコンにしてラベルは title / aria-label に持たせる。
      const tool = (icon, label, className = '') => {
        const b = el('button', `h-btn h-icon ${className}`.trim());
        b.type = 'button'; b.innerHTML = icon; b.title = label; b.setAttribute('aria-label', label);
        controls.append(b);
        return b;
      };
      // 「広げる / 元の幅に戻す」はその場で広げるだけ（列の幅を越えて本文の領域の右端まで。web/visualize-widen.mjs、ADR 0252）。
      // 「ページで開く」は別のボタン: 会話の Chrome のタブへ、無ければ右の欄へ映す（ADR 0295 の 4。狭い画面は右の欄）
      const widen = tool('', '');
      wireWiden(card, widen);
      const open = tool(panelIcon, t('timeline.present.open'), 'visualize-open');
      open.addEventListener('click', event => {
        if (openVisualizationTab(e.bundle, open, e.caption ?? '', e.path)) { event.stopImmediatePropagation(); return; }
        event.stopImmediatePropagation();
        return withContent(content => open.dispatchEvent(new CustomEvent('ply-visualize-browser', { bubbles:true,
          detail:{ content, title:e.caption ?? '', bundle:e.bundle, path:e.path ?? '' } })));
      }, { capture:true });
      // 「外で開く」は元の HTML を既定のブラウザーへ。元のパスがあって、サーバーのある PC の画面（OS の操作）のときだけ
      if (e.path && visualizationOsAllowed()) {
        const external = tool(openInBrowserIcon, t('browser.openExternal'), 'visualize-external');
        external.addEventListener('click', event => { event.stopImmediatePropagation();
          external.dispatchEvent(new CustomEvent('ply-visualize-external', { bubbles:true, detail:{ path:String(e.path) } })); }, { capture:true });
      }
      // 「⋯」は可視化のメニュー（元のファイルをエクスプローラー・会話に保存した版・パスをコピー・HTML を保存。web/file-preview.mjs）
      // withContent は束を持たない記録の「HTML を保存」が使う従来の道（中身から直接保存）
      const more = tool(moreIcon, t('files.currentActions'), 'visualize-menu');
      more.addEventListener('click', event => { event.stopImmediatePropagation();
        const rect = more.getBoundingClientRect();
        more.dispatchEvent(new CustomEvent('ply-visualize-menu', { bubbles:true,
          detail:{ x:rect.left, y:rect.bottom + 4, path:e.path ?? '', hash:e.bundle?.hash, entry:e.bundle?.entry, title:e.caption ?? '', withContent } })); }, { capture:true });
      const notice = visualizationBundleNotice(e.bundle);
      if (notice) body.append(el('p', 'present-note', notice));

      card.append(controls);
      if (e.mode === 'wide') card.classList.add('visualize-wide');
    }
  } else if (e.truncated) {
    body.append(el("div", "present-note", t("timeline.present.truncated")));
  } else if (kind === "image") {
    // 本文が印のままの画像は、<img> が本文の URL を直に読む（loading=lazy で近づいてから取る。HTTP の覚えが効く）
    const pending = isLazy(e, 'dataUri');
    const src = presentImg(pending ? presentBodyUrl(e, 'dataUri') : e.dataUri ?? e.path);
    if (src === null) body.append(el("div", "present-note", t("timeline.present.badImage")));
    else {
      const img = el("img");
      if (pending) {
        // 読めるまでの枠（高さが 0 から伸びて下の行を押さない）。読めなかったら画像の枠のまま「表示できない」
        img.classList.add('present-pending');
        img.addEventListener('load', () => img.classList.remove('present-pending'), { once: true });
        img.addEventListener('error', () => {
          const note = el('div', 'present-note', t('timeline.present.badImage'));
          img.replaceWith(note);
        }, { once: true });
      }
      img.src = src;
      img.alt = e.caption ?? "";
      img.loading = "lazy";
      // パスを持たせる（拡大表示の下端・右クリックのメニューが使う）
      if (e.path && fileReference(String(e.path))) img.dataset.filePath = String(e.path);
      body.append(img);
    }
  } else if (kind === "html") {
    // sandbox は空属性。allow-scripts は絶対に付けない（設計メモ §7 の Bet）
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.loading = "lazy";
    frame.style.height = `${HEIGHTS[1][1]}px`;
    if (isLazy(e, 'content')) {
      const hold = lazyHold();
      body.append(hold);
      loadWhenNear(hold, e, (text) => { frame.srcdoc = withCsp(text); hold.replaceWith(frame); });
    } else { frame.srcdoc = withCsp(e.content ?? ""); body.append(frame); }

    // 高さを段階的に選ばせる。中身の高さは測れないので、これが現実的な落とし所
    const tools = el("span", "present-tools");
    for (const [label, px] of HEIGHTS) {
      const b = el("button", "h-btn", t(`timeline.present.height.${label}`));
      b.type = "button";
      if (px === HEIGHTS[1][1]) b.classList.add("on");
      b.onclick = () => {
        frame.style.height = `${px}px`;
        for (const o of tools.children) o.classList.toggle("on", o === b);
      };
      tools.append(b);
    }
    cap.append(tools);
  } else {
    if (isLazy(e, 'content')) {
      const hold = lazyHold();
      body.append(hold);
      loadWhenNear(hold, e, (text) => {
        const code = el('div');
        code.innerHTML = codeBlock(String(text ?? ''), langFromPath(e.path));
        hold.replaceWith(...code.childNodes);
      });
    } else body.innerHTML = codeBlock(String(e.content ?? ""), langFromPath(e.path));
  }

  // 元パスを小さく添える。ファイルリンクなので押すと右パネルで開き、⋯・右クリックで操作が出る
  if (e.path && kind !== "visualization") {
    const p = el("div", "present-path");
    const full = String(e.path), ref = fileReference(full);
    if (ref) {
      p.innerHTML = fileAnchor({ path: full, line: null }, `<code>${esc(full)}</code>`, " code-link") +
        `<button type="button" class="btn btn-icon file-more" data-file-menu="${esc(full)}" aria-haspopup="menu" aria-label="${esc(t("files.actionsFor", { name: baseName(full) }))}" title="${esc(t("files.actionsFor", { name: baseName(full) }))}">${moreIcon}</button>`;
    } else p.append(el("code", null, full));
    card.append(p);
  }  return card;
}
