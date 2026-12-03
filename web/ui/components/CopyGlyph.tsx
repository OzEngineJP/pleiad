export function CopyGlyph({ copied = false, className }: { copied?: boolean; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    {copied ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <>
      <rect x="8" y="8" width="12" height="12" rx="2.5" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>}
  </svg>;
}
