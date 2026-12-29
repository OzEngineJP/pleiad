// ブラウザ画面の単体試験が使う jsdom 環境の補助。
// web/dom.mjs の el() は globalThis.document を使うため、試験の間だけ document と window を差し込み、終わったら戻す。
import { JSDOM } from 'jsdom';
import { settleReactViews } from './react-views.mjs';

/** 脇（#sidebar）だけがある空の画面を作る */
export function makeEnv({ width = 1280, height = 800, url = 'about:blank' } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><aside id="sidebar"></aside></body></html>', { pretendToBeVisual: true, url });
  const { window } = dom;
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
  const keys = ['document', 'window'];
  const previous = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  Object.defineProperty(globalThis, 'document', { value: window.document, writable: true, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: window, writable: true, configurable: true });
  return {
    window, document: window.document, side: window.document.getElementById('sidebar'),
    /** pointer 系のイベント（jsdom の PointerEvent の代わりに MouseEvent。clientX・clientY・button を持つ） */
    pointer(target, type, init = {}) {
      target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }));
    },
    async restore() {
      await settleReactViews();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
      window.close();
    },
  };
}

/** 偽の localStorage */
export function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    map,
  };
}
