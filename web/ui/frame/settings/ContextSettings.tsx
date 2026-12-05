import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mountContextSettings } from '../../../context.mjs';
import { Button } from '../../components/Button';
import type { Translate } from '../types';

export type ContextSettingsOptions = Omit<Parameters<typeof mountContextSettings>[0], 'panel' | 'isActive'> & {
  subscribeBrands?: (listener: () => void) => () => void;
};
type Controller = ReturnType<typeof mountContextSettings>;
type CliSetup = { json?: string; claude?: string };
type CopyAction = 'json' | 'claudeCommand';
const recentScope = new WeakMap<ContextSettingsOptions, string | null>();
const LEGACY_PLY_NOTICE_KEY = 'pleiad-legacy-ply-notice-dismissed';

type LegacyPlyRef = { path: string; names: string[] };

function readLegacyNoticeDismissed(): boolean {
  try { return globalThis.localStorage?.getItem(LEGACY_PLY_NOTICE_KEY) === '1'; } catch { return false; }
}

function LegacyPlyNotice({ refs, t }: { refs: LegacyPlyRef[]; t: Translate }) {
  const [dismissed, setDismissed] = useState(readLegacyNoticeDismissed);
  if (!refs.length || dismissed) return null;
  const files = refs.map(r => r.path).slice(0, 5).join(', ') + (refs.length > 5 ? ` (+${refs.length - 5})` : '');
  const dismiss = () => {
    try { globalThis.localStorage?.setItem(LEGACY_PLY_NOTICE_KEY, '1'); } catch { /* Storage can be unavailable. */ }
    setDismissed(true);
  };
  return <div className="scx-notice" role="status">
    <p>{t('context.legacyPlyNotice.body', { count: refs.length, files })}</p>
    <div className="acts">
      <Button className="btn" onClick={dismiss}>{t('context.legacyPlyNotice.dismiss')}</Button>
    </div>
  </div>;
}

function ExternalCli({ request, t }: { request: ContextSettingsOptions['request']; t: Translate }) {
  const [setup, setSetup] = useState<CliSetup | null>(null);
  const [result, setResult] = useState<{ action: CopyAction; ok: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    let closed = false;
    request('invoke', { op: 'app.cliSetup', args: {} }).then((value: CliSetup) => { if (!closed) setSetup(value); }, () => {});
    return () => { closed = true; active.current = false; clearTimeout(timer.current); };
  }, [request]);
  if (!setup) return null;
  async function copy(action: CopyAction, text: string | undefined) {
    let ok = false;
    try {
      if (!text || !navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch { /* Use the same feedback as the desktop control. */ }
    if (!active.current) return;
    setResult({ action, ok });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setResult(null), 1800);
  }
  const copyLabel = (action: CopyAction, label: string) => result?.action === action
    ? result.ok ? t('settings.updates.copied') : t('settings.updates.copyFailed')
    : label;
  return <section className="cx-card" id="cliSetup" aria-labelledby="cliSetupTitle">
    <div className="cx-khead"><h4 id="cliSetupTitle">{t('settings.updates.mcpTitle')}</h4></div>
    <p className="cx-sub">{t('settings.updates.mcpMigration')}</p>
    <div className="acts">
      <Button className="btn btn-quiet" id="copyMcpJson" onClick={() => void copy('json', setup.json)}>{copyLabel('json', t('settings.updates.copyMcpJson'))}</Button>
      <Button className="btn btn-quiet" id="copyMcpClaude" onClick={() => void copy('claudeCommand', setup.claude)}>{copyLabel('claudeCommand', t('settings.updates.copyMcpClaude'))}</Button>
    </div>
  </section>;
}

export function ContextSettings({ options, place, t }: { options: ContextSettingsOptions; place?: string; t: Translate }) {
  const panel = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<Controller | null>(null);
  const [legacyPlyRefs, setLegacyPlyRefs] = useState<LegacyPlyRef[]>([]);
  useLayoutEffect(() => {
    if (!panel.current) return;
    const { subscribeBrands, ...controls } = options;
    const body = mountContextSettings({ ...controls, panel: panel.current, onLegacyPlyRefs: setLegacyPlyRefs, isActive: () => true });
    const stopBrands = subscribeBrands?.(body.refreshBrands);
    setController(body);
    return () => {
      recentScope.set(options, body.scope?.path ?? null);
      stopBrands?.();
      body.dispose();
    };
  }, [options]);
  useEffect(() => { void controller?.open({ place: place ?? recentScope.get(options) }); }, [controller, options, place]);
  return <>
    <LegacyPlyNotice refs={legacyPlyRefs} t={t} />
    <div ref={panel} style={{ display: 'contents' }} />
    {controller?.cliOutlet && createPortal(<ExternalCli request={options.request} t={t} />, controller.cliOutlet)}
  </>;
}
