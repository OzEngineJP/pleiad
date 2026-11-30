import { el } from './dom.mjs';
import { startMermaidSandbox } from './md-mermaid-sandbox.mjs';
import { renderMermaidDiagram, mermaidImageHtml, mermaidErrorHtml, mermaidControlsHtml, mermaidDialogHtml } from './md-mermaid.mjs';

// i18n-dynamic: timeline.md.mermaid.
const MESSAGE = 'ply-md-mermaid';
const libraryUrl = new URL('./vendor/mermaid/mermaid-12.4.0.min.js', import.meta.url);
const cache = new Map();
const pending = new Map();
let frame, sequence = 0, observer;

async function connectRenderer() {
  // The opaque-origin sandbox can't access the app's authenticated static assets.
  const response = await fetch(libraryUrl);
  if (!response.ok) throw new Error('Mermaid asset unavailable');
  const library = await response.text();
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  const node = el('iframe');
  node.className = 'md-mermaid-sandbox';
  node.tabIndex = -1;
  node.setAttribute('aria-hidden', 'true');
  node.title = 'Mermaid';
  node.setAttribute('sandbox', 'allow-scripts');
  node.referrerPolicy = 'no-referrer';
  node.srcdoc = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<script nonce="${nonce}">(${startMermaidSandbox})(${JSON.stringify(MESSAGE)}, document.currentScript.nonce, ${renderMermaidDiagram})</script>`;
  const ready = new Promise(resolve => node.addEventListener('load', resolve, { once: true }));
  window.addEventListener('message', ({ source, origin, data }) => {
    if (source !== node.contentWindow || origin !== 'null' || data?.type !== MESSAGE) return;
    pending.get(data.id)?.(data);
  });
  document.body.append(node);
  await ready;
  node.contentWindow.postMessage({ type: MESSAGE, library }, '*');
  return node;
}

function renderer() {
  frame ??= connectRenderer().catch(error => {
    frame = undefined;
    throw error;
  });
  return frame;
}

function diagram(source, theme) {
  const key = JSON.stringify([source, theme]);
  if (cache.has(key)) return cache.get(key);
  const work = new Promise(resolve => {
    const id = ++sequence;
    const timeout = setTimeout(() => finish({ reason: 'unavailable' }), 15000);
    function finish(result) {
      clearTimeout(timeout);
      pending.delete(id);
      resolve(result);
    }
    pending.set(id, finish);
    renderer().then(node => {
      if (pending.has(id)) node.contentWindow?.postMessage({ type: MESSAGE, id, source, theme }, '*');
    }, () => finish({ reason: 'unavailable' }));
  }).then(result => {
    if (result.reason === 'unavailable' && cache.get(key) === work) cache.delete(key);
    return result;
  });
  // Chat can reinsert the same HTML throughout streaming. Reuse pending and completed diagrams.
  cache.set(key, work);
  if (cache.size > 24) cache.delete(cache.keys().next().value);
  return work;
}

function palette() {
  const css = getComputedStyle(document.documentElement);
  const token = (name) => css.getPropertyValue(name).trim();
  const fontFamily = token('--font');
  return {
    darkMode: css.colorScheme === 'dark',
    paper: token('--surface-paper'), ink: token('--ink'),
    line: token('--line-strong'), muted: token('--ink-weak'), fontFamily,
  };
}

function enlarged(result, t) {
  const template = document.createElement('template');
  template.innerHTML = mermaidDialogHtml(result, {
    label: t('timeline.md.mermaid.diagram'), close: t('timeline.md.mermaid.close'),
  });
  const dialog = template.content.firstElementChild;
  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

// 入力の挿入後に図を読み、操作を結線する。起動時に一度呼ぶ。
export function installMarkdownMermaid(t) {
  if (!globalThis.customElements || customElements.get('md-mermaid')) return;
  class MarkdownMermaid extends HTMLElement {
    #request;
    #result;
    #preview;
    #error;
    #sourceMode = false;
    #dialog;

    connectedCallback() {
      if (globalThis.IntersectionObserver) {
        observer ??= new IntersectionObserver(entries => {
          for (const { target, isIntersecting } of entries) {
            if (!isIntersecting) continue;
            observer.unobserve(target);
            target.refreshDiagram();
          }
        }, { rootMargin: '160px 0px' });
        observer.observe(this);
      } else {
        queueMicrotask(() => this.refreshDiagram());
      }
    }

    disconnectedCallback() {
      observer?.unobserve(this);
      this.#dialog?.close();
      this.#request = undefined;
    }

    async refreshDiagram(activeOnly = false) {
      if (activeOnly && !this.#request) return;
      const code = this.querySelector('pre code');
      if (!code || !this.isConnected) return;
      const request = diagram(code.textContent, palette());
      this.#request = request;
      const result = await request;
      if (this.#request !== request || !this.isConnected) return;
      if (result === this.#result) return;
      this.#result = result;
      if (!this.#preview && result.svg) this.#setupPreview();
      if (this.#preview) this.#preview.innerHTML = result.svg ? mermaidImageHtml(result, t('timeline.md.mermaid.diagram')) : '';
      if (this.#dialog?.open) {
        if (result.svg) {
          const scroller = this.#dialog.querySelector('.md-mermaid-dialog-scroll');
          scroller.innerHTML = mermaidImageHtml(result, t('timeline.md.mermaid.diagram'), 1.5);
        } else this.#dialog.close();
      }
      this.#error?.remove();
      if (!result.svg) {
        this.insertAdjacentHTML('beforeend', mermaidErrorHtml(t(`timeline.md.mermaid.${result.reason}`)));
        this.#error = this.lastElementChild;
      }
      this.#updateView();
    }

    #setupPreview() {
      const block = this.querySelector('.code-block');
      const actions = block.querySelector('.code-actions');
      actions.insertAdjacentHTML('beforeend', mermaidControlsHtml({
        code: t('timeline.md.mermaid.code'), expand: t('timeline.md.mermaid.expand'),
      }));
      actions.querySelector('.md-mermaid-switch').addEventListener('click', () => {
        this.#sourceMode = !this.#sourceMode;
        this.#updateView();
      });
      actions.querySelector('.md-mermaid-expand').addEventListener('click', () => {
        this.#dialog = enlarged(this.#result, t);
      });
      this.#preview = el('div', 'md-mermaid-preview');
      block.append(this.#preview);
    }

    #updateView() {
      if (!this.#preview) return;
      const available = Boolean(this.#result.svg);
      const code = !available || this.#sourceMode;
      const block = this.querySelector('.code-block');
      block.classList.toggle('md-mermaid-ready', available);
      this.#preview.hidden = code;
      block.querySelector('pre').hidden = !code;
      block.querySelector('.code-copy').hidden = !code;
      block.querySelector('.md-mermaid-expand').hidden = !available;
      const toggle = block.querySelector('.md-mermaid-switch');
      toggle.hidden = !available;
      toggle.title = t(code ? 'timeline.md.mermaid.showDiagram' : 'timeline.md.mermaid.code');
      toggle.querySelector('span').textContent = toggle.title;
      toggle.setAttribute('aria-label', toggle.title);
    }
  }

  customElements.define('md-mermaid', MarkdownMermaid);
  function refreshActiveDiagrams() {
    for (const node of document.querySelectorAll('md-mermaid')) node.refreshDiagram(true);
  }
  new MutationObserver(refreshActiveDiagrams).observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-theme'],
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refreshActiveDiagrams);
}
