/** 検索で開いた欄を、本文の中から探して示す（Plus の本文の Shadow DOM の中も見る） */

const FIND_MS = 3000;
const LOOK_MS = 100;
const FLASH_MS = 1200;

function findLabel(node: ParentNode, label: string): HTMLElement | undefined {
  for (const child of Array.from(node.children)) {
    const element = child as HTMLElement;
    if (element.dataset?.settingLabel === label) return element;
    const hit = findLabel(element.shadowRoot ?? element, label);
    if (hit) return hit;
  }
  return undefined;
}

function flash(element: HTMLElement) {
  element.scrollIntoView?.({ block: 'center' });
  const duration = parseFloat(getComputedStyle(element).getPropertyValue('--dur-flash')) * 1000 || FLASH_MS;
  const lit = { background: 'var(--surface-sel)', boxShadow: '0 0 0 6px var(--surface-sel)', borderRadius: 'var(--r-s)' };
  element.animate?.([lit, { ...lit, offset: 0.55 }, { background: 'transparent', boxShadow: '0 0 0 6px transparent', borderRadius: 'var(--r-s)' }], { duration });
}

/**
 * root の中の、名前（data-setting-label）が label の行まで送り、一瞬だけ色を付ける。
 * 読み込んでから描かれる行もあるので、少しの間だけ待つ。見つからなければ、開いたページのまま終わる。返り値で止める
 */
export function showSettingField(root: ParentNode, label: string) {
  const started = performance.now();
  let timer = 0;
  const look = () => {
    const element = findLabel(root, label);
    if (element) { flash(element); return; }
    // wait: 本文の読み込みを待つ。行が描かれたか、上限を過ぎたら終わり
    if (performance.now() - started < FIND_MS) timer = window.setTimeout(look, LOOK_MS);
  };
  look();
  return () => window.clearTimeout(timer);
}
