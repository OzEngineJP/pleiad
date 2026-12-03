import { browserIconPaths } from '../../browser-icon-paths.mjs';

export function BrowserIcon({ name, className, closeTab }: { name: string; className?: string; closeTab?: boolean }) {
  const paths: Record<string, string> = browserIconPaths;
  const strokeWidth = closeTab ? 1.9 : name === 'dots' || name === 'more' ? 4 : name === 'panel' ? 1.6 : 1.7;
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.file} /></svg>;
}

export function TabCountOutline() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><rect x=".85" y=".85" width="18.3" height="18.3" rx="4" fill="none" stroke="currentColor" strokeWidth="1.7" /></svg>;
}
