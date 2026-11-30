import { esc } from './md-render.mjs';
import { closeIcon, expandIcon } from './icons.mjs';

// Serialized into the sandbox. Keep the drawing dependencies in the arguments.
export async function renderMermaidDiagram(source, palette, draw, doc, serialize) {
  // Diagram-supplied configuration could change the app's labels, styling and limits.
  if (/^\s*---[ \t]*(?:\r?\n|$)|%%\{/.test(source)) return { reason: 'config' };
  if (!draw) return { reason: 'unavailable' };
  const { darkMode, paper, ink, line, muted, fontFamily } = palette;
  const config = {
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    suppressErrorRendering: true,
    logLevel: 'fatal',
    theme: 'base',
    look: 'classic',
    flowchart: { padding: 10, rankSpacing: 24 },
    themeCSS: '* { filter: none !important; }',
    themeVariables: {
      darkMode, background: paper, primaryColor: paper, primaryTextColor: ink,
      primaryBorderColor: line, lineColor: muted, textColor: ink, secondaryTextColor: muted,
      fontFamily, fontSize: '15px',
    },
  };
  try {
    const svg = await draw(source, config);
    // Mermaid may emit HTML entities in labels. Parse in an inert template before serializing as SVG.
    const markup = doc.createElement('template');
    markup.innerHTML = svg;
    const root = markup.content.firstElementChild;
    if (root?.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg') return { reason: 'invalid' };
    const [, , width, height] = (root.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number);
    if (![width, height].every(n => Number.isFinite(n) && n > 0)) return { reason: 'invalid' };
    for (const node of root.querySelectorAll('foreignObject, script')) node.remove();
    for (const link of root.querySelectorAll('a')) link.replaceWith(...link.childNodes);
    return { width: Math.ceil(width), height: Math.ceil(height), svg: serialize(root) };
  } catch {
    return { reason: 'invalid' };
  }
}

export function mermaidImageHtml({ svg, width, height }, alt, scale = 1) {
  const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  return `<img class="md-mermaid-image" alt="${esc(alt)}" width="${Math.ceil(width * scale)}" height="${Math.ceil(height * scale)}" src="${esc(src)}">`;
}

export function mermaidErrorHtml(reason) {
  return `<div class="md-mermaid-error" role="status">${esc(reason)}</div>`;
}

export function mermaidControlsHtml({ code, expand }) {
  return `<button type="button" class="btn md-mermaid-switch" title="${esc(code)}" aria-label="${esc(code)}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16"/></svg><span>${esc(code)}</span></button>` +
    `<button type="button" class="btn btn-icon md-mermaid-expand" title="${esc(expand)}" aria-label="${esc(expand)}">${expandIcon}</button>`;
}

export function mermaidDialogHtml(result, { label, close }) {
  return `<dialog class="md-mermaid-dialog" aria-label="${esc(label)}">` +
    `<div class="md-mermaid-dialog-bar"><button type="button" class="btn btn-icon" autofocus title="${esc(close)}" aria-label="${esc(close)}">${closeIcon}</button></div>` +
    `<div class="md-mermaid-dialog-scroll" tabindex="0">${mermaidImageHtml(result, label, 1.5)}</div></dialog>`;
}
