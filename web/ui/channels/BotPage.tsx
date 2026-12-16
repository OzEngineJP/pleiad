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
import { RoutingLevels } from './RoutingLevels';
import { MemoryOrganizer, useBotsEnabled } from './MemoryOrganizer';
import { MORE_PATH } from '../../icons.mjs';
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
const PLAY = ['M8 5l11 7-11 7z'];
const DEFAULT_TAG = () => t('chat.model.default');
const REFETCH_MS = 200;

// i18n-dynamic: channels:bot.color.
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
  connChanged: () => void;
  dispose: () => void;
};

type InternalBridge = {
  show: (view: Loose) => void;
  hide: () => void;
  onEvent: (ev: Loose) => void;
  hostsChanged?: () => void;
  connChanged: () => void;
};

function ModePopover({ opener, mode, modes, onPick, onClose, container }: {
  opener: HTMLButtonElement; mode: string; modes: Loose; onPick: (id: string) => void; onClose: () => void; container: HTMLElement | null;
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
  const [wakeBusy, setWakeBusy] = useState(false);
  const [vocab, setVocab] = useState<{ modes: Loose; models: Loose; efforts: Loose } | null>(null);
  const [routingData, setRoutingData] = useState<Loose | null>(null);
  const [routingStatus, setRoutingStatus] = useState('');
  const [paused, setPaused] = useState<boolean | null>(null);
  const [activityBusy, setActivityBusy] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [personaDraft, setPersonaDraft] = useState('');
  const [modeOpen, setModeOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [draftFolderOpen, setDraftFolderOpen] = useState(false);
  const [connTick, setConnTick] = useState(0);
  const [modelsRevision, setModelsRevision] = useState(0);

  const rootRef = useRef<HTMLElement>(null);
  const avRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const personaRef = useRef<HTMLTextAreaElement>(null);
  const runHeadRef = useRef<HTMLHeadingElement>(null);
  const memHeadRef = useRef<HTMLHeadingElement>(null);
  const modeChipRef = useRef<HTMLButtonElement>(null);
  const addFolderRef = useRef<HTMLButtonElement>(null);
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
    channels: new Map<string, Loose>() as Pick<Map<string, Loose>, "get">,
    vocabCache: new Map<string, { modes: Loose; models: Loose; efforts: Map<string, Loose> }>(),
    connAsked: new Set<string>(),
    connDone: new Set<string>(),
    seq: 0,
    routingSerial: 0,
    activitySeq: 0,
    chain: Promise.resolve(),
    refetchTimer: null as ReturnType<typeof setTimeout> | null,
    directTodo: null as Loose | null,
    directTodoBot: null as Loose | null,
    memory: null as Loose | null,
    routingData: null as Loose | null,
    topEl: null as HTMLElement | null,
  });

  stateRef.current.routingData = routingData;

  const backends = () => (host.state?.backends ?? []) as Loose[];
  const backendLabel = (id: string) => backends().find(b => b.id === id)?.label ?? id;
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
    if (!host.conn || !backend || !takesConn(backend) || S.connAsked.has(backend)) return;
    S.connAsked.add(backend);
    Promise.resolve(host.conn.load(backend)).catch(() => {}).finally(() => {
      S.connDone.add(backend);
      setConnTick(v => v + 1);
    });
  }, [host]);

  const vocabOf = useCallback(async (backend: string, model = '', cwd = '', account = '', endpoint = '', { refresh = false } = {}) => {
    const S = stateRef.current;
    // 互換の接続先で動く bot はアカウントを使わない（サーバーは接続先を先に見る）。モデルの一覧は接続先の行が持つので取らない
    const acct = endpoint ? '' : account;
    const key = JSON.stringify([backend, acct, cwd, endpoint]);
    const cached = S.vocabCache.get(key);
    let v = refresh ? null : cached;
    if (!v) {
      const [modes, models] = await Promise.all([
        cached?.modes ? Promise.resolve(cached.modes) : host.loadModes(backend).catch(() => ({})),
        endpoint ? {} : host.loadModels({ backend, ...(acct ? { account: acct } : {}), ...(cwd ? { cwd } : {}) }).catch(() => null),
      ]);
      // 開き直しの読み直し（refresh）が失敗したときは、取れていた一覧を残す。空の一覧も前の一覧を消さない
      const keep = cached?.models && (models == null || !Object.keys(models).length);
      v = { modes: modes ?? cached?.modes ?? {}, models: keep ? cached.models : models ?? {}, efforts: cached?.efforts ?? new Map() };
      if (Object.keys(v.modes).length && (endpoint || Object.keys(v.models).length)) S.vocabCache.set(key, v);
    }
    if (!v.efforts.has(model)) {
      const efforts = await host.routing.loadEfforts({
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
    return (await vocabOf(backend, '', botCwd(stateRef.current.bot), account, '', { refresh })).models;
  }, [vocabOf]);

  const refreshRouting = useCallback(async () => {
    const S = stateRef.current;
    const id = S.id;
    const serial = ++S.routingSerial;
    if (!id || S.draft || S.gone || S.bot?.plain) return;
    try {
      const latest = await host.invoke('bots.routing', { botId: id });
      if (serial !== S.routingSerial || id !== S.id) return;
      S.routingData = latest;
      setRoutingData(latest);
      setRoutingStatus('');
      await Promise.all((latest.candidates ?? []).filter((c: Loose) => c.backend && !c.endpoint)
        .map((c: Loose) => routingModels(c.backend, c.account).catch(() => null)));
      if (serial === S.routingSerial && id === S.id) setModelsRevision(n => n + 1);
    } catch (e) {
      if (serial === S.routingSerial && id === S.id) setRoutingStatus(t('routing.settings.loadFailed', { error: messageOf(e) }));
    }
  }, [host, routingModels]);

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

  const wakeBot = useCallback(async () => {
    const S = stateRef.current;
    if (!S.bot || !S.id) return;
    const botId = S.id;
    const name = S.bot.name ?? '';
    setWakeBusy(true);
    setErrorText('');
    try {
      const r = await host.invoke('bots.wake', { botId });
      if (S.id !== botId) return;
      const bot = await host.invoke('bots.get', { botId });
      if (S.id === botId) applyBot(bot);
      // 起こせたか、まだ全部が上限かをその場に出す（この画面にトーストは無い）
      if (r?.woke) setErrorText(t('channels:bot.woke', { bot: bot?.name ?? name }));
      else setErrorText(t('channels:bot.wakeFailed'));
    } catch (e) {
      if (S.id === botId) setErrorText(t('channels:bot.saveFailed', { error: messageOf(e) }));
    } finally {
      setWakeBusy(false);
    }
  }, [applyBot, host]);

  const applyRoutingVersion = useCallback((version: string) => {
    const S = stateRef.current;
    if (!S.routingData) return;
    S.routingData = { ...S.routingData, version };
    setRoutingData(S.routingData);
  }, []);

  const update = useCallback(async (patch: Loose) => {
    const S = stateRef.current;
    if (S.draft || !S.id) return;
    const id = S.id;
    setErrorText('');
    await queue(async () => {
      try {
        const updated = await host.invoke('bots.update', { botId: id, ...patch });
        if (S.id !== id) return;
        applyBot(updated);
        if (updated.updatedAt != null) applyRoutingVersion(String(updated.updatedAt));
        else await refreshRouting();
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
  }, [applyBot, applyRoutingVersion, host, queue, refreshRouting]);

  const setMode = useCallback(async (mode: string) => {
    const S = stateRef.current;
    if (S.draft || !S.id) return;
    const id = S.id;
    setErrorText('');
    await queue(async () => {
      try {
        const updated = await host.invoke('bots.setMode', { botId: id, mode });
        if (S.id === id) applyBot(updated);
      } catch (e) {
        if (S.id === id) setErrorText(t('channels:bot.saveFailed', { error: messageOf(e) }));
      }
    });
  }, [applyBot, host, queue]);

  const saveRouting = useCallback((patch: Loose) => {
    const S = stateRef.current;
    const id = S.id;
    const current = S.routingData;
    if (!id || !current) return;
    const next = applyPatch(current.settings, patch, current.defaults);
    const updatedData = { ...current, settings: next };
    S.routingData = updatedData;
    setRoutingData(updatedData);
    const serial = ++S.routingSerial;
    void queue(async () => {
      try {
        const { levels, tiers, efforts, contexts } = next;
        const version = S.routingData?.version;
        const result = await host.invoke('bots.setRouting', { botId: id, settings: { levels, tiers, efforts, ...(contexts && Object.keys(contexts).length ? { contexts } : {}) }, ...(version ? { version } : {}) });
        const { routingVersion, ...updatedBot } = result;
        if (routingVersion && S.id === id) applyRoutingVersion(routingVersion);
        if (S.id === id) applyBot(updatedBot);
      } catch (e) {
        if ((e as Loose)?.code === 'STALE_SETTINGS') {
          if (serial === S.routingSerial && S.id === id) await refreshRouting();
          if (S.id === id) {
            if (host.notify) host.notify(messageOf(e));
            else setErrorText(messageOf(e));
          }
          return;
        }
        if (S.id === id) setErrorText(t('channels:bot.saveFailed', { error: messageOf(e) }));
      }
      if (serial === S.routingSerial && S.id === id) await refreshRouting();
    });
  }, [applyBot, applyRoutingVersion, host, queue, refreshRouting]);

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
    if (S.id !== id) { setPaused(null); S.activitySeq++; }
    S.id = id;
    S.gone = false;
    S.seq += 1;
    setBotId(id);
    setGone(false);
    setNoticeText('');
    setVocab(null);
    setErrorText('');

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
    if (host.hostStateOf?.(S.hostId) === 'cloud-stopped') {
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
  }, [closePanels, host, loadActivity, loadBots, loadChannels, loadVocab, refreshRouting]);

  const refetchSoon = useCallback(() => {
    const S = stateRef.current;
    if (S.refetchTimer) clearTimeout(S.refetchTimer);
    S.refetchTimer = setTimeout(async () => {
      const id = S.id;
      if (!id || id === 'new' || !S.visible) return;
      try {
        const fetched = await host.invoke('bots.get', { botId: id });
        if (S.id === id) applyBot(fetched);
      } catch (e: any) {
        if (S.id === id && e?.code === 'BOT_NOT_FOUND') {
          S.gone = true;
          setGone(true);
          setNoticeText(t('channels:bot.removed'));
        }
      }
    }, REFETCH_MS);
  }, [applyBot, host]);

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
    S.memory?.setBot(null);
    flushSync(() => {
      setVisible(false);
      setBotId(null);
      setRoutingData(null);
      setDraft(null);
      setPaused(null);
    });
  }, [closePanels]);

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
            runHeadRef.current?.scrollIntoView?.({ block: 'start' });
            runHeadRef.current?.focus({ preventScroll: true });
          }
        });
      },
      hide,
      hostsChanged() {
        const d = stateRef.current.draft;
        if (!d || !currentWorkspaceId()) return;
        if (!createHosts().some(h => h.id === d.hostId)) d.hostId = host.defaultHost?.() ?? '';
        setDraft({ ...d });
      },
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
              S.bots.set(ev.bot.id, { ...S.bots.get(ev.bot.id), ...ev.bot });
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
        }
      },
    });
  }, [bind, connLoad, hide, host, loadActivity, loadChannels, loadVocab, mountPoints, openBot, refetchSoon, refreshRouting]);

  // 接続先の見え方・警告
  const connInfo = useMemo(() => {
    void connTick;
    if (!bot || bot.plain || !host.conn) return { name: '', warning: '', endpointRow: null as Loose | null };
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

  const modeEntry = vocab?.modes?.[bot?.mode];
  const unlimited = M.foldersUnlimited(modeEntry);
  const modeDanger = isDanger(modeEntry);
  const onlyModeId = vocab ? M.onlyMode(vocab.modes) : null;
  const creating = Boolean(draft);
  const showBody = !gone && !creating && Boolean(bot);
  const colorNames = useMemo(() => COLOR_KEYS.map(key => t(key)), []);

  const createHosts = () => channelHosts(host, 'create');
  const createHostLabel = (item: { id: string; name: string }) => (isOwnHost(item.id) && !currentWorkspaceId() ? host.localHost?.()?.name : item.name) || t('sidebar.filter.thisPc');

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
          const sid = S.directTodoBot?.dmSessionId;
          if (!sid) return;
          S.directTodo?.close();
          host.background?.open({
            sessions: () => [sid],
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
  const learnBackendOptions = useMemo(() => {
    const list = backends().filter(b => b.id !== 'fake' || b.id === learnBackend || backends().length === 1);
    return list;
  }, [backends().length, learnBackend]);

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
          label: t('channels:botDelete.menu'), danger: true, onClick: () => host.deleteBot?.(bot ? { ...bot, hostId: stateRef.current.hostId } : bot, moreRef.current),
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

  const restingUntilText = Number(bot?.restingUntil) > Date.now() ? M.restTime(bot!.restingUntil) : '';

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
              <BackendMark id={bot.backend} label={backendLabel(bot.backend)} />
              <span>{`${backendLabel(bot.backend)}${modelText ? ` · ${modelText}` : ''}`}</span>
              {connInfo.name && <><span> · </span><span className="conn-sub">{connInfo.name}</span></>}
            </>}
            {bot && <>
              <span className="dot">·</span>
              {bot.state === 'working'
                ? <><RunningMark title={t('channels:bot.state.working')} /><span>{t('channels:bot.state.working')}</span></>
                : bot.state === 'waiting'
                  ? <span className="wait">{t('channels:bot.state.waiting')}</span>
                  : restingUntilText
                    ? <span>{t('channels:bot.state.restingShort', { time: restingUntilText })}</span>
                    : <span>{t('channels:bot.state.idle')}</span>}
            </>}
          </div>
        </div>
        <span className="bp-spacer" />
        {!draft && Number(bot?.restingUntil) > Date.now() && <Button type="button" className="btn btn-quiet bp-wake" disabled={wakeBusy}
          onClick={() => { void wakeBot(); }}>
          <Glyph paths={PLAY} />{t('channels:bot.wake')}
        </Button>}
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
            host: t('sidebar.filter.host'),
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

          <div className="bp-blk">
            <h4 ref={runHeadRef} tabIndex={-1}>{t('channels:bot.run.title')}</h4>
            {routingData && <RoutingLevels
              data={routingData}
              save={saveRouting}
              showMenu={host.showMenu}
              labelOf={backendLabel}
              modelsOf={routingModels}
              modelName={(backend, model, account = '') => stateRef.current.vocabCache.get(JSON.stringify([backend, account, botCwd(bot), '']))?.models?.[model]?.label}
              agents={() => backends().filter(b => b.id !== 'fake' && b.automaticDelegation !== false).map(b => b.id)}
              agentOf={id => backends().find(b => b.id === id) ?? null}
              reloadAgents={() => host.reloadRoutingAgents?.()}
              openAccount={host.openRoutingAccount}
              openConns={host.openRoutingConnections}
              recheckEndpoint={host.routing?.recheckEndpoint}
              loadEfforts={host.routing?.loadEfforts}
              announceOrder={setRoutingStatus}
              refreshUsage={refreshRouting}
              workingDirectory={() => botCwd(bot)}
              allowDefault
              minCandidates={1}
              portalContainer={rootRef.current}
              modelsRevision={modelsRevision}
            />}
            {routingStatus && <p className="bp-nt" role="status">{routingStatus}</p>}

            <div className="bp-kvr bp-chips">
              <Button ref={modeChipRef} type="button" id="botModeChip"
                className={modeDanger ? 'chip fieldish mode danger' : 'chip fieldish mode'}
                data-value={bot?.mode ?? ''}
                title={modeDanger ? t('composer.mode.dangerTitle') : t('chat.composer.mode')}
                aria-label={modeDanger
                  ? t('composer.mode.chipAriaDanger', { mode: modeEntry?.label ?? bot?.mode ?? '' })
                  : t('composer.mode.chipAria', { mode: modeEntry?.label ?? bot?.mode ?? '' })}
                aria-haspopup="dialog" aria-expanded={modeOpen}
                onClick={() => { const next = !modeOpen; closePanels(); setModeOpen(next); }}>
                <Glyph paths={modeDanger ? WARN : SHIELD} />
                <span className="v"><span className="full">{modeEntry?.label ?? bot?.mode ?? ''}</span></span>
                <Glyph paths={CARET} className="i caret" />
              </Button>
            </div>
            <p className="bp-nt bp-fact" hidden={!onlyModeId}>
              {onlyModeId && bot ? t('channels:bot.modeOnly', { backend: backendLabel(bot.backend), mode: vocab?.modes?.[onlyModeId]?.label ?? onlyModeId }) : ''}
            </p>

            <h4 className="bp-h-folders">{t('channels:bot.folders.title')}</h4>
            <div className={unlimited ? 'bp-folders all' : 'bp-folders'}>
              <BotFolders
                folders={(bot?.folders ?? []).map(({ path, access }: { path: string; access: string }) => {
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
                toggle={path => { if (bot) void update({ folders: M.toggleAccess(bot.folders, path) }); }}
                remove={path => { if (bot) void update({ folders: M.removeFolder(bot.folders, path) }); }}
              />
            </div>
            <p className="bp-locknote bp-folder-note" hidden={!unlimited}>
              {unlimited && bot ? t('channels:bot.folders.unlimited', { mode: modeEntry?.label ?? bot.mode }) : ''}
            </p>
            <Button ref={addFolderRef} type="button" id="botAddFolder" className="btn bp-addfolder"
              disabled={unlimited} aria-haspopup="dialog" aria-expanded={folderPickerOpen}
              onClick={() => {
                if (!bot || unlimited) return;
                const next = !folderPickerOpen;
                closePanels();
                setFolderPickerOpen(next);
              }}>
              <Glyph paths={FOLDER_ADD} />{t('channels:bot.folders.add')}
            </Button>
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

      {modeOpen && modeChipRef.current && bot && <ModePopover
        opener={modeChipRef.current}
        mode={bot.mode ?? ''}
        modes={vocab?.modes ?? {}}
        container={rootRef.current}
        onClose={() => setModeOpen(false)}
        onPick={id => { void setMode(id); }}
      />}

      {folderPickerOpen && addFolderRef.current && bot && !unlimited && <FolderPicker
        opener={addFolderRef.current}
        close={() => setFolderPickerOpen(false)}
        chooseFolder={chooseFolder}
        labels={{
          title: t('channels:bot.folders.add'), placeholder: t('channels:bot.folders.placeholder'),
          path: t('channels:bot.folders.inputLabel'), choose: t('composer.cwd.choose'),
        }}
        pick={path => {
          if (stateRef.current.id === bot.id && stateRef.current.bot && !unlimited) {
            void update({ folders: M.addFolder(stateRef.current.bot.folders ?? [], path) });
          }
        }}
        check={async path => {
          try {
            const result = await host.listFolders(path);
            return result.path || path;
          } catch (error: any) {
            throw Error(error.code === 'ENOENT' ? t('composer.cwd.notFound') : messageOf(error));
          }
        }}
        browse={(box, errEl, onChoose) => folderBrowser({
          listFolders: host.listFolders, box, err: errEl, onChoose, closed: () => !folderPickerOpen,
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
    onEvent: ev => bridge?.onEvent(ev),
    connChanged: () => bridge?.connChanged(),
    dispose: () => { bridge?.hide(); root.unmount(); wrapper.remove(); },
  };
}
