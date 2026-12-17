export function zoomableImage(target) {
  const zoom = target?.closest?.('.msg-att-zoom');
  return (zoom ? zoom.querySelector('img') : target?.closest?.('.present-body > img, .present-body > .present-media > img, .tc-preview > img, .md-img')) ?? null;
}

export function wireImageZoom(node, openImage) {
  node.addEventListener('click', (e) => {
    const img = zoomableImage(e.target);
    if (img) openImage?.(img.src, img.alt, img.dataset.filePath, img);
  });
}
