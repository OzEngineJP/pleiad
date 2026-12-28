// 行の保存のプライバシー案内の入れ物を、今見えている入力欄へ移す。
// 案内そのものは 1 つだけ。入力欄の中に入れるので、欄の高さ（--composer-h）に案内の高さも入り、履歴の末尾を隠さない。
export const COMPOSER_SURFACES_CHANGED = 'pleiad:composer-surfaces-changed';

/** 入力欄の見え方が替わった（Chats ⇄ Channels、スレッドの開閉、板の状態） */
export function signalComposerSurfacesChanged(doc = document) {
  doc.dispatchEvent(new Event(COMPOSER_SURFACES_CHANGED));
}

function inertOn(form) {
  for (let node = form; node; node = node.parentElement) if (node.inert) return true;
  return false;
}

function usable(form) {
  if (!form?.isConnected || form.hidden || inertOn(form)) return false;
  const box = form.getBoundingClientRect();
  if (!box.width || !box.height) return false;
  const style = form.ownerDocument.defaultView?.getComputedStyle(form);
  return style?.display !== 'none' && style?.visibility !== 'hidden';
}

function beforeInput(form) {
  const children = [...form.children];
  return children.find(node => node.id === 'connNoteHost' || node.id.endsWith('ConnNoteHost'))
    ?? children.find(node => node.classList.contains('cbox')) ?? null;
}

/**
 * 見えている入力欄へ host を移す。開いているスレッドを優先し、次にチャンネルの流れ（DM を含む）、最後に Chats。
 * どれも見えていなければ今の場所に残す（その入力欄が隠れるので案内も見えない）。
 */
export function placeRowsPrivacyHost(host) {
  const doc = host.ownerDocument;
  const target = ['thComposer', 'chFeedComposer', 'composer'].map(id => doc.forms.namedItem(id)).find(usable);
  if (!target) return null;
  target.insertBefore(host, beforeInput(target));
  return target.id;
}

export function watchRowsPrivacyPlacement(host) {
  const doc = host.ownerDocument;
  const place = () => placeRowsPrivacyHost(host);
  doc.addEventListener(COMPOSER_SURFACES_CHANGED, place);
  place();
  return () => doc.removeEventListener(COMPOSER_SURFACES_CHANGED, place);
}
