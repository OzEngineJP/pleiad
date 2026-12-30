import { storedDefinition } from '../../items/screen.mjs';
import { channelLookup } from '../../channels/channel-lookup.mjs';
import { desktopBridge } from '../../shell-bridge.mjs';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { contentsHost } from './ChannelComposer';
import { t } from '../../i18n.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import { applyPatch } from '../../routing-patch.mjs';
import { folderBrowser, isDanger, resolvedModel } from '../../composer-controls.mjs';
import { defaultModeOf } from '../../mode-defaults.mjs';
import { compatModelLabel } from '../../compat-models.mjs';
import { channelHosts } from '../../workspace-hosts.mjs';
import { noticeOf } from '../../plus-host-link.mjs';
import { requestBotAccess } from '../../bot-enablement.mjs';
import { currentWorkspaceId } from '../../current-workspace.mjs';
import { createMemoryList } from '../../channels/memory-list.mjs';
import { botIcon as botIconNode } from '../../channels/bot-icon.mjs';
import * as M from '../../channels/bot-model.mjs';
import { creationDefaults } from '../../new-item-defaults.mjs';
import { Button } from '../components/Button';
import { Input, Select, Textarea } from '../components/Input';
import { Switch } from '../components/Switch';
import { Popover, type OverlayAnchor } from '../components/Popover';
import { RunningMark } from '../components/RunningMark';
import { BackendMark } from '../composer/AgentCard';
import { BotFolders, FolderPicker } from './BotFolders';
import { BotColorPicker, BotOnboarding } from './BotOnboarding';
import { BotHostFollow, BotHostTabs } from './BotHosts';
import { RoutingLevels } from './RoutingLevels';
import { MemoryOrganizer, useBotsEnabled } from './MemoryOrganizer';
import { MORE_PATH, trashIcon } from '../../icons.mjs';
import { routineHostUnavailable } from '../../channels/routine-store.mjs';
import { hostOrOwnOrNull, isHostId, isOwnHost, ownHostIdOrNull } from '../../host-ref.mjs';

type Loose = Record<string, any>;
type BotDraft = { step: number; name: string; color: number; persona: string; hostId: string; folders: { path: string; access: string }[]; backend?: string };
const botIcon = botIconNode as (bot: unknown, className: string, variant?: number | null) => Node;

const SHIELD = ['M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z'];
const WARN = ['M12 3.5l9.5 16.5h-19z', 'M12 10v4.5M12 17.2v.3'];
const CARET = ['M7 10l5 5 5-5'];
const FOLDER_ADD = ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M12 11v5M9.5 13.5h5'];
const REPLY = ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 6 6v3'];
const PENCIL = ['m15 4 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14z'];
const DEFAULT_TAG = () => t('chat.model.default');
const REFETCH_MS = 200;

// i18n-dynamic: channels:bot.color.
// i18n-dynamic: app.hostNotice.
const COLOR_KEYS = ['blue', 'orange', 'green', 'pink', 'purple', 'yellow', 'teal', 'red'].map(k => `channels:bot.color.${k}`);
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

const messageOf = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e));

function Glyph({ paths, className = 'i' }: { paths: string[]; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{paths.map((d, i) => <path key={i} d={d} />)}</svg>;
}

function MoreGlyph() {
  // 「…」は縦の 3 点（web/icons.mjs の moreIcon と同じ形）
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={MORE_PATH} strokeWidth="2.6" /></svg>;
}

function BotAvatarFace({ bot, className }: { bot: Loose | null; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current;
    if (!slot || !bot) return;
    const node = botIcon(bot, className);
    slot.append(node);
    return () => (node as unknown as Element).remove();
  }, [bot?.color, bot?.icon, bot?.iconImage, bot?.id, className]);
  return <span ref={ref} className="bp-av-icon" />;
}

export type BotPageMountPoints = {
  body: HTMLElement | null;
  getTop: () => HTMLElement | null;
  getChannelsView: () => HTMLElement | null;
};

export type BotPageHandle = {
  show: (view: Loose) => void;
  hide: () => void;
  onEvent: (ev: Loose) => void;
  hostsChanged?: () => void;
  hostAgentsChanged?: () => void;
  connChanged: () => void;
  dispose: () => void;
};

type InternalBridge = {
  show: (view: Loose) => void;
  hide: () => void;
  onEvent: (ev: Loose) => void;
  hostsChanged?: () => void;
  hostAgentsChanged?: () => void;
  connChanged: () => void;
};

function ModePopover({ opener, mode, modes, onPick, onClose, container, also }: {
  opener: HTMLButtonElement; mode: string; modes: Loose; onPick: (id: string) => void; onClose: () => void; container: HTMLElement | null;
  /** 範囲を限れないモードを選ぶと、ほかのどのホストにも効くか（メインのホストの並びを変える時だけ） */
  also?: string;
}) {
  const rect = opener.getBoundingClientRect();
  const anchor: OverlayAnchor = { x: rect.left, y: rect.bottom + 6 };
  const def = defaultModeOf(modes);
  return <Popover id="botModePop" className="pop cpop" role="dialog" label={t('chat.composer.mode')}
    opener={opener} anchor={anchor} container={container} onClose={onClose}>
    <div className="chead">{t('chat.composer.mode')}</div>
    <div className="clistbox" role="listbox" aria-label={t('chat.composer.mode')}>
      {Object.entries(modes ?? {}).map(([id, m]: [string, Loose]) => {
        const danger = isDanger(m);
        const sel = id === mode;
        return <Button key={id} type="button" className={danger ? 'copt danger' : 'copt'} role="option"
          data-key={`mode:${id}`} aria-selected={sel ? 'true' : 'false'}
          onClick={() => { onClose(); if (id !== mode) onPick(id); }}>
          <span className="tick" aria-hidden="true">{sel ? '✓' : ''}</span>
          <span className="cbody">
            <span className="main">{(danger ? '⚠ ' : '') + (m.label ?? id)}</span>
            {m.note && <span className="sub">{m.note}</span>}
            {also && M.foldersUnlimited(m) && <span className="sub bp-also">{also}</span>}
          </span>
          {id === def && <span className="tag">{DEFAULT_TAG()}</span>}
        </Button>;
      })}
    </div>
  </Popover>;
}

function BotPageInner({ host, mountPoints, bind }: {
  host: Loose;
  mountPoints: BotPageMountPoints;
  bind: (bridge: InternalBridge) => void;
}) {
  const [visible, setVisible] = useState(false);
  const [botId, setBotId] = useState<string | null>(null);
  const [bot, setBot] = useState<Loose | null>(null);
  const [draft, setDraft] = useState<BotDraft | null>(null);
  const [obFocus, setObFocus] = useState(false);
  const [obRevision, setObRevision] = useState(0);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const [gone, setGone] = useState(false);
  const [noticeText, setNoticeText] = useState('');
  const [errorText, setErrorText] = useState('');
  const [vocab, setVocab] = useState<{ modes: Loose; models: Loose; efforts: Loose } | null>(null);
  const [routingData, setRoutingData] = useState<Loose | null>(null);
  const [routingStatus, setRoutingStatus] = useState('');
  const [routingError, setRoutingError] = useState('');
  const [paused, setPaused] = useState<boolean | null>(null);
  const [activityBusy, setActivityBusy] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [personaDraft, setPersonaDraft] = useState('');
  const [modeOpen, setModeOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [draftFolderOpen, setDraftFolderOpen] = useState(false);
  const [connTick, setConnTick] = useState(0);
  const [, setAgentsTick] = useState(0);
  const [modelsRevision, setModelsRevision] = useState(0);
  // ホストごとの動かし方。hostInfo はホストごとの答え（M.botHostTabs の info に bot と routing を足した物）、tabHost は人が選んだタブ
  const [hostInfo, setHostInfo] = useState<Record<string, Loose>>({});
  const [tabHost, setTabHost] = useState<string | null>(null);
  // 止まったクラウドを人が起こしている間と、起こせなかった後
  const [wakes, setWakes] = useState<Record<string, { starting: boolean; reason?: string | null }>>({});
  const [runVocab, setRunVocab] = useState<{ modes: Loose; models: Loose; efforts: Loose } | null>(null);

  const rootRef = useRef<HTMLElement>(null);
  const avRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const personaRef = useRef<HTMLTextAreaElement>(null);
  const runHeadRef = useRef<HTMLHeadingElement>(null);
  const memHeadRef = useRef<HTMLHeadingElement>(null);
  const modeChipRef = useRef<HTMLButtonElement>(null);
  const addFolderRef = useRef<HTMLButtonElement>(null);
  const addCandidateRef = useRef<HTMLButtonElement>(null);
  const draftAddFolderRef = useRef<HTMLButtonElement>(null);
  const memorySlotRef = useRef<HTMLDivElement>(null);
  const openTodoRef = useRef<HTMLButtonElement>(null);
  const todoEntryRef = useRef<HTMLButtonElement>(null);

  const stateRef = useRef({
    id: null as string | null,
    hostId: null as string | null,
    visible: false,
    bot: null as Loose | null,
    draft: null as BotDraft | null,
    gone: false,
    bots: new Map<string, Loose>(),
    /** 起こしている途中のホスト。値は、その起こし方の返事を今の画面に当ててよいかの目印 */
    waking: new Map<string, object>(),
    channels: new Map<string, Loose>() as Pick<Map<string, Loose>, "get">,
    vocabCache: new Map<string, { modes: Loose; models: Loose; efforts: Map<string, Loose> }>(),
    connAsked: new Set<string>(),
    connDone: new Set<string>(),
    seq: 0,
    routingSerial: 0,
    routingBase: { version: '', settings: null as Loose | null },
    activitySeq: 0,
    chain: Promise.resolve(),
    refetchTimer: null as ReturnType<typeof setTimeout> | null,
    directTodo: null as Loose | null,
    directTodoBot: null as Loose | null,
    memory: null as Loose | null,
    routingData: null as Loose | null,
    topEl: null as HTMLElement | null,
    /** 「動かし方」が向いているホスト。見ているホストなら null */
    runHost: null as string | null,
    runOff: false,
    /** 人がホストのタブを押して、次の読み直しがその操作のもの */
    picked: false,
    runBot: null as Loose | null,
    hostSerial: 0,
    hostSignature: '',
    /** 「このホスト専用で選ぶ」のあと、候補が選べるようになったら追加の面を開く */
    openAdd: false,
  });

  stateRef.current.routingData = routingData;

  const backends = () => (host.state?.backends ?? []) as Loose[];
  const ownView = (hostId: string | null) => !hostId || isOwnHost(hostId);
  /** そのホストのエージェント。ほかのホストの分がまだ読めていなければ空（手元の一覧で代わりにしない） */
  const agentsOn = (hostId: string | null): Loose[] => (ownView(hostId) ? backends() : host.hostAgents?.listOn(hostId) ?? []);
  const agentLabel = (hostId: string | null, id: string) => agentsOn(hostId).find(b => b.id === id)?.label ?? id;
  const caps = (backend: string) => backends().find(b => b.id === backend)?.capabilities ?? {};
  const takesConn = (backend: string) => Boolean(caps(backend).accounts || caps(backend).compatEndpoints);
  const botCwd = (b: Loose | null) => b?.folders?.[0]?.path ?? '';
  const sessionsMap = () => new Map((host.state?.sessions ?? []).map((s: Loose) => [s.id, s]));

  // Memory list mount once
  useEffect(() => {
    const memory = createMemoryList(host, {
      lookup: () => ({ channels: stateRef.current.channels, bots: stateRef.current.bots, sessions: sessionsMap() }),
      openSource: (target: Loose) => {
        if (target.sessionId) host.openSession?.(target.sessionId);
        else (host.navigateHere ?? host.navigate)({   // ほかのホストの bot の記憶なら、そのホストのチャンネルへ
          kind: 'channel', id: target.channelId,
          ...(target.threadId ? { threadId: target.threadId } : {}),
          ...(target.postId ? { postId: target.postId } : {}),
        });
      },
    });
    stateRef.current.memory = memory;
    const slot = memorySlotRef.current;
    if (slot) slot.append(memory.el);
    return () => {
      memory.setBot(null);
      memory.el.remove();
      stateRef.current.memory = null;
    };
  }, [host]);

  const growPersona = useCallback(() => {
    const el = personaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 480)}px`;
  }, []);

  useLayoutEffect(() => { growPersona(); }, [personaDraft, visible, botId, growPersona]);

  const queue = useCallback((task: () => Promise<void>) => {
    const run = stateRef.current.chain.catch(() => {}).then(task);
    stateRef.current.chain = run;
    return run;
  }, []);

  const connLoad = useCallback((backend: string | undefined) => {
    const S = stateRef.current;
    // 接続先の控え（host.conn）は手元のホストの物。ほかのホストの bot には使わない
    if (!host.conn || !ownView(S.hostId) || !backend || !takesConn(backend) || S.connAsked.has(backend)) return;
    S.connAsked.add(backend);
    Promise.resolve(host.conn.load(backend)).catch(() => {}).finally(() => {
      S.connDone.add(backend);
      setConnTick(v => v + 1);
    });
  }, [host]);

  // at は、見ているホストと違うホストの語彙を読む時だけ
  const vocabKey = (backend: string, account: string, cwd: string, endpoint: string, at: string | null) =>
    JSON.stringify([backend, account, cwd, endpoint, ...(at ? [at] : [])]);

  const vocabOf = useCallback(async (backend: string, model = '', cwd = '', account = '', endpoint = '', { refresh = false, at = null as string | null } = {}) => {
    const S = stateRef.current;
    const io = at ? host.forHost(() => at) : host;
    // 互換の接続先で動く bot はアカウントを使わない（サーバーは接続先を先に見る）。モデルの一覧は接続先の行が持つので取らない
    const acct = endpoint ? '' : account;
    const key = vocabKey(backend, acct, cwd, endpoint, at);
    const cached = S.vocabCache.get(key);
    let v = refresh ? null : cached;
    if (!v) {
      const [modes, models] = await Promise.all([
        cached?.modes ? Promise.resolve(cached.modes) : io.loadModes(backend).catch(() => ({})),
        endpoint ? {} : io.loadModels({ backend, ...(acct ? { account: acct } : {}), ...(cwd ? { cwd } : {}) }).catch(() => null),
      ]);
      // 開き直しの読み直し（refresh）が失敗したときは、取れていた一覧を残す。空の一覧も前の一覧を消さない
      const keep = cached?.models && (models == null || !Object.keys(models).length);
      v = { modes: modes ?? cached?.modes ?? {}, models: keep ? cached.models : models ?? {}, efforts: cached?.efforts ?? new Map() };
      if (Object.keys(v.modes).length && (endpoint || Object.keys(v.models).length)) S.vocabCache.set(key, v);
    }
    if (!v.efforts.has(model)) {
      const efforts = await io.routing.loadEfforts({
        backend, model, cwd: cwd || undefined, ...(endpoint ? { endpoint } : acct ? { account: acct } : {}),
      }).catch(() => ({ '': { label: t('chat.next.useDefault') } }));
      v.efforts.set(model, efforts ?? {});
    }
    return { modes: v.modes, models: v.models, efforts: v.efforts.get(model)! };
  }, [host]);

  const loadVocab = useCallback(async (cur: Loose | null) => {
    if (!cur?.backend) return;
    const S = stateRef.current;
    const seq = ++S.seq;
    connLoad(cur.backend);
    const v = await vocabOf(cur.backend, cur.model ?? '', botCwd(cur), cur.account ?? '', cur.endpoint ?? '');
    if (seq !== S.seq) return;
    setVocab(v);
    setModelsRevision(n => n + 1);
  }, [connLoad, vocabOf]);

  const loadActivity = useCallback(async (cur: Loose | null) => {
    const S = stateRef.current;
    if (!cur || cur.plain) return;
    const id = cur.id;
    const seq = ++S.activitySeq;
    try {
      const value = await host.invoke('brain.view', { botId: id, limit: 1 });
      if (seq === S.activitySeq && S.bot?.id === id) setPaused(Boolean(value.status?.paused));
    } catch { /* keep disabled */ }
  }, [host]);

  const routingModels = useCallback(async (backend: string, account = '', { refresh = false } = {}) => {
    const S = stateRef.current;
    return (await vocabOf(backend, '', botCwd(S.runHost ? S.runBot : S.bot), account, '', { refresh, at: S.runHost })).models;
  }, [vocabOf]);

  /** 「動かし方」の操作は、選んでいるタブのホストへ */
  const invokeAt = useCallback((at: string | null, op: string, args: Loose, options?: Loose) => {
    const rest = options ? [undefined, options] : [];
    return at ? host.invokeOn(at, op, args, ...rest) : host.invoke(op, args, ...rest);
  }, [host]);

  // human: 人の操作の読み取り。画面が自分で読み直すときは background で送り、止まったクラウドを起こさない
  const refreshRouting = useCallback(async (afterUpdate = false, { human = false } = {}) => {
    const S = stateRef.current;
    const id = S.id;
    const base = S.routingBase;
    const at = S.runHost;
    if (S.runOff) return;
    const editing = afterUpdate && S.routingData && S.routingData.settings !== base.settings;
    const serial = editing ? S.routingSerial : ++S.routingSerial;
    if (!id || S.draft || S.gone || S.bot?.plain) return;
    try {
      const latest = await invokeAt(at, 'bots.routing', { botId: id }, human ? undefined : { background: true });
      if (id !== S.id || base !== S.routingBase || at !== S.runHost) return;
      // 名前などの保存で版だけ進んだら、待っているモデル編集の内容を残して版を引き継ぐ。
      if (afterUpdate && JSON.stringify(base.settings) === JSON.stringify(latest.settings)) {
        base.version = latest.version;
        if (editing) return;
      }
      if (serial !== S.routingSerial) return;
      S.routingBase = { version: latest.version, settings: latest.settings };
      S.routingData = latest;
      setRoutingData(latest);
      setRoutingStatus('');
      await Promise.all((latest.candidates ?? []).filter((c: Loose) => c.backend && !c.endpoint)
        .map((c: Loose) => routingModels(c.backend, c.scoped ? c.account : '').catch(() => null)));
      if (serial === S.routingSerial && id === S.id) setModelsRevision(n => n + 1);
    } catch (e) {
      if ((e as Loose)?.code === 'stopped-unavailable') {
        // 今の中身を残す。先に飛んでいる読み取りの返事も捨てないように番号を戻す
        if (!editing && serial === S.routingSerial) S.routingSerial = serial - 1;
        return;
      }
      if (serial === S.routingSerial && id === S.id) setRoutingStatus(t('routing.settings.loadFailed', { error: messageOf(e) }));
    }
  }, [invokeAt, routingModels]);

  /** ほかのホストから見た、この bot。ホストが 1 つなら何も聞かない */
  const loadHosts = useCallback(async (cur: Loose | null, onlyChanged = false) => {
    const S = stateRef.current;
    const id = S.id;
    const viewHost = S.hostId;
    const rows = cur?.usualHostId && !cur.plain ? createHosts() : [];
    const signature = JSON.stringify(rows.map(row => [row.id, row.name, row.askable, row.state]));
    if (onlyChanged && S.hostSignature === signature) return;
    S.hostSignature = signature;
    const serial = ++S.hostSerial;
    if (rows.length < 2) { setHostInfo({}); return; }
    const entries: [string, Loose][] = await Promise.all(rows.map(async (row): Promise<[string, Loose]> => {
      const view = row.id === viewHost;
      // 接続を開いていないクラウドは、一覧が電源の切れた PC と同じ offline にする（開いた口の offline はつなぎ直し中）。まだ作っていないクラウド（cloud:）は起こせない
      const unopenedCloud = () => host.hostStateOf?.(row.id) === undefined && (host.remoteHosts?.()?.[row.id]?.cloud === true
        || Boolean(host.plusHosts?.()?.some((h: Loose) => h.id === row.id && h.kind === 'cloud')));
      if (!view && !row.id.startsWith('cloud:') && (row.state === 'cloud-stopped' || (row.state === 'offline' && unopenedCloud()))) {
        return [row.id, { state: 'off', stopped: true }];
      }
      if (!view && !row.askable) return [row.id, { state: 'off' }];
      const at = view ? null : row.id;
      try {
        const answered = view ? null : await invokeAt(at, 'bots.get', { botId: id });
        const routing = await Promise.resolve(invokeAt(at, 'bots.routing', { botId: id }, { background: true })).catch(() => null);
        return [row.id, { state: 'ok', bot: answered, routing }];
      } catch (e) {
        const code = (e as Loose)?.code;
        return [row.id, { state: code === 'BOT_NOT_FOUND' ? 'absent' : 'off', stopped: code === 'stopped-unavailable' }];
      }
    }));
    if (serial !== S.hostSerial || id !== S.id) return;
    const info: Record<string, Loose> = Object.fromEntries(entries);
    setHostInfo(info);
    // ほかの操作で起きたホストには、前の失敗を残さない
    setWakes(cur => Object.fromEntries(Object.entries(cur).filter(([at, wake]) => wake.starting || info[at]?.state !== 'ok')));
  }, [host, invokeAt]);

  const resetWakes = useCallback(() => {
    stateRef.current.waking.clear();
    setWakes({});
  }, []);

  /** 止まったクラウドを、人の操作で起こす。裏の印を付けない読み取り 1 回が、起こして起動の終わりまで待つ */
  const wakeHost = useCallback(async (at: string) => {
    const S = stateRef.current;
    const id = S.id;
    if (!id || S.waking.has(at)) return;
    const token = {};
    S.waking.set(at, token);
    setWakes(cur => ({ ...cur, [at]: { starting: true } }));
    let failed: { starting: boolean; reason: string | null } | null = null;
    try {
      await invokeAt(at, 'bots.routing', { botId: id });
    } catch {
      // 起きた後の失敗（bot が無いなど）は、読み直した中身が示す
      if (host.hostStateOf?.(at) !== 'ready') failed = { starting: false, reason: host.hostConnections?.hostConnection(at)?.wakeReason ?? null };
    }
    if (S.waking.get(at) !== token) return;
    if (!failed) await loadHosts(S.bot);
    if (S.waking.get(at) !== token) return;
    S.waking.delete(at);
    setWakes(cur => {
      const next = { ...cur };
      if (failed) next[at] = failed; else delete next[at];
      return next;
    });
  }, [host, invokeAt, loadHosts]);

  const applyBot = useCallback((next: Loose) => {
    const S = stateRef.current;
    S.bots.set(next.id, next);
    if (S.id !== next.id) return;
    const merged = { ...S.bot, ...next };
    S.bot = merged;
    setBot(merged);
    if (document.activeElement !== nameRef.current) setNameDraft(merged.name ?? '');
    if (document.activeElement !== personaRef.current) setPersonaDraft(merged.persona ?? '');
    S.memory?.setBot(merged);
    void loadVocab(merged);
    void loadActivity(merged);
  }, [loadActivity, loadVocab]);

  /** 操作の返り（そのホストから見た bot）を当てる。ほかのホストを変えた時は、そのタブの分だけ */
  const applyAt = useCallback((at: string | null, next: Loose) => {
    if (!at) { applyBot(next); return; }
    setHostInfo(cur => ({ ...cur, [at]: { ...cur[at], state: 'ok', bot: { ...cur[at]?.bot, ...next } } }));
  }, [applyBot]);

  const update = useCallback(async (patch: Loose) => {
    const S = stateRef.current;
    if (S.draft || !S.id) return;
    const id = S.id;
    // 触れてよいフォルダーはホストごと。ほかの欄は bot 全体の物なので、見ているホストへ
    const at = patch.folders ? S.runHost : null;
    setErrorText('');
    await queue(async () => {
      try {
        const updated = await invokeAt(at, 'bots.update', { botId: id, ...patch });
        if (S.id !== id) return;
        applyAt(at, updated);
        await refreshRouting(true, { human: true });
      } catch (e) {
        if (S.id === id) {
          setErrorText(t('channels:bot.saveFailed', { error: messageOf(e) }));
          if (S.bot) {
            setNameDraft(S.bot.name ?? '');
            setPersonaDraft(S.bot.persona ?? '');
            setBot({ ...S.bot });
          }
        }
      }
    });
  }, [applyAt, invokeAt, queue, refreshRouting]);

  const setMode = useCallback(async (mode: string) => {
    const S = stateRef.current;
    if (S.draft || !S.id) return;
    const id = S.id;
    const at = S.runHost;
    setErrorText('');
    await queue(async () => {
      try {
        const updated = await invokeAt(at, 'bots.setMode', { botId: id, mode });
        if (S.id !== id) return;
        applyAt(at, updated);
        // メインのホストの変更は、「同じ」のホストにも効く
        void loadHosts(S.bot);
      } catch (e) {
        if (S.id === id) setErrorText(t('channels:bot.saveFailed', { error: messageOf(e) }));
      }
    });
  }, [applyAt, invokeAt, loadHosts, queue]);

  /** このホストの動かし方の読み方を変える（専用にする・戻す・メインにする）。成功したら true */
  const setHostRun = useCallback(async (patch: { own: boolean } | { main: true }) => {
    const S = stateRef.current;
    if (S.draft || !S.id) return false;
    const id = S.id;
    const at = S.runHost;
    let done = false;
    setErrorText('');
    await queue(async () => {
      try {
        const updated = await invokeAt(at, 'bots.setHost', { botId: id, ...patch });
        if (S.id !== id) return;
        applyAt(at, updated);
        if ('main' in patch && at) applyBot(await host.invoke('bots.get', { botId: id }));
        done = true;
        S.routingData = null;
        setRoutingData(null);
        S.routingBase = { version: '', settings: null };
        await refreshRouting(false, { human: true });
        await loadHosts(S.bot);
      } catch (e) {
        if (S.id === id) setErrorText(t('channels:bot.saveFailed', { error: messageOf(e) }));
      }
    });
    return done;
  }, [applyAt, applyBot, host, invokeAt, loadHosts, queue, refreshRouting]);

  const saveRouting = useCallback((patch: Loose) => {
    const S = stateRef.current;
    const id = S.id;
    const at = S.runHost;
    const current = S.routingData;
    if (!id || !current) return;
    // 同じ取得結果に続けた編集だけ、直前の保存で進んだ版を使う。
    const base = S.routingBase;
    const next = applyPatch(current.settings, patch, current.defaults);
    const updatedData = { ...current, settings: next };
    S.routingData = updatedData;
    setRoutingData(updatedData);
    setRoutingError('');
    const serial = ++S.routingSerial;
    void queue(async () => {
      try {
        const { levels, tiers, efforts, contexts } = next;
        const { version } = base;
        const result = await invokeAt(at, 'bots.setRouting', { botId: id, settings: { levels, tiers, efforts, ...(contexts && Object.keys(contexts).length ? { contexts } : {}) }, ...(version ? { version } : {}) });
        const { routingVersion, ...updatedBot } = result;
        if (routingVersion) {
          base.version = routingVersion;
          base.settings = next;
        }
        if (S.id === id) { applyAt(at, updatedBot); void loadHosts(S.bot); }
      } catch (e) {
        if ((e as Loose)?.code === 'STALE_SETTINGS') {
          if (serial === S.routingSerial && S.id === id) await refreshRouting(false, { human: true });
          if (S.id === id) {
            if (host.notify) host.notify(messageOf(e));
            else setErrorText(messageOf(e));
          }
          return;
        }
        if (S.id === id) setRoutingError(t('channels:bot.saveFailed', { error: messageOf(e) }));
      }
      if (serial === S.routingSerial && S.id === id) await refreshRouting(false, { human: true });
    });
  }, [applyAt, host, invokeAt, loadHosts, queue, refreshRouting]);

  const loadChannels = useCallback(async () => {
    const repaint = () => stateRef.current.memory?.repaint();
    stateRef.current.channels = channelLookup((args: Loose) => host.invoke('channels.list', args), repaint);
    repaint();
  }, [host]);

  const loadBots = useCallback(async () => {
    const S = stateRef.current;
    try {
      const at = S.draft?.hostId;
      if (S.id === 'new' && (!isHostId(at) || (currentWorkspaceId() && host.blockedHost?.(at)))) return;
      const r = S.id === 'new' && currentWorkspaceId() && at && host.invokeOn ? await host.invokeOn(at, 'bots.list', {}) : await host.invoke('bots.list', {});
      for (const b of r?.bots ?? []) S.bots.set(b.id, b);
      if (S.id && S.id !== 'new' && S.bots.has(S.id)) {
        const merged = { ...S.bot, ...S.bots.get(S.id) };
        S.bot = merged;
        setBot(merged);
      }
    } catch { /* ignore */ }
  }, [host]);

  const closePanels = useCallback(() => {
    setModeOpen(false);
    setColorOpen(false);
    setFolderPickerOpen(false);
    setDraftFolderOpen(false);
    stateRef.current.directTodo?.close();
  }, []);

  const openBot = useCallback(async (id: string) => {
    const S = stateRef.current;
    closePanels();
    S.routingData = null;
    setRoutingData(null);
    setRoutingStatus('');
    setRoutingError('');
    if (S.id !== id) { setPaused(null); S.activitySeq++; resetWakes(); }
    S.id = id;
    S.gone = false;
    S.seq += 1;
    setBotId(id);
    setGone(false);
    setNoticeText('');
    setVocab(null);
    setErrorText('');
    S.runHost = null;
    S.runOff = false;
    S.openAdd = false;
    S.hostSerial += 1;
    setHostInfo({});
    setTabHost(null);
    setRunVocab(null);

    if (id === 'new') {
      S.bot = null;
      const preset: Loose = creationDefaults({ ...(host.side?.filter ?? {}), host: host.side?.filteredHost ?? null },
        { defaultHost: host.defaultHost?.() ?? ownHostIdOrNull(), defaultBackend: host.defaultBackend?.() ?? null, blockedHost: (id: string) => Boolean(host.blockedHost?.(id)) }, 'bot');
      const usable = createHosts().filter(h => h.askable);
      const hostId = currentWorkspaceId() ? host.defaultHost?.() ?? '' :
        (usable.find(h => h.id === preset.hostId) ?? usable[0])?.id ?? ownHostIdOrNull() ?? '';
      const d = M.newDraft([...S.bots.values()], { ...preset, hostId });
      S.draft = d;
      S.memory?.setBot(null);
      setBot(null);
      setPaused(null);
      setCreateError('');
      setCreateBusy(false);
      setDraft({ ...d });
      setObFocus(true);
      setObRevision(r => r + 1);
      await loadBots();
      if (S.id !== 'new' || !S.draft || S.draft.step !== 1 || S.draft.name) return;
      S.draft.color = M.nextColor([...S.bots.values()]);
      setDraft({ ...S.draft });
      return;
    }

    S.draft = null;
    setDraft(null);
    // 停止中のクラウドの bot は保存先の定義だけが頼り。一覧が届く前に「起こしてください」と決めない
    if (host.hostStateOf?.(S.hostId) === 'cloud-stopped') {
      await host.storedArrival?.();
      if (S.id !== id) return;
    }
    // 待つ間にクラウドが起きることがあるので、状態は待った後に読む
    const stopped = host.hostStateOf?.(S.hostId) === 'cloud-stopped';
    const storedBot = host.items?.workspaceId?.() && storedDefinition(host.items, 'bot', id);
    if (stopped && !storedBot) {
      S.bot = null;
      S.gone = true;
      setBot(null);
      setGone(true);
      setNoticeText(t('composer.place.cloudWake'));
      return;
    }
    const have = S.bots.get(id) ?? null;
    S.bot = have;
    setBot(have);
    if (have) {
      setNameDraft(have.name ?? '');
      setPersonaDraft(have.persona ?? '');
      S.memory?.setBot(have);
      void loadVocab(have);
      void loadActivity(have);
    }
    try {
      const fetched = await host.invoke('bots.get', { botId: id });
      if (S.id !== id) return;
      S.bot = fetched;
      S.bots.set(id, fetched);
      setBot(fetched);
      setNameDraft(fetched.name ?? '');
      setPersonaDraft(fetched.persona ?? '');
      S.memory?.setBot(fetched);
      void refreshRouting();
      void loadHosts(fetched);
      void loadActivity(fetched);
      await loadVocab(fetched);
    } catch (e: any) {
      if (S.id !== id) return;
      S.gone = true;
      setGone(true);
      setNoticeText(e?.code === 'BOT_NOT_FOUND' ? t('channels:bot.notFound') : t('channels:bot.loadFailed', { error: messageOf(e) }));
    }
    void loadBots();
    void loadChannels();
  }, [closePanels, host, loadActivity, loadBots, loadChannels, loadHosts, loadVocab, refreshRouting, resetWakes]);

  const refetchSoon = useCallback(() => {
    const S = stateRef.current;
    if (S.refetchTimer) clearTimeout(S.refetchTimer);
    S.refetchTimer = setTimeout(async () => {
      const id = S.id;
      if (!id || id === 'new' || !S.visible) return;
      try {
        const fetched = await host.invoke('bots.get', { botId: id });
        if (S.id !== id) return;
        applyBot(fetched);
        if (fetched.usualHostId && createHosts().length > 1) {
          void loadHosts(fetched);
          void refreshRouting(true);
        }
      } catch (e: any) {
        if (S.id === id && e?.code === 'BOT_NOT_FOUND') {
          S.gone = true;
          setGone(true);
          setNoticeText(t('channels:bot.removed'));
        }
      }
    }, REFETCH_MS);
  }, [applyBot, host, loadHosts, refreshRouting]);

  const hide = useCallback(() => {
    const S = stateRef.current;
    S.topEl?.classList.remove('bot-top');
    S.topEl = null;
    if (!S.visible) return;
    closePanels();
    S.visible = false;
    S.id = null;
    S.hostId = null;
    S.routingSerial += 1;
    S.routingData = null;
    S.draft = null;
    S.activitySeq++;
    S.hostSerial += 1;
    S.runHost = null;
    S.runOff = false;
    S.memory?.setBot(null);
    flushSync(() => {
      resetWakes();
      setVisible(false);
      setBotId(null);
      setRoutingData(null);
      setHostInfo({});
      setTabHost(null);
      setDraft(null);
      setPaused(null);
    });
  }, [closePanels, resetWakes]);

  useEffect(() => {
    bind({
      show(view: Loose) {
        if (view?.kind !== 'bot' || !view.id) { hide(); return; }
        const S = stateRef.current;
        S.visible = true;
        S.hostId = typeof view.hostId === 'string' && view.hostId ? view.hostId : ownHostIdOrNull();
        const top = mountPoints.getTop();
        S.topEl = top;
        top?.classList.add('bot-top');
        const focus = host.botFocus?.botId === view.id ? host.botFocus : null;
        host.botFocus = null;
        flushSync(() => {
          setVisible(true);
        });
        void openBot(view.id).then(() => {
          if (view.memory && S.visible && S.id === view.id) {
            memHeadRef.current?.focus({ preventScroll: true });
            memHeadRef.current?.scrollIntoView?.({ block: 'start' });
          }
          if (focus?.section === 'run' && S.visible && S.id === view.id) {
            setTabHost(S.hostId);
            runHeadRef.current?.scrollIntoView?.({ block: 'start' });
            runHeadRef.current?.focus({ preventScroll: true });
          }
        });
      },
      hide,
      hostsChanged() {
        const S = stateRef.current;
        const d = S.draft;
        if (!d) {
          if (S.visible && S.bot) void loadHosts(S.bot, true);
          return;
        }
        if (!currentWorkspaceId()) return;
        if (!createHosts().some(h => h.id === d.hostId)) d.hostId = host.defaultHost?.() ?? '';
        setDraft({ ...d });
      },
      hostAgentsChanged() { if (stateRef.current.visible) setAgentsTick(n => n + 1); },
      onEvent(ev: Loose) {
        const S = stateRef.current;
        switch (ev?.type) {
          case 'botsChanged':
            if (ev.removed) {
              S.bots.delete(ev.removed);
              if (S.id === ev.removed) { S.gone = true; setGone(true); setNoticeText(t('channels:bot.removed')); }
              return;
            }
            if (ev.bot) {
              // ほかのホストの知らせの bot は、そのホストから見た値。見ているホストの控えに混ぜず、読み直す
              if (hostOrOwnOrNull(ev.hostId) === hostOrOwnOrNull(S.hostId)) S.bots.set(ev.bot.id, { ...S.bots.get(ev.bot.id), ...ev.bot });
              if (S.id === ev.bot.id) refetchSoon();
            }
            return;
          case 'memoryChanged':
            if (S.visible) S.memory?.refresh(ev.layer);
            return;
          case 'todosChanged':
          case 'todoListChanged':
          case 'plusStatus':
            S.directTodo?.onEvent(ev);
            return;
          case 'brainChanged':
            S.directTodo?.onEvent(ev);
            if (S.visible && ev.botId === S.id) void loadActivity(S.bot);
            return;
          case 'channelsChanged':
            if (S.visible) void loadChannels();
            return;
          default:
        }
      },
      connChanged() {
        const S = stateRef.current;
        S.connAsked.clear();
        S.connDone.clear();
        S.vocabCache.clear();
        if (S.visible && S.bot) {
          connLoad(S.bot.backend);
          void loadVocab(S.bot);
          void refreshRouting();
          void loadHosts(S.bot);
        }
      },
    });
  }, [bind, connLoad, hide, host, loadActivity, loadChannels, loadHosts, loadVocab, mountPoints, openBot, refetchSoon, refreshRouting]);

  // 接続先の見え方・警告
  const connInfo = useMemo(() => {
    void connTick;
    if (!bot || bot.plain || !host.conn || !ownView(stateRef.current.hostId)) return { name: '', warning: '', endpointRow: null as Loose | null };
    if (!stateRef.current.connDone.has(bot.backend)) return { name: '', warning: '', endpointRow: null as Loose | null };
    const plain = (o: Loose) => ({ ...o, isDefault: false });
    const rawAccounts = host.conn.accounts(bot.backend, bot.endpoint ? '' : bot.account ?? '');
    const accounts = rawAccounts ? rawAccounts.map(plain) : null;
    const rawEndpoint = host.conn.endpointView(bot.backend, bot.endpoint ?? '');
    const endpoint = rawEndpoint ? { ...rawEndpoint, options: rawEndpoint.options.map(plain) } : null;
    const endpointRow = bot.endpoint ? (endpoint?.row ?? null) : null;

    let name = '';
    let warning = '';
    if (bot.endpoint) {
      name = endpointRow?.name ?? t('chat.endpoint.deleted');
      warning = !endpointRow ? t('chat.endpoint.deletedWarning')
        : endpointRow.ready === false ? t('chat.endpoint.failedWarning', { name: endpointRow.name }) : '';
    } else if (bot.account && accounts) {
      const chosen = accounts.find((a: Loose) => a.value === bot.account);
      name = chosen && !chosen.gone ? chosen.label : t('chat.endpoint.deleted');
      warning = !chosen || chosen.gone ? t('chat.endpoint.deletedWarning')
        : chosen.warn ? t('chat.account.noTokenWarning', { name: chosen.label }) : '';
    }
    return { name, warning, endpointRow };
  }, [bot, connTick, host]);

  const modelText = useMemo(() => {
    if (!bot) return '';
    if (connInfo.endpointRow) return compatModelLabel(bot.model || connInfo.endpointRow.roles?.main || '').text;
    return vocab ? resolvedModel(vocab.models, bot.model ?? '').label : '';
  }, [bot, connInfo.endpointRow, vocab]);

  const creating = Boolean(draft);
  const showBody = !gone && !creating && Boolean(bot);
  const colorNames = useMemo(() => COLOR_KEYS.map(key => t(key)), []);

  const createHosts = () => channelHosts(host, 'create');
  const createHostLabel = (item: { id: string; name: string }) => (isOwnHost(item.id) && !currentWorkspaceId() ? host.localHost?.()?.name : item.name) || t('sidebar.filter.thisPc');

  // ホストごとの動かし方。tabs が空（PC 1 台だけ）なら、ここから下は今までどおり見ているホストの bot だけを出す
  const viewHost = stateRef.current.hostId ?? '';
  const tabs = visible && showBody && bot ? M.botHostTabs({ rows: createHosts(), viewHost, bot, info: hostInfo }) : [];
  const each = tabs.length > 0;
  const mainId: string = bot?.usualHostId ?? '';
  const runId: string = each
    ? (tabs.find(row => row.id === tabHost) ?? tabs.find(row => row.id === mainId) ?? tabs.find(row => row.id === viewHost) ?? tabs[0]).id
    : viewHost;
  const runHost = each && runId !== viewHost ? runId : null;
  const off = Boolean(runHost && hostInfo[runHost]?.state !== 'ok');
  const stopped = off && Boolean(hostInfo[runId]?.stopped);
  const wake = off ? wakes[runId] : undefined;
  const wakeFailure = wake && !wake.starting ? noticeOf({ state: 'cloud-unavailable', reason: wake.reason } as Parameters<typeof noticeOf>[0]) : null;
  const runBot: Loose | null = runHost ? hostInfo[runHost]?.bot ?? null : bot;
  const nameOf = (id: string) => { const row = tabs.find(r => r.id === id); return row ? createHostLabel(row) : ''; };
  const onOwnRun = (id: string) => {
    const known = id === viewHost ? bot : hostInfo[id]?.bot;
    return Boolean(known ? known.ownRun : bot?.hosts?.find((h: Loose) => h.hostId === id)?.own);
  };
  const isMain = each && runId === mainId;
  const ownRun = each && !isMain && onOwnRun(runId);
  const same = each && !isMain && !ownRun;
  const read = same || off;
  // 止まっているホストは聞けない。「同じ」なら、メインの並びを状態なしで見せる（専用の並びは、そのホストがつながるまで読めない）
  const mainRouting = hostInfo[mainId]?.routing ?? (bot && !bot.ownRun ? hostInfo[viewHost]?.routing : null);
  const shownRouting: Loose | null = !off ? routingData : same && mainRouting ? { ...mainRouting, candidates: [], usageRead: true } : null;
  // 並びを読んだホスト。エージェントの一覧・名前・できることも、そのホストの物を使う
  const shownFrom = !off ? runId : hostInfo[mainId]?.routing ? mainId : viewHost;
  const usability = each && !off ? M.candidateUsability(routingData) : { some: false, none: false };
  const hostTabs = tabs.map(row => {
    const tabOff = row.id !== viewHost && hostInfo[row.id]?.state !== 'ok';
    const data = row.id === runId ? routingData : hostInfo[row.id]?.routing;
    return { id: row.id, name: createHostLabel(row), main: row.id === mainId, off: tabOff, stopped: tabOff && Boolean(hostInfo[row.id]?.stopped),
      dead: !tabOff && M.candidateUsability(data).none };
  });
  const followers = tabs.filter(row => row.id !== mainId && !onOwnRun(row.id));
  const joinNames = (rows: { id: string }[]) => rows.map(row => nameOf(row.id)).join(t('channels:bot.hosts.nameJoin'));
  const alsoText = () => {
    const names = joinNames(followers);
    // 名前が英数字で終わる時は、後ろの日本語との間を空ける
    return t('channels:bot.hosts.also', { names: /[\x20-\x7e]$/.test(names) ? `${names} ` : names });
  };

  const shownVocab = runHost ? (off ? vocab : runVocab) : vocab;
  const modeId: string = off ? (same && !bot?.ownRun ? bot?.mode ?? '' : '') : runBot?.mode ?? '';
  const modeEntry = shownVocab?.modes?.[modeId];
  const unlimited = M.foldersUnlimited(modeEntry);
  const modeDanger = isDanger(modeEntry);
  const onlyModeId = shownVocab && !off ? M.onlyMode(shownVocab.modes) : null;
  const runFolders: { path: string; access: string }[] = runBot?.folders ?? [];
  stateRef.current.runBot = runBot;

  // 別のホストのタブに切り替えたら、並びと承認モードをそのホストから読み直す
  useEffect(() => {
    const S = stateRef.current;
    if (!visible || !S.id || (S.runHost === runHost && S.runOff === off)) return;
    S.runHost = runHost;
    S.runOff = off;
    const human = S.picked;
    S.picked = false;
    S.routingData = null;
    S.routingSerial += 1;
    S.routingBase = { version: '', settings: null };
    setRoutingData(null);
    setRoutingStatus('');
    setRoutingError('');
    setModeOpen(false);
    setFolderPickerOpen(false);
    void refreshRouting(false, { human });
  }, [visible, runHost, off, refreshRouting]);

  const runCwd = botCwd(runBot);
  useEffect(() => {
    setRunVocab(null);
  }, [runHost]);
  useEffect(() => {
    if (!runHost || off || !runBot?.backend) return;
    let stale = false;
    void vocabOf(runBot.backend, runBot.model ?? '', runCwd, runBot.account ?? '', runBot.endpoint ?? '', { at: runHost }).then(next => {
      if (stale) return;
      setRunVocab(next);
      setModelsRevision(n => n + 1);
    });
    return () => { stale = true; };
  }, [runHost, off, runBot?.backend, runBot?.model, runCwd, runBot?.account, runBot?.endpoint, vocabOf]);

  const openAddCandidate = () => addCandidateRef.current?.click();
  // 専用に切り替えても使える候補が無ければ、そのまま追加の面を開く
  useEffect(() => {
    const S = stateRef.current;
    if (!S.openAdd || !routingData || read) return;
    S.openAdd = false;
    if (M.candidateUsability(routingData).none) openAddCandidate();
  }, [routingData, read]);

  const makeMain = async () => {
    const at = stateRef.current.runHost ?? viewHost;
    const rest = followers.filter(row => row.id !== at);
    const tell = ownRun && rest.length > 0 ? t('channels:bot.hosts.followed', { names: joinNames(rest), main: nameOf(at) }) : '';
    if (await setHostRun({ main: true }) && tell) host.notify?.(tell);
  };

  const otherHost = Boolean(runHost && !isOwnHost(runHost));
  // フォルダーの一覧は、そのフォルダーがあるホストから
  const folderHost = runId && !isOwnHost(runId) ? runId : null;
  const listRunFolders = (path: string) => (folderHost && host.forHost ? host.forHost(() => folderHost).listDirs(path) : host.listFolders(path));
  const runRouting = runHost && host.forHost ? host.forHost(() => runHost).routing : host.routing;

  // 作成フロー（3 段）
  // 下書きを直す（作るときに読む stateRef の下書きと、画面の写しの両方へ）
  const editDraft = (patch: Partial<BotDraft>) => {
    const d = stateRef.current.draft;
    if (!d) return;
    Object.assign(d, patch);
    setDraft(cur => (cur ? { ...cur, ...patch } : cur));
  };
  const draftFolders = (draft?.folders ?? []).map(({ path, access }) => {
    const accessLabel = access === 'rw' ? t('channels:bot.folders.rw') : t('channels:bot.folders.ro');
    return {
      path, accessLabel,
      toggleLabel: t('channels:bot.folders.toggleAria', { path, access: accessLabel }),
      removeLabel: t('channels:bot.folders.removeAria', { path }),
    };
  });

  const goStep = (step: number) => {
    const d = stateRef.current.draft;
    if (!d || createBusy || (step > 1 && !d.name.trim())) return;
    d.step = step;
    setCreateError('');
    setDraft({ ...d });
    setObFocus(true);
  };

  const createBot = async () => {
    const d = stateRef.current.draft;
    if (!d || createBusy) return;
    const trimmed = d.name.trim();
    if (!trimmed) { goStep(1); return; }
    setCreateError('');
    setCreateBusy(true);
    try {
      // 作るホスト（U-4-3）。ほかのホストならその口へ（ホストをまたいで操作しない）
      const selected = d.hostId;
      if (!selected || (currentWorkspaceId() && !createHosts().some(h => h.id === selected && h.askable))) throw new Error(t('channels:bot.hostUnavailable'));
      // 「bot を使う」の確認も作るホストの設定で（ほかのホストに作るとき、この PC の bot を ON にしない）
      const at = await requestBotAccess(host, selected);
      if (!at || stateRef.current.draft !== d || (selected !== d.hostId && at !== d.hostId)) return;
      if (host.blockedHost?.(at)) throw new Error(t('channels:bot.hostUnavailable'));
      // エージェントは脇で絞り込んだもの（無ければ既定）
      const backend = backends().find(b => b.id === d.backend)?.id ?? backends().find(b => b.id === host.state?.backendId)?.id ?? backends()[0]?.id;
      const call = (op: string, args: Loose) => (isOwnHost(at) ? host.invoke(op, args) : host.invokeOn(at, op, args));
      let made = await call('bots.create', {
        name: trimmed, color: d.color,
        ...(isOwnHost(at) && backend ? { backend } : {}),   // ほかのホストでは backend はそのホストの既定に任せる
        ...(d.persona.trim() ? { persona: d.persona } : {}),
      });
      // 触れてよいフォルダーは作った後に付ける（bots.create には欄が無い）
      if (!host.conversationOnly?.() && d.folders?.length) made = { ...made, ...await call('bots.update', { botId: made.id, folders: d.folders }) };
      if (isOwnHost(at)) stateRef.current.bots.set(made.id, made);
      if (stateRef.current.draft === d) {
        if (host.conversationOnly?.()) {
          host.reloadSidebar?.();
          if (!made.dmChannelId) {
            setCreateError(t('channels:bot.dmPending'));
            return;
          }
        }
        const where = made.dmChannelId ? { kind: 'channel', id: made.dmChannelId } : { kind: 'bot', id: made.id };
        host.navigate(isOwnHost(at) ? where : { ...where, hostId: at });
      }
    } catch (e) {
      if (stateRef.current.draft === d) setCreateError(t('channels:bot.createFailed', { error: messageOf(e) }));
    } finally {
      setCreateBusy(false);
    }
  };

  const commitName = async () => {
    if (!bot) return;
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === bot.name) { setNameDraft(bot.name ?? ''); return; }
    await update({ name: trimmed });
  };

  const commitPersona = () => {
    if (bot && personaDraft !== (bot.persona ?? '')) void update({ persona: personaDraft });
  };

  const toggleActivity = async () => {
    if (!bot?.id || !bot.pulse || paused == null || activityBusy) return;
    const on = !(bot.pulse.on === true && paused === false);
    setActivityBusy(true);
    try {
      if (!on || !bot.pulse.on) await update({ pulse: { on } });
      if (on && paused && stateRef.current.bot?.id === bot.id && stateRef.current.bot?.pulse?.on) {
        try { await host.invoke('brain.pause', { botId: bot.id, paused: false }); }
        catch (err) { setErrorText(t('channels:bot.saveFailed', { error: messageOf(err) })); }
      }
      if (stateRef.current.bot?.id === bot.id) await loadActivity(stateRef.current.bot);
    } finally {
      setActivityBusy(false);
    }
  };

  const openDirectTodo = () => {
    const S = stateRef.current;
    if (!host.todo || !bot?.id || !todoEntryRef.current) return;
    if (!S.directTodo) {
      S.directTodo = host.todo({
        host: mountPoints.getChannelsView(),
        header: mountPoints.getTop(),
        entry: todoEntryRef.current,
        moreButton: openTodoRef.current,
        narrow: window.matchMedia('(max-width: 700px)'),
        openTask: (taskId: string) => {
          // ToDo に結んだ作業は、どのスレッドの会話が頼んだものかを持たないので、この bot の会話すべてから探す
          const botId = S.directTodoBot?.id;
          S.directTodo?.close();
          host.background?.open({
            sessions: () => (host.state?.sessions ?? []).filter((s: Loose) => s.bot?.botId === botId).map((s: Loose) => s.id),
            group: () => ({ name: S.directTodoBot?.name, icon: () => botIcon(S.directTodoBot, 'th-band-icon') }),
          }, `t:${taskId}`);
        },
        botForSession: () => S.directTodoBot,
      });
    }
    S.directTodoBot = bot;
    S.directTodo?.openBot(bot);
  };

  const everyMin = bot?.pulse?.everyMin ?? 10;
  const intervalOptions = [...new Set([5, 10, 15, 30, 60, everyMin])].sort((a, b) => a - b);
  const learnOn = bot?.memory?.autoLearn === true && bot?.memory?.paused !== true;
  const learnAt = bot?.memory?.at || '02:00';
  const learnAtOptions = useMemo(() => [...new Set([...HOURS, learnAt])].sort(), [learnAt]);
  const learnBackend = bot?.memory?.backend ?? '';
  // 保存先は見ているホストなので、選べるのもそのホストのエージェント
  const learnAgents = agentsOn(viewHost);
  const learnBackendOptions = learnAgents.filter(b => b.id !== 'fake' || b.id === learnBackend || learnAgents.length === 1);
  // 値は全ホストで 1 つ。このホストに無い（まだ読めていない）エージェントなら「自動」に見せず、今の値を残す
  if ((each || !ownView(viewHost)) && learnBackend && !learnBackendOptions.some(b => b.id === learnBackend)) learnBackendOptions.push({ id: learnBackend });

  const routineHostId = hostOrOwnOrNull(stateRef.current.hostId);
  // ほかのホストの bot なら、そのホストの ID（手元・まだ分からないときは null）
  const foreignHostId = routineHostId && !isOwnHost(routineHostId) ? routineHostId : null;
  const routineUnavailable = routineHostId ? routineHostUnavailable(host, routineHostId) : '';
  // 記憶の整理は、その bot があるホストのものを読み書きする。OFF のホストでは記憶の自動整理の行を出さない
  const memoryOps = foreignHostId ? host.memoryOpsFor?.(foreignHostId) : host.memoryOps;
  const botsOn = useBotsEnabled(visible ? memoryOps : undefined);
  const topTarget = visible && !gone && !creating ? mountPoints.getTop() : null;
  const topControls = topTarget && createPortal(<>
    <Input ref={nameRef} id="botName" className="bp-name" type="text" maxLength={64} autoComplete="off" spellCheck={false}
      aria-label={t('channels:bot.nameLabel')} placeholder={t('channels:bot.namePlaceholder')}
      value={nameDraft}
      onChange={e => setNameDraft(e.currentTarget.value)}
      onKeyDown={e => {
        if (isComposingKey(e.nativeEvent)) return;
        if (e.key === 'Enter') { e.preventDefault(); nameRef.current?.blur(); }
        if (e.key === 'Escape') {
          e.preventDefault();
          // blur が古い下書きを保存する前に、取り消した名前を反映する。
          flushSync(() => setNameDraft(bot?.name ?? ''));
          nameRef.current?.blur();
        }
      }}
      onBlur={() => { void commitName(); }} />
    {!bot?.plain && <Button ref={moreRef} type="button" className="btn btn-icon bp-more"
      title={t('channels:botDelete.more')} aria-label={t('channels:botDelete.more')} aria-haspopup="menu"
      onClick={() => {
        const r = moreRef.current!.getBoundingClientRect();
        host.showMenu?.(r.left, r.bottom, [{
          label: t('channels:botDelete.menu'), icon: trashIcon, danger: true, onClick: () => host.deleteBot?.(bot ? { ...bot, hostId: stateRef.current.hostId } : bot, moreRef.current),
        }], bot?.name);
      }}>
      <MoreGlyph />
    </Button>}
  </>, topTarget);

  const onboardingIcon = useCallback((slot: HTMLElement, color: number, className: string, size: number) => {
    while (slot.firstChild) slot.firstChild.remove();
    slot.append(botIcon({ ...stateRef.current.draft, color }, className, size));
  }, []);

  const colorPickerIcon = useCallback((slot: HTMLElement, color: number, className: string, size: number) => {
    while (slot.firstChild) slot.firstChild.remove();
    slot.append(botIcon({ color }, className, size));
  }, []);

  const pickFolder = typeof window !== 'undefined' ? desktopBridge(window)?.chooseFolder : undefined;
  const chooseFolder = pickFolder
    ? async () => {
      const folder = await pickFolder().catch(() => null);
      return typeof folder === 'string' ? folder : folder?.path ?? folder?.[0] ?? null;
    }
    : undefined;

  return <>
    {topControls}
    <section ref={rootRef} id="botView"
      className={`bot-page${creating ? ' is-new' : ''}${gone ? ' is-gone' : ''}`}
      hidden={!visible}>
      <div className="bp-head" hidden={!showBody}>
        <Button ref={avRef} type="button" className="bp-av" aria-label={t('channels:bot.iconLabel')} title={t('channels:bot.iconLabel')}
          aria-expanded={colorOpen}
          onClick={() => { if (!bot) return; const next = !colorOpen; closePanels(); setColorOpen(next); }}
          onKeyDown={e => {
            if (isComposingKey(e.nativeEvent) || !['ArrowDown', 'ArrowUp'].includes(e.key) || colorOpen) return;
            e.preventDefault();
            closePanels();
            setColorOpen(true);
          }}>
          <BotAvatarFace bot={bot} className="bp-av-face" />
          <span className="bp-av-edit" aria-hidden="true"><Glyph paths={PENCIL} /></span>
        </Button>
        <div className="bp-id">
          <div className="bp-sub">
            {bot?.backend && <>
              <BackendMark id={bot.backend} label={agentLabel(viewHost, bot.backend)} />
              <span>{`${agentLabel(viewHost, bot.backend)}${modelText ? ` · ${modelText}` : ''}`}</span>
              {connInfo.name && <><span> · </span><span className="conn-sub">{connInfo.name}</span></>}
            </>}
            {bot && <>
              <span className="dot">·</span>
              {bot.state === 'working'
                ? <><RunningMark title={t('channels:bot.state.working')} /><span>{t('channels:bot.state.working')}</span></>
                : bot.state === 'waiting'
                  ? <span className="wait">{t('channels:bot.state.waiting')}</span>
                  : <span>{t('channels:bot.state.idle')}</span>}
            </>}
          </div>
        </div>
        <span className="bp-spacer" />
        <Button type="button" className="btn bp-dm" disabled={!bot?.dmChannelId}
          onClick={() => { if (bot?.dmChannelId) (host.navigateHere ?? host.navigate)({ kind: 'channel', id: bot.dmChannelId }); }}>
          <Glyph paths={REPLY} />{t('channels:bot.openDm')}
        </Button>
      </div>

      <div className="bp-ob" hidden={!creating}>
        {draft && <BotOnboarding key={obRevision} draft={draft} focus={obFocus} busy={createBusy} error={createError}
          icon={onboardingIcon}
          organization={Boolean(currentWorkspaceId())} hosts={createHosts()} hostLabel={createHostLabel}
          labels={{
            title: t('channels:side.newBot'), name: t('channels:bot.nameLabel'), namePlaceholder: t('channels:bot.namePlaceholder'),
            color: t('channels:bot.color.title'), colors: colorNames, persona: t('channels:bot.persona.label'),
            host: createHosts().length > 1 ? t('channels:bot.hosts.main') : t('sidebar.filter.host'),
            personaPlaceholder: t('channels:bot.persona.placeholder'), back: t('channels:bot.onboard.back'),
            next: t('channels:bot.onboard.next'), create: t('channels:bot.createButton'),
          }}
          editDraft={editDraft} go={goStep}
          create={() => { void createBot(); }}
          hostPick={id => { setObFocus(false); editDraft({ hostId: id }); }}
          folders={!host.conversationOnly?.() && <>
            <span className="bp-ob-l bp-ob-folderlabel">{t('channels:bot.folders.title')}</span>
            <div className="bp-folders bp-ob-folders">
              <BotFolders folders={draftFolders} unlimited={false}
                allLabel={t('channels:bot.folders.all')} emptyLabel={t('channels:bot.folders.none')}
                toggleTitle={t('channels:bot.folders.toggle')} removeTitle={t('channels:bot.folders.remove')}
                toggle={path => { setObFocus(false); editDraft({ folders: M.toggleAccess(stateRef.current.draft?.folders ?? [], path) }); }}
                remove={path => { setObFocus(false); editDraft({ folders: M.removeFolder(stateRef.current.draft?.folders ?? [], path) }); }} />
            </div>
            <Button ref={draftAddFolderRef} type="button" className="btn bp-addfolder"
              aria-haspopup="dialog" aria-expanded={draftFolderOpen}
              onClick={() => { setObFocus(false); setDraftFolderOpen(open => !open); }}>
              <Glyph paths={FOLDER_ADD} />{t('channels:bot.folders.add')}
            </Button>
          </>}
          pick={color => {
            if (!stateRef.current.draft) return;
            stateRef.current.draft.color = color;
            setObFocus(false);
            setDraft({ ...stateRef.current.draft });
          }} />}
      </div>

      <p className="bp-err" role="alert" hidden={!errorText}>{errorText}</p>
      <p className="bp-err bp-conn-warn" role="status" hidden={!connInfo.warning || gone}>{connInfo.warning}</p>
      <p className="bp-gone" tabIndex={-1} hidden={!gone}>{noticeText}</p>

      <div className="bp-grid" hidden={!showBody}>
        <div className="bp-col">
          <div className="bp-blk">
            <h4>{t('channels:bot.persona.title')}</h4>
            <Textarea ref={personaRef} id="botPersona" className="bp-persona" rows={3} maxLength={6000} spellCheck={false}
              aria-label={t('channels:bot.persona.label')} placeholder={t('channels:bot.persona.placeholder')}
              value={personaDraft}
              onChange={e => setPersonaDraft(e.currentTarget.value)}
              onBlur={commitPersona} />
          </div>

          <div id="botRun" className={read ? 'bp-blk bp-read' : 'bp-blk'}>
            <h4 ref={runHeadRef} tabIndex={-1}>{t('channels:bot.run.title')}</h4>
            {each && <BotHostTabs tabs={hostTabs} selected={runId} panelId="botRun" pick={id => {
              closePanels();
              stateRef.current.picked = id !== runId;
              setTabHost(id);
              // 選んであるタブをもう一度押した時も起こす
              if (id !== viewHost && hostInfo[id]?.stopped) void wakeHost(id);
            }} />}
            {each && !isMain && <BotHostFollow name={nameOf(runId)} own={ownRun} disabled={off}
              change={own => { void setHostRun({ own }); }} makeMain={() => { void makeMain(); }} />}
            {off && !wake && <p className="bp-err bp-host-warn" role="status">
              {stopped ? <>
                <span>{t('channels:bot.hosts.stopped', { name: nameOf(runId) })}</span>
                <Button type="button" className="btn link" onClick={() => { void wakeHost(runId); }}>{t('channels:bot.hosts.start')}</Button>
              </> : t('channels:bot.hosts.offlineWarn', { name: nameOf(runId) })}
            </p>}
            {wake?.starting && <p className="bp-err bp-host-warn bp-host-starting" role="status">
              <RunningMark />
              <span>{t('composer.place.startingCloud')}</span>
            </p>}
            {wakeFailure && <p className="bp-err bp-host-warn" role="status">
              <span>{t(`app.hostNotice.${wakeFailure.id}.body`)}</span>
              <Button type="button" className="btn link" onClick={() => { void wakeHost(runId); }}>{t(`app.hostNotice.${wakeFailure.id}.action`)}</Button>
            </p>}
            {usability.none && <p className="bp-err bp-host-warn" role="status">
              <span>{t('channels:bot.hosts.dead', { name: nameOf(runId) })}</span>
              <Button type="button" className="btn link" onClick={() => {
                if (!same) { openAddCandidate(); return; }
                stateRef.current.openAdd = true;
                void setHostRun({ own: true });
              }}>{same ? t('channels:bot.hosts.chooseOwn') : t('channels:bot.hosts.choose')}</Button>
            </p>}
            {shownRouting && <RoutingLevels
              key={runId}
              data={shownRouting}
              save={saveRouting}
              showMenu={host.showMenu}
              labelOf={id => agentLabel(shownFrom, id)}
              modelsOf={routingModels}
              modelName={(backend, model, account = '') => stateRef.current.vocabCache.get(vocabKey(backend, account, runCwd, '', runHost))?.models?.[model]?.label}
              agents={() => agentsOn(shownFrom).filter(b => b.id !== 'fake').map(b => b.id)}
              agentOf={id => agentsOn(shownFrom).find(b => b.id === id) ?? null}
              reloadAgents={() => (ownView(shownFrom) ? host.reloadRoutingAgents?.() : host.hostAgents?.reloadList(shownFrom))}
              openAccount={otherHost ? null : host.openRoutingAccount}
              openConns={otherHost ? null : host.openRoutingConnections}
              recheckEndpoint={runRouting?.recheckEndpoint}
              loadEfforts={runRouting?.loadEfforts}
              announceOrder={setRoutingStatus}
              refreshUsage={() => refreshRouting(false, { human: true })}
              workingDirectory={() => runCwd}
              allowDefault
              minCandidates={1}
              portalContainer={rootRef.current}
              modelsRevision={modelsRevision}
              readOnly={read}
              addRef={addCandidateRef}
            />}
            {same && usability.some && !usability.none && <p className="bp-nt bp-host-skip">{t('channels:bot.hosts.skip')}</p>}
            {routingError && <p className="bp-err bp-host-warn" role="alert">{routingError}</p>}
            {routingStatus && <p className="bp-nt" role="status">{routingStatus}</p>}

            {modeId && <div className="bp-kvr bp-chips">
              <Button ref={modeChipRef} type="button" id="botModeChip"
                className={modeDanger ? 'chip fieldish mode danger' : 'chip fieldish mode'}
                data-value={modeId}
                title={modeDanger ? t('composer.mode.dangerTitle') : t('chat.composer.mode')}
                aria-label={modeDanger
                  ? t('composer.mode.chipAriaDanger', { mode: modeEntry?.label ?? modeId })
                  : t('composer.mode.chipAria', { mode: modeEntry?.label ?? modeId })}
                aria-haspopup="dialog" aria-expanded={modeOpen} aria-disabled={read || undefined}
                onClick={() => { if (read) return; const next = !modeOpen; closePanels(); setModeOpen(next); }}>
                <Glyph paths={modeDanger ? WARN : SHIELD} />
                <span className="v"><span className="full">{modeEntry?.label ?? modeId}</span></span>
                <Glyph paths={CARET} className="i caret" />
              </Button>
            </div>}
            <p className="bp-nt bp-fact" hidden={!onlyModeId}>
              {onlyModeId && runBot ? t('channels:bot.modeOnly', { backend: agentLabel(runId, runBot.backend), mode: shownVocab?.modes?.[onlyModeId]?.label ?? onlyModeId }) : ''}
            </p>

            {/* 触れてよいフォルダーはホストごと。止まっているホストの分は読めない */}
            {!off && runBot && <>
              <h4 className="bp-h-folders">{t('channels:bot.folders.title')}</h4>
              <div className={unlimited ? 'bp-folders all' : 'bp-folders'}>
                <BotFolders
                  folders={runFolders.map(({ path, access }) => {
                    const accessLabel = access === 'rw' ? t('channels:bot.folders.rw') : t('channels:bot.folders.ro');
                    return {
                      path, accessLabel,
                      toggleLabel: t('channels:bot.folders.toggleAria', { path, access: accessLabel }),
                      removeLabel: t('channels:bot.folders.removeAria', { path }),
                    };
                  })}
                  unlimited={unlimited}
                  allLabel={t('channels:bot.folders.all')}
                  emptyLabel={t('channels:bot.folders.none')}
                  toggleTitle={t('channels:bot.folders.toggle')}
                  removeTitle={t('channels:bot.folders.remove')}
                  toggle={path => { void update({ folders: M.toggleAccess(runFolders, path) }); }}
                  remove={path => { void update({ folders: M.removeFolder(runFolders, path) }); }}
                />
              </div>
              <p className="bp-locknote bp-folder-note" hidden={!unlimited || (each && !runFolders.length)}>
                {unlimited ? t('channels:bot.folders.unlimited', { mode: modeEntry?.label ?? modeId }) : ''}
              </p>
              <Button ref={addFolderRef} type="button" id="botAddFolder" className="btn bp-addfolder"
                disabled={unlimited} aria-haspopup="dialog" aria-expanded={folderPickerOpen}
                onClick={() => {
                  if (unlimited) return;
                  const next = !folderPickerOpen;
                  closePanels();
                  setFolderPickerOpen(next);
                }}>
                <Glyph paths={FOLDER_ADD} />{t('channels:bot.folders.add')}
              </Button>
            </>}
          </div>
        </div>

        <div className="bp-col">
          <div className="bp-blk bp-folds">
            <div className="bp-kvr bp-send">
              <span className="k">{t('channels:bot.send.label')}</span>
              <Switch id="botSendSwitch" checked={bot?.sendToOthers !== false} aria-label={t('channels:bot.send.label')}
                onClick={() => { if (bot) void update({ sendToOthers: bot.sendToOthers === false }); }} />
            </div>
            <div className="bp-kvr bp-activity">
              <span className="k">{t('channels:bot.brain.activity')}</span>
              <Switch checked={bot?.pulse?.on === true && paused === false}
                disabled={!bot?.pulse || paused == null || activityBusy}
                aria-label={t('channels:bot.brain.activity')}
                onClick={() => { void toggleActivity(); }} />
            </div>
            <div className="bp-kvr bp-activity">
              <span className="k">{t('channels:bot.brain.activityInterval')}</span>
              <Select className="mem-control" aria-label={t('channels:bot.brain.activityInterval')}
                value={String(everyMin)}
                onChange={e => { void update({ pulse: { everyMin: Number(e.currentTarget.value) } }); }}>
                {intervalOptions.map(n => <option key={n} value={String(n)}>{t('channels:bot.brain.intervalMin', { n })}</option>)}
              </Select>
            </div>
            <div className="bp-links">
              <Button ref={openTodoRef} type="button" className="btn link" onClick={openDirectTodo}>{t('channels:bot.todo.open')}</Button>
              <Button type="button" className="btn link" onClick={() => {
                memHeadRef.current?.focus({ preventScroll: true });
                memHeadRef.current?.scrollIntoView?.({ block: 'start' });
              }}>{t('channels:bot.memory.open')}</Button>
            </div>
            <Button ref={todoEntryRef} type="button" className="btn btn-icon ch-todo" hidden><span className="entry-dot" /></Button>
            <div className="bp-frow-slot" id="botRoutinesSlot" />
            <div className="bp-kvr bp-publish">
              <span className="k">{t('channels:bot.publish.label')}</span>
              <Button type="button" className="btn link bp-publish-btn" disabled={Boolean(routineUnavailable)} title={routineUnavailable || undefined}
                onClick={() => { if (bot) host.openRoutine?.({ botId: bot.id, ...(foreignHostId ? { hostId: foreignHostId } : {}) }); }}>
                {t('channels:bot.publish.manage')}
              </Button>
            </div>
          </div>

          <div className="bp-blk bp-memory">
            <h4 ref={memHeadRef} tabIndex={-1}>{t('channels:bot.memory.title')}</h4>
            <div ref={memorySlotRef} />
            {visible && memoryOps && <MemoryOrganizer key={routineHostId} host={host} operations={memoryOps} remote={Boolean(foreignHostId)} t={t} />}
            {botsOn !== false && <div className="bp-memory-settings">
              <div className="bp-kvr bp-learn">
                <span className="k">{t('channels:bot.memory.autoLearn')}</span>
                <Switch id="botLearnSwitch" checked={learnOn} aria-label={t('channels:bot.memory.autoLearn')}
                  onClick={() => {
                    if (!bot) return;
                    const next = !learnOn;
                    void update({ memory: next ? { autoLearn: true, paused: false } : { autoLearn: false } });
                  }} />
              </div>
              <div className="bp-kvr bp-memory-row">
                <span className="k">{t('channels:bot.memory.at')}</span>
                <Select id="botLearnAt" className="mem-control" aria-label={t('channels:bot.memory.at')}
                  value={learnAt}
                  onChange={e => { void update({ memory: { at: e.currentTarget.value } }); }}>
                  {learnAtOptions.map(time => <option key={time} value={time}>{time}</option>)}
                </Select>
              </div>
              <div className="bp-kvr bp-memory-row">
                <span className="k">{t('channels:bot.memory.backend')}</span>
                <Select id="botLearnBackend" className="mem-control" aria-label={t('channels:bot.memory.backend')}
                  value={learnBackend}
                  onChange={e => { void update({ memory: { backend: e.currentTarget.value } }); }}>
                  <option value="">{t('channels:bot.memory.backendAuto')}</option>
                  {learnBackendOptions.map(b => <option key={b.id} value={b.id}>{b.label ?? b.id}</option>)}
                </Select>
              </div>
            </div>}
          </div>
        </div>
      </div>

      {colorOpen && avRef.current && bot && <BotColorPicker
        opener={avRef.current}
        current={bot.color}
        title={t('channels:bot.iconTitle')}
        colors={colorNames}
        icon={colorPickerIcon}
        close={() => setColorOpen(false)}
        pick={color => { setColorOpen(false); if (color !== bot.color) void update({ color }); }}
      />}

      {modeOpen && modeChipRef.current && bot && !read && <ModePopover
        opener={modeChipRef.current}
        mode={modeId}
        modes={shownVocab?.modes ?? {}}
        container={rootRef.current}
        onClose={() => setModeOpen(false)}
        onPick={id => { void setMode(id); }}
        also={isMain && followers.length ? alsoText() : undefined}
      />}

      {folderPickerOpen && addFolderRef.current && bot && !unlimited && <FolderPicker
        opener={addFolderRef.current}
        close={() => setFolderPickerOpen(false)}
        chooseFolder={folderHost ? undefined : chooseFolder}
        labels={{
          title: t('channels:bot.folders.add'), placeholder: t('channels:bot.folders.placeholder'),
          path: t('channels:bot.folders.inputLabel'), choose: t('composer.cwd.choose'),
        }}
        pick={path => {
          if (stateRef.current.id === bot.id && stateRef.current.runBot && !unlimited) {
            void update({ folders: M.addFolder(stateRef.current.runBot.folders ?? [], path) });
          }
        }}
        check={async path => {
          try {
            const result = await listRunFolders(path);
            return result.path || path;
          } catch (error: any) {
            throw Error(error.code === 'ENOENT' ? t('composer.cwd.notFound') : messageOf(error));
          }
        }}
        browse={(box, errEl, onChoose) => folderBrowser({
          listFolders: listRunFolders, box, err: errEl, onChoose, closed: () => !folderPickerOpen,
        })}
      />}

      {!host.conversationOnly?.() && draftFolderOpen && draftAddFolderRef.current && draft && <FolderPicker
        opener={draftAddFolderRef.current}
        close={() => setDraftFolderOpen(false)}
        chooseFolder={chooseFolder}
        labels={{
          title: t('channels:bot.folders.add'), placeholder: t('channels:bot.folders.placeholder'),
          path: t('channels:bot.folders.inputLabel'), choose: t('composer.cwd.choose'),
        }}
        pick={path => editDraft({ folders: M.addFolder(stateRef.current.draft?.folders ?? [], path) })}
        check={async path => {
          try {
            const result = await host.listFolders(path);
            return result.path || path;
          } catch (error: any) {
            throw Error(error.code === 'ENOENT' ? t('composer.cwd.notFound') : messageOf(error));
          }
        }}
        browse={(box, errEl, onChoose) => folderBrowser({
          listFolders: host.listFolders, box, err: errEl, onChoose, closed: () => !draftFolderOpen,
        })}
      />}
    </section>
  </>;
}

export function createBotPage(createRoot: MountRoot, host: Loose, mountPoints: BotPageMountPoints): BotPageHandle {
  const { body } = mountPoints;
  if (!body) return { show() {}, hide() {}, onEvent() {}, connChanged() {}, dispose() {} };
  const wrapper = contentsHost();
  body.append(wrapper);
  const root = createRoot(wrapper);
  let bridge: InternalBridge | null = null;
  flushSync(() => root.render(<BotPageInner host={host} mountPoints={mountPoints} bind={b => { bridge = b; }} />));
  return {
    show: view => bridge?.show(view),
    hide: () => bridge?.hide(),
    hostsChanged: () => bridge?.hostsChanged?.(),
    hostAgentsChanged: () => bridge?.hostAgentsChanged?.(),
    onEvent: ev => bridge?.onEvent(ev),
    connChanged: () => bridge?.connChanged(),
    dispose: () => { bridge?.hide(); root.unmount(); wrapper.remove(); },
  };
}
