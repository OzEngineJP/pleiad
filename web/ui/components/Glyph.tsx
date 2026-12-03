export function Glyph({ markup, className }: { markup: string; className?: string }) {
  return <svg className={className ? `i ${className}` : 'i'} viewBox="0 0 24 24" aria-hidden="true">
    {Array.from(markup.matchAll(/<path d="([^"]+)"(?: stroke-width="([^"]+)")?|<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"(?: stroke-dasharray="([^"]+)")?/g),
      ([, path, width, cx, cy, radius, dash], index) => path
        ? <path key={index} d={path} strokeWidth={width} />
        : <circle key={index} cx={cx} cy={cy} r={radius} strokeDasharray={dash} />)}
  </svg>;
}
