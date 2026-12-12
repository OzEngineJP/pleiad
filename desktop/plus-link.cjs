'use strict';
// pleiad:// リンクのうち、Pleiad Plus の入口をこの端末で出す印を変えるもの。
//   pleiad://plus/enable   印を立てる（visibility: optin の間だけ効く）
//   pleiad://plus/disable  印を外す
//   pleiad://open?workspace=<id>&hash=<#pleiad/…>  組織のリンク（app.pleiad.dev）を PC 版でそのまま開く
// それ以外の pleiad://…（pleiad://pair など）と pleiad 以外は null。呼び出し側が今までどおり扱う・無視する

/** リンクの URL から 'enable' | 'disable' | null */
function plusLinkAction(raw) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch { return null; }
  if (url.protocol !== 'pleiad:') return null;
  const seg = `${url.hostname || ''}${url.pathname || ''}`.replace(/\/+$/, '').toLowerCase();
  if (seg === 'plus/enable') return 'enable';
  if (seg === 'plus/disable') return 'disable';
  return null;
}

/** 起動・2 つ目の起動の argv から最初に見つかったリンクの動作（無ければ null） */
function plusLinkArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) { const action = plusLinkAction(arg); if (action) return action; }
  return null;
}

function isAppReturnLink(raw) {
  return typeof raw === 'string' && /^pleiad:\/\/app\/?$/i.test(raw.trim());
}

/**
 * pleiad://open?workspace=<id>&hash=<#pleiad/…> → { workspace, hash }。組織のリンクを PC 版の中で開くための印。
 * hash は #pleiad/ で始まるものだけ（それ以外は null）。workspace は無くてもよい（個人）
 */
function openLinkTarget(raw) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch { return null; }
  if (url.protocol !== 'pleiad:') return null;
  const seg = `${url.hostname || ''}${url.pathname || ''}`.replace(/\/+$/, '').toLowerCase();
  if (seg !== 'open') return null;
  const hash = url.searchParams.get('hash') ?? '';
  if (!/^#pleiad\/[^\s]*$/.test(hash)) return null;
  const workspace = url.searchParams.get('workspace');
  return { workspace: workspace && workspace.length <= 200 ? workspace : null, hash };
}

/** argv から最初に見つかった open リンク（無ければ null） */
function openLinkArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) { const target = openLinkTarget(arg); if (target) return target; }
  return null;
}

module.exports = { plusLinkAction, plusLinkArgv, isAppReturnLink, openLinkTarget, openLinkArgv };
