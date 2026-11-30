export function Glyph({ markup, className }: { markup: string; className?: string }) {
  // Shared fixed icons contain only paths.
  return <svg className={`i ${className ?? ''}`} viewBox="0 0 24 24" aria-hidden="true">
    {Array.from(markup.matchAll(/<path d="([^"]+)"(?: stroke-width="([^"]+)")?/g), ([, path, width]) =>
      <path key={path} d={path} strokeWidth={width} />)}
  </svg>;
}
