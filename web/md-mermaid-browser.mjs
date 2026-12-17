import { el } from './dom.mjs';
import { startMermaidSandbox } from './md-mermaid-sandbox.mjs';
import { renderMermaidDiagram } from './md-mermaid.mjs';

// i18n-dynamic: timeline.md.mermaid.
const MESSAGE = 'pleiad-md-mermaid';
const assetRoot = import.meta.url.includes('/generated/assets/') ? '../../' : './';
const libraryUrl = new URL(`${assetRoot}vendor/mermaid/mermaid-12.4.0.min.js`, import.meta.url);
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

/** 原文を今の色の図にする（右パネルのファイルのページの頼み。ページの CSP では描けないため） */
export const renderMermaidSource = source => diagram(source, palette());

export function installMarkdownMermaid(t, mountMermaid) {
  if (!globalThis.customElements || customElements.get('md-mermaid')) return;
  class MarkdownMermaid extends HTMLElement {
    #request;
    #result;
    #view;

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
      this.#request = undefined;
      queueMicrotask(() => {
        if (this.isConnected) return;
        this.#view?.destroy();
        this.#view = undefined;
        this.#result = undefined;
      });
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
      if (!this.#view) {
        const block = this.querySelector('.code-block');
        this.#view = mountMermaid({
          host: this, block, actions: block.querySelector('.code-actions'),
          pre: code.parentElement, copy: block.querySelector('md-code-copy'),
        }, {
          diagram: t('timeline.md.mermaid.diagram'), code: t('timeline.md.mermaid.code'),
          showDiagram: t('timeline.md.mermaid.showDiagram'), expand: t('timeline.md.mermaid.expand'),
          close: t('timeline.md.mermaid.close'), comment: t('timeline.present.comment'),
        });
      }
      this.#view.update(result, result.reason ? t(`timeline.md.mermaid.${result.reason}`) : '');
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
