// プレビューの窓の AI のブラウザー（会話の Chrome）のタブ（kind: 'chrome'）。docs/specs/desktop.md
// 映像・状態は主の画面が中継する（主の画面 → Electron main → この窓。web/chrome-window-relay.mjs）。
// 窓にはアドレス欄が無いので、右パネルと同じ見出し（URL と、AI が操作中 [引き継ぐ]／あなたが操作中 [AI に戻す] の札）をタブの中に出す。
// 映像の描き方・入力の渡し方は右パネルと同じ部品（web/screencast-frame.mjs）を使う。
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../i18n.mjs';
import { setShown } from '../../motion.mjs';
import { createFrameSink as frameSink, createScreencastInput as screencastInput } from '../../screencast-frame.mjs';
import { ensureBrowserControlStyles } from '../../chrome-control.mjs';
import { ARC_PATH } from '../../run-arc-path.mjs';
import { browserIconPaths } from '../../browser-icon-paths.mjs';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { BrowserControlBadge } from '../side-tools/BrowserControlBadge';
import { PhoneInputSheet, type PhoneInputSheetProps } from '../side-tools/PhoneInputSheet';

export type ChromeMessage = { type: string; [key: string]: any };
export type ChromeMenuItem = { sep?: boolean; label?: string; hint?: string; disabled?: boolean; onClick?: () => void };
export type ChromeTabProps = {
  tab: { id: string; url: string; title?: string; sessionId?: string | null; target?: string | null };
  active: boolean;
  /** 窓 → 主の画面への頼み（reqId があれば主の画面が type: 'reply' で返す） */
  post: (message: { tabId: string; method: string; args?: Record<string, unknown>; reqId?: string }) => void;
  /** このタブ宛ての知らせを受ける。外す関数を返す */
  subscribe: (listener: (message: ChromeMessage) => void) => () => void;
  /** 見出しの URL・題が替わった（タブの題を替える） */
  onInfo: (info: { url: string; title: string }) => void;
  showMenu: (x: number, y: number, items: ChromeMenuItem[], title?: string) => void;
};

type Reply = { ok: boolean; blocked?: boolean; result?: unknown; error?: string; code?: string | null };
type Control = { viewOnly: boolean; badge: { visible: boolean; mode: string; name?: string }; url: string; title: string; suspended: boolean };

// web/screencast-frame.mjs は JS の既定値から型が決まるので、ここで使う形を書く
type FrameSink = { push(message: ChromeMessage): void; reset(): void; readonly frame: unknown };
type ScreencastInput = { receive(message: unknown): void; refresh(): void; destroy(): void };
const createFrameSink = frameSink as unknown as (options: { img: HTMLImageElement; onAck: (seq: number) => void; onMark: (seq: number) => void }) => FrameSink;
const createScreencastInput = screencastInput as unknown as (options: {
  surface: HTMLElement; img: HTMLImageElement; getFrame: () => unknown; phone: boolean; viewOnly: () => boolean; onBlocked: () => void;
  showMenu: (x: number, y: number, items: ChromeMenuItem[], title?: string) => void; openLink: (url: string) => Promise<unknown>;
  mountSheet: (container: HTMLElement, props: PhoneInputSheetProps) => { update(props: PhoneInputSheetProps): void; dispose(): void };
  send: (value: unknown) => Promise<unknown>; onError: (error: unknown) => void;
}) => ScreencastInput;

const REPLY_TIMEOUT_MS = 15000;
const RESIZE_SETTLE_MS = 350;
const NUDGE_MS = 1200;

// 窓のタブの start が断られた理由。右パネルと同じ文言（web/locales/*/ui.json の browser.chromeWindow.reasons.*）
function startFailureText(reply: Reply): string {
  switch (reply.code) {
    case 'no-window': return t('browser.chromeWindow.reasons.no-window');
    case 'no-tab': return t('browser.chromeWindow.reasons.no-tab');
    case 'not-watching': return t('browser.chromeWindow.reasons.not-watching');
    case 'operating': return t('browser.chromeWindow.reasons.operating');
    default: return t('browser.chromeWindow.failed');
  }
}

export function ChromeTab({ tab, active, post, subscribe, onInfo, showMenu }: ChromeTabProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const badgeRef = useRef<HTMLDivElement>(null);
  const [control, setControl] = useState<Control>({ viewOnly: false, badge: { visible: false, mode: 'human' }, url: tab.url, title: tab.title ?? '', suspended: false });
  const [ended, setEnded] = useState(false);
  // 映し始めを断られた理由（no-window・not-held・時間切れなど）。黒い画面のままにせず、右パネルと同じ理由を出す
  const [failed, setFailed] = useState<string | null>(null);
  const [video, setVideo] = useState({ lag: false, stale: false });
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nudged, setNudged] = useState(false);
  const [sheet, setSheet] = useState<{ container: HTMLElement; props: PhoneInputSheetProps } | null>(null);
  const live = useRef({ control, nudged, post, onInfo, showMenu, active });
  live.current = { control, nudged, post, onInfo, showMenu, active };
  const visibility = useRef<(() => void) | null>(null);
  const pending = useRef(new Map<string, (reply: Reply) => void>());
  const inputRef = useRef<ReturnType<typeof createScreencastInput> | null>(null);

  function request(method: string, args: Record<string, unknown> = {}): Promise<Reply> {
    const reqId = crypto.randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => { pending.current.delete(reqId); resolve({ ok: false, error: 'timeout' }); }, REPLY_TIMEOUT_MS);
      pending.current.set(reqId, reply => { clearTimeout(timer); resolve(reply); });
      live.current.post({ tabId: tab.id, method, args, reqId });
    });
  }
  const tell = (method: string, args: Record<string, unknown>) => live.current.post({ tabId: tab.id, method, args });
  function nudge() {
    const shown = live.current.control;
    if (!shown.viewOnly || !shown.badge.visible || live.current.nudged) return;
    setNudged(true);
    setTimeout(() => setNudged(false), NUDGE_MS);
  }
  const navigate = (url: string) => request('navigate', { url }).then(reply => { if (reply.blocked) nudge(); });
  // 戻る・再読み込み: 右パネルと同じく、引き継ぐ前の AI のタブには送らず [引き継ぐ] を促す（web/browser-unify.mjs）
  const travel = (action: 'back' | 'reload') => {
    if (live.current.control.viewOnly) { nudge(); return; }
    void request('navigate', { action }).then(reply => { if (reply.blocked) nudge(); });
  };

  // ---- 映像と入力（右パネルと同じ部品）。窓のタブの間ずっと 1 つ ----
  useEffect(() => {
    ensureBrowserControlStyles();
    const screen = screenRef.current!, img = imgRef.current!;
    const sink = createFrameSink({ img, onAck: seq => tell('ack', { seq }), onMark: seq => tell('ack', { seq, mark: true }) });
    const input = createScreencastInput({ surface: screen, img, getFrame: () => sink.frame, phone: false,
      viewOnly: () => live.current.control.viewOnly, onBlocked: nudge,
      showMenu: (x: number, y: number, items: ChromeMenuItem[], title?: string) => live.current.showMenu(x, y, items, title),
      openLink: (url: string) => navigate(url),
      mountSheet: (container: HTMLElement, props: PhoneInputSheetProps) => {
        setSheet({ container, props });
        return { update: (next: PhoneInputSheetProps) => setSheet({ container, props: next }), dispose: () => setSheet(current => current?.container === container ? null : current) };
      },
      send: async (value: unknown) => {
        const reply = await request('input', { input: value });
        if (reply.blocked) { nudge(); return null; }
        if (!reply.ok) throw new Error(t('browser.chromeWindow.inputFailed'));
        return reply.result ?? null;
      },
      onError: () => {} });
    inputRef.current = input;

    // 窓やタブを隠したら、最後の絵を残して配信だけ止める。
    let lastSize = '', timer: ReturnType<typeof setTimeout> | undefined, alive = true, startSeq = 0;
    const start = (force = false) => {
      if (!live.current.active || document.hidden) {
        if (lastSize || force) tell('stop', {});
        lastSize = '';
        ++startSeq;
        return;
      }
      const box = screen.getBoundingClientRect();
      const pane = rootRef.current?.parentElement?.getBoundingClientRect();
      const width = Math.round(box.width || pane?.width || 0), height = Math.round(box.height || (pane ? pane.height - 40 : 0));
      if (width < 40 || height < 40) return;
      const key = `${width}x${height}`;
      if (!force && key === lastSize) return;
      lastSize = key;
      const seq = ++startSeq;
      void request('start', { width, height, scale: devicePixelRatio || 1, ...(tab.target ? { target: tab.target } : {}) }).then(reply => {
        if (!alive || seq !== startSeq) return;
        setFailed(reply.ok ? null : startFailureText(reply));
      });
    };
    const observer = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => start(), RESIZE_SETTLE_MS); });
    observer.observe(screen);
    const off = subscribe(message => {
      switch (message.type) {
        case 'reply': { const done = pending.current.get(message.reqId); if (done) { pending.current.delete(message.reqId); done(message as unknown as Reply); } break; }
        case 'frame': if (typeof message.data === 'string') { sink.push(message); setEnded(false); setFailed(null); } break;
        case 'mark': sink.push(message); break;
        case 'video': setVideo({ lag: message.lag === true, stale: message.stale === true }); break;
        case 'ended': setEnded(true); setFailed(null); break;
        case 'interaction': if (message.interaction) input.receive(message.interaction); break;
        case 'control': {
          const next: Control = { viewOnly: message.viewOnly === true, badge: message.badge ?? { visible: false, mode: 'human' }, url: String(message.url ?? ''), title: String(message.title ?? ''), suspended: message.suspended === true };
          setControl(next);
          if (next.url) live.current.onInfo({ url: next.url, title: next.title });
          break;
        }
        case 'restart': sink.reset(); setEnded(false); setFailed(null); start(true); break;
      }
    });
    const changed = () => start();
    visibility.current = changed;
    document.addEventListener('visibilitychange', changed);
    start(true);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      visibility.current = null;
      alive = false; off(); observer.disconnect(); clearTimeout(timer);
      input.destroy(); inputRef.current = null; sink.reset();
      for (const done of pending.current.values()) done({ ok: false, error: 'closed' });
      pending.current.clear();
    };
  }, []);

  useLayoutEffect(() => {
    if (rootRef.current) setShown(rootRef.current, active, { kind: 'fast' });
    visibility.current?.();
  }, [active]);
  useLayoutEffect(() => { if (badgeRef.current) setShown(badgeRef.current, control.badge.visible, { kind: 'fast' }); }, [control.badge.visible]);

  async function press() {
    if (busy) return;
    const ai = control.badge.mode === 'ai';
    setBusy(true);
    try {
      await request(ai ? 'takeOver' : 'resume');
      if (ai) { inputRef.current?.refresh(); screenRef.current?.focus({ preventScroll: true }); }
    } finally { setBusy(false); }
  }
  function onAddressKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur(); return; }
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    const url = (draft ?? '').trim();
    setDraft(null);
    event.currentTarget.blur();
    if (url && url !== control.url) void navigate(url);
  }

  const ai = control.badge.mode === 'ai';
  return <div className="pw-chrome" ref={rootRef} hidden data-tab={tab.id}>
    <header className="pw-chrome-head">
      <div className="pw-chrome-nav">
        {(['back', 'reload'] as const).map(action => <Button key={action} className="pw-btn" title={t(`tabs:address.${action}`)} aria-label={t(`tabs:address.${action}`)}
          onClick={() => travel(action)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={browserIconPaths[action]} /></svg></Button>)}
      </div>
      <Input className="pw-chrome-address" aria-label={t('tabs:address.windowAddress')} spellCheck={false}
        value={draft ?? control.url} onFocus={event => { setDraft(control.url); event.currentTarget.select(); }}
        onBlur={() => setDraft(null)} onChange={event => setDraft(event.currentTarget.value)} onKeyDown={onAddressKey} />
      <div className="b2-control" ref={badgeRef} role="status" data-mode={ai ? 'ai' : 'human'} hidden>
        <BrowserControlBadge ai={ai} busy={busy} nudged={nudged} runPath={ARC_PATH} onPress={() => void press()}
          label={ai ? t('browser.entryState.working', { name: control.badge.name || t('browser.agentFallback') }) : t('control:humanOperating')}
          action={ai ? t('control:takeOver') : t('tabs:display.resume')} />
      </div>
    </header>
    {/* class は固定（入力の部品が b2-input-surface を足す。描き直しで消さない） */}
    <div className="pw-chrome-screen" data-ended={ended ? '' : undefined} ref={screenRef} role="img" aria-label={t('browser.chromeWindow.screenUnified')}>
      <img className="pw-chrome-frame" ref={imgRef} alt="" draggable={false} />
      {control.suspended && !ended && <div className="pw-chrome-veil"><span>{t('browser.chromeWindow.suspended')}</span></div>}
      {video.lag && !ended && <div className="pw-chrome-lag">{t('browser.video.lag')}</div>}
      {video.stale && !ended && <div className="pw-chrome-veil stale"><span>{t('browser.video.stale')}</span></div>}
      {failed && !ended && <div className="pw-chrome-veil" data-failed=""><span>{failed}</span></div>}
      {ended && <div className="pw-chrome-veil"><span>{t('browser.chromeWindow.none')}</span></div>}
    </div>
    {sheet && createPortal(<PhoneInputSheet {...sheet.props} />, sheet.container)}
  </div>;
}
