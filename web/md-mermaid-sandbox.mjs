// Serialized into the sandbox document. Mermaid itself runs only in this frame.
export function startMermaidSandbox(messageType, nonce, renderMermaidDiagram) {
  let runtime;
  let queue = Promise.resolve();

  async function draw(source, config) {
    runtime.initialize(config);
    const { svg } = await runtime.render('md-mermaid-diagram', source);
    return svg;
  }

  // Only the parent can provide the bundled library. The diagram source is always parser input.
  let initialized = false;
  window.addEventListener('message', ({ source: sender, origin, data }) => {
    if (sender !== parent || data?.type !== messageType) return;
    if (!initialized && typeof data.library === 'string') {
      initialized = true;
      const script = document.createElement('script');
      script.nonce = nonce;
      script.textContent = data.library;
      document.head.append(script);
      runtime = globalThis.mermaid;
      return;
    }
    if (typeof data.source !== 'string') return;
    const { id, source, theme } = data;
    queue = queue.then(async () => {
      const reply = await renderMermaidDiagram(source, theme, runtime ? draw : undefined, document,
        node => new XMLSerializer().serializeToString(node)).catch(() => ({ reason: 'unavailable' }));
      sender.postMessage({ type: messageType, id, ...reply }, origin);
    });
  });
}
