import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { lang, languageName, t } from '../../../i18n.mjs';
import { isComposingKey, isMac } from '../../../keyboard.mjs';
import { reducedMotion } from '../../../motion.mjs';
import { Checkbox } from '../../components/Checkbox';
import { Button, Input, TextArea } from '../../components/Controls';
import { Menu, type MenuItem } from '../../components/Menu';
import type { OverlayAnchor } from '../../components/Popover';
import { TabPanel, Tabs } from '../../components/Tabs';
import { clearedRecording, clock, defaultSpeaker, renameSpeaker, selfKey, setSelf, speakerKeys, speakerLabel } from '../../../../core/notetaker/record.mjs';
import { BotFace } from '../../channels/BotFace';
import { Icon } from '../Icon';
import type { Block } from '../model';
import { below } from '../tree/PageMenu';
import { createNotetaker, INITIAL_TAB, splitOf } from './controller.mjs';
import { systemAudioReason } from './recorder.mjs';
import { composer as summaryComposer, summaryChoice } from './choice.mjs';
import { SummaryPicker } from './SummaryPicker';
import './notetaker.css';

type Attrs = NonNullable<Block['attrs']>;
type Row = { id: string; at: number; end: number; source: string; speaker: string; text: string };
type Transcript = { rows: Row[]; speakers?: Record<string, { name?: string; kind?: 'person' | 'bot'; ref?: string }>; me?: string };
type Item = { text: string; done?: boolean; owner?: string; cites: string[] };
type Summary = { agent?: string; model?: string; fallback?: { agent: string; limited?: boolean; until?: number }; sections: { kind: 'decisions' | 'todos' | 'topics'; items: Item[] }[] };
/** メモの 1 行。id は要約の根拠が指す名前、at は録り始めからの時刻（書き始めた時。録る前のメモには無い）。checked は前の「[ ] 」の行 */
type MemoRow = { id?: string; at?: number; text: string; checked?: boolean };
type Memo = MemoRow[];
type Tab = 'summary' | 'transcript';
type Panel = { phase: 'idle' | 'starting' | 'recording' | 'stopping'; summary: 'idle' | 'working' | 'error'; summaryError: string | null; summaryUntil?: number;
  error: { code: string; percent?: number } | null; system: 'on' | 'lost' | 'off'; level: number; speaking: { mic: boolean; system: boolean }; limit: 'session' | 'daily' | null; startedAt: number | null;
  splitting: 'all' | 'mic' | null; splitError: string | null; partials: { source: 'mic' | 'system'; utt: number; at: number; text: string }[];
  live: Row[] };

// i18n-dynamic: ui:workspacePages.notetaker.
const FORMATS = ['auto', 'team', 'standup', 'sales', 'custom'] as const;
const LANGUAGES = ['ja', 'en', 'zh', 'ko', 'es', 'fr', 'de'] as const;
const SPLIT_CHOICES = ['them', 'all'] as const;
const NO_PANEL: Panel = { phase: 'idle', summary: 'idle', summaryError: null, error: null, system: 'off', level: 0, speaking: { mic: false, system: false }, limit: null, startedAt: null,
  splitting: null, splitError: null, partials: [], live: [] };

const token = () => new URL(location.href).searchParams.get('token') ?? '';
const uiLanguage = () => lang;
const ERRORS = new Set(['denied', 'no-device', 'busy', 'unavailable', 'daily-limit', 'not_plus', 'account_disabled', 'start', 'stt', 'stt-downloading', 'stt-unavailable', 'capture-stopped', 'lost']);

function speakerText(transcript: Transcript, key: string) {
  const label = speakerLabel(transcript, key);
  if (label.kind === 'name') return label.name;
  if (label.kind === 'me') return t('workspacePages.notetaker.me');
  if (label.kind === 'room') return t('workspacePages.notetaker.room', { n: label.n });
  return label.n ? t('workspacePages.notetaker.themN', { n: label.n }) : t('workspacePages.notetaker.them');
}

/** Typing is kept in a local copy until the saved value catches up (an edit round-trips through the page store). */
function useDraft<T>(value: T) {
  const [draft, setDraft] = useState<T | null>(null);
  useEffect(() => { if (draft !== null && JSON.stringify(draft) === JSON.stringify(value)) setDraft(null); }, [draft, value]);
  return [draft ?? value, setDraft] as const;
}

/** メモの行の名前（前のメモには id が無いので、並びの番号で呼ぶ。根拠には指されない） */
const memoKey = (row: MemoRow, index: number) => row.id ?? `memo-${index}`;
const newMemoId = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** 時刻の無いメモ（録る前に書いたもの）を先に、ほかは発言と時刻の順に混ぜる（同じ時刻なら発言が先） */
function mergedRows(rows: Row[], memo: Memo) {
  const memos = memo.map((row, index) => ({ kind: 'memo' as const, row, index, key: memoKey(row, index) }));
  const timed = [...rows.map(row => ({ kind: 'row' as const, row, at: row.at })),
    ...memos.filter(entry => Number.isFinite(entry.row.at)).map(entry => ({ ...entry, at: entry.row.at as number }))]
    .sort((a, b) => a.at - b.at || Number(a.kind === 'memo') - Number(b.kind === 'memo'));
  return [...memos.filter(entry => !Number.isFinite(entry.row.at)), ...timed];
}

/** ページの行に、まだページへ書いていない届いたての行（live）を時刻の順に足す。同じ id は attrs の方を残す */
function withLive(rows: Row[], live: Row[]) {
  if (!live.length) return rows;
  const have = new Set(rows.map(row => row.id));
  const extra = live.filter(row => !have.has(row.id));
  return extra.length ? [...rows, ...extra].sort((x, y) => x.at - y.at) : rows;
}

/** ページを巻き取っている箱（ブロックの外。見つからなければ文書そのもの） */
function scrollerOf(node: HTMLElement) {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (overflowY === 'auto' || overflowY === 'scroll') return el;
  }
  return document.scrollingElement as HTMLElement;
}
const viewBottom = (scroller: HTMLElement) => scroller === document.scrollingElement ? innerHeight : scroller.getBoundingClientRect().bottom;

/** ブロックの場所（声の特徴のファイルに書き添え、録った PC の整理が「まだ指されているか」を確かめる先。controller.mjs） */
export type NotetakerOwner = { place: 'pc' | 'plus'; page: string; block: string; tenant?: string };

export function Notetaker({ attrs, write, owner }: { attrs: Attrs; write?: (patch: Record<string, unknown>, key?: string) => void; owner?: NotetakerOwner | null }) {
  const a = attrs as Attrs & { title?: string; memo?: Memo; transcript?: Transcript; summary?: Summary; format?: string; formatNote?: string;
    startedAt?: string; durationMs?: number; language?: string; split?: string; voices?: { ref?: string } | null;
    origin?: { kind: 'call'; thread: string; call?: string; channel?: string; host?: string; name?: string; dm?: boolean } };
  const readOnly = !write;
  // 終わったチャンネルの通話から写したブロック（core/call/pages.mjs）。録らず、「要約を作る」とスレッドへの道だけ出す。話し手は投稿した人で、名前は付け直さない
  const call = a.origin?.kind === 'call' ? a.origin : null;
  const sourceName = call?.dm ? call.name ?? '' : `# ${call?.name ?? ''}`;
  const latest = useRef({ attrs: a, write, owner });
  latest.current = { attrs: a, write, owner };
  const [panel, setPanel] = useState<Panel>(NO_PANEL);
  const controller = useRef<ReturnType<typeof createNotetaker> | null>(null);
  const [tab, setTab] = useState<Tab>(INITIAL_TAB);
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [menu, setMenu] = useState<{ anchor: OverlayAnchor; opener: HTMLElement } | null>(null);
  const [rename, setRename] = useState<{ key: string; anchor: OverlayAnchor; opener: HTMLElement } | null>(null);
  const [mark, setMark] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const [title, setTitle] = useDraft(a.title ?? '');
  const [memo, setMemo] = useDraft<Memo>(a.memo ?? []);
  const panelId = useId();
  const lines = useRef(new Map<string, HTMLElement>());
  const [jump, setJump] = useState<string>();
  // メモの欄: 書いている字と、最初の 1 字を書いた時刻（Enter でその時刻の所に置く）
  const [draft, setDraft] = useState('');
  const [pin, setPin] = useState<number | null>(null);
  const [flash, setFlash] = useState<string>();
  const [composerFocus, setComposerFocus] = useState(false);
  const [wantComposer, setWantComposer] = useState(false);
  const [following, setFollowing] = useState(true);
  const [stuck, setStuck] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const txRef = useRef<HTMLDivElement>(null);
  const cmpRef = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLInputElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const follow = useRef(true);
  const writing = useRef(false);
  writing.current = composerFocus || draft !== '';
  useEffect(() => {
    if (jump === undefined || tab !== 'transcript') return;
    lines.current.get(jump)?.scrollIntoView({ block: 'center' });
    setJump(undefined);
  }, [jump, tab]);

  useEffect(() => {
    const own = createNotetaker({
      attrs: () => latest.current.attrs as Record<string, unknown>,
      write: (patch, key) => latest.current.write?.(patch, key),
      token: token(),
      nameOf: (record: object, key: string) => speakerText(record as Transcript, key),
      uiLanguage,
      onState: next => setPanel(next as Panel),
      owner: () => latest.current.owner ?? null,
    });
    controller.current = own;
    return () => { controller.current = null; void own.dispose(); };
  }, []);
  useEffect(() => {
    if (panel.phase !== 'recording') return;
    const timer = setInterval(() => setNow(Date.now()), 500); // wait: 録音中の時計の表示を進める間隔（出来事ではなく時間そのものを見せる）
    return () => clearInterval(timer);
  }, [panel.phase]);
  const summarizing = panel.summary === 'working' || panel.splitting === 'all';
  // 止めて要約を作り始めても、メモを書いている途中なら文字起こしのまま（書いている欄を消さない）
  useEffect(() => { if (summarizing && !writing.current) setTab('summary'); }, [summarizing]);

  const transcript = a.transcript;
  const rows = transcript?.rows ?? [];
  // 届いた確定の行は、ページへ書く（15 秒・20 行ごと）のを待たずに出す。同じ id が attrs にあれば attrs の方（名前の付け直しなど）を使う
  const shown = withLive(rows, panel.live);
  const shownRecord = shown === rows ? transcript : { ...(transcript ?? {}), rows: shown };
  // attrs に載った行は controller の live から外す（attrs が追いついた後。長い会議で live が伸び続けない）
  useEffect(() => { controller.current?.settle(); }, [transcript]);
  const split = splitOf(a) as (typeof SPLIT_CHOICES)[number];
  const recording = panel.phase === 'recording';
  // 止めた直後に分けている間（summarizing）は、要約もまだ（要約の場所取りを出す）
  const busy = panel.phase !== 'idle' || summarizing || panel.splitting !== null;
  const elapsed = (a.durationMs ?? 0) + (recording && panel.startedAt ? Math.max(0, now - panel.startedAt) : 0);
  const reason = systemAudioReason();
  const base = 'workspacePages.notetaker.';
  const showComposer = !readOnly && tab === 'transcript';

  function writeMemo(next: Memo) { setMemo(next); write?.({ memo: next }, 'notetaker:memo'); }
  function editSummary(change: (summary: Summary) => Summary) {
    if (a.summary) write?.({ summary: change(a.summary) }, 'notetaker:summary-edit');
  }

  /** 今の時刻（録り始めから）。録っていない間は録り終えた所。何も録っていなければ時刻は付けない */
  function memoTime() {
    const at = (a.durationMs ?? 0) + (recording && panel.startedAt ? Math.max(0, Date.now() - panel.startedAt) : 0);
    return recording || rows.length ? at : null;
  }

  /** 新しい行が届く前に、いちばん新しい行が見えていたか（見えていれば届いた行まで送る）と、欄が画面の下に留まっているか */
  function measure() {
    const tx = txRef.current;
    const cmp = cmpRef.current;
    if (!tx || !root.current) return;
    const scroller = scrollerOf(root.current);
    const last = tx.lastElementChild;
    const limit = Math.min(viewBottom(scroller), cmp ? cmp.getBoundingClientRect().top : Infinity);
    const next = !last || last.getBoundingClientRect().bottom <= limit + 2;
    follow.current = next;
    setFollowing(next);
    setStuck(Boolean(cmp && body.current && body.current.getBoundingClientRect().bottom - cmp.getBoundingClientRect().bottom > 1));
  }
  /** いちばん新しい行が欄の上に見えるまで送る */
  function toLatest(behavior: ScrollBehavior) {
    const last = txRef.current?.lastElementChild;
    if (!last || !root.current) return;
    const scroller = scrollerOf(root.current);
    const limit = Math.min(viewBottom(scroller), cmpRef.current ? cmpRef.current.getBoundingClientRect().top : Infinity);
    const delta = last.getBoundingClientRect().bottom - limit;
    if (delta > 0) scroller.scrollBy({ top: delta, behavior });
  }
  // listener は付けたままにして、呼ぶたびに今の描画の measure を使う（毎秒の描画で付け外ししない）
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useEffect(() => {
    if (tab !== 'transcript') return;
    const onChange = () => measureRef.current();
    document.addEventListener('scroll', onChange, true);
    addEventListener('resize', onChange);
    // 行が増える・欄の高さが変わるなど、送らずに形だけ変わったときも測り直す
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onChange) : null;
    if (body.current) observer?.observe(body.current);
    onChange();
    return () => { document.removeEventListener('scroll', onChange, true); removeEventListener('resize', onChange); observer?.disconnect(); };
  }, [tab, recording]);
  const partialText = panel.partials.map(row => row.text).join('\n');
  // 新しい行が届いたら、いちばん新しい行を見ていたときだけ送る（上を読んでいる間は動かさない。欄と書いている字は動かない）
  useLayoutEffect(() => {
    if (tab === 'transcript' && recording && follow.current) toLatest('auto');
  }, [shown.length, partialText, memo.length, tab, recording]);

  // Alt+M（Mac は ⌥M）でメモの欄へ。録っている間はページのどこからでも、ほかはこのブロックの中にいるときだけ
  useEffect(() => {
    if (readOnly) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.code !== 'KeyM' || isComposingKey(event)) return;
      if (!recording && !root.current?.contains(document.activeElement)) return;
      event.preventDefault();
      setTab('transcript');
      setWantComposer(true);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [readOnly, recording]);
  useEffect(() => {
    if (!wantComposer || !composer.current) return;
    composer.current.focus();
    cmpRef.current?.scrollIntoView({ block: 'nearest' });
    setWantComposer(false);
  }, [wantComposer, tab]);

  function problem() {
    const code = panel.error?.code;
    if (code) {
      const known = ERRORS.has(code) ? code : 'start';
      const percent = panel.error?.percent ?? 0;
      return { title: t(`${base}error.${known}.title`, { percent }), detail: t(`${base}error.${known}.detail`) };
    }
    if (panel.limit) return { title: t(`${base}limit.${panel.limit}`), detail: '' };
    if (recording && panel.system === 'lost') return { title: t(`${base}systemLost`), detail: t(`${base}systemLostDetail`) };
    if (panel.splitError) {
      const which = panel.splitError === 'elsewhere' ? 'elsewhere' : 'detail';
      return { title: t(`${base}splitError.title`), detail: t(`${base}splitError.${which}`) };
    }
    if (!call && !readOnly && !busy && reason && !rows.length) return { title: t(`${base}micOnly`), detail: t(`${base}micOnlyWhy.${reason}`) };
    return null;
  }
  const note = problem();

  function menuItems(): MenuItem[] {
    const format = a.format ?? 'auto';
    const language = a.language ?? 'auto';
    const lang = uiLanguage();
    const picks = <T extends string>(key: 'format' | 'language', values: readonly T[], current: string, label: (value: T) => string): MenuItem[] =>
      values.map(value => ({ label: label(value), radio: true, checked: value === current, onClick: () => write?.({ [key]: value === 'auto' ? null : value }, `notetaker:${key}`) }));
    const choice = summaryChoice();
    const modelItem: MenuItem = { dialog: true, label: t(base + 'summaryModel'),
      hint: choice ? choice.label || choice.model || t('chat.model.default') : t('composer.autoPick.chip'),
      onClick: () => setPicker(menu!.opener) };
    const formatItem: MenuItem = { label: t(`${base}format`), hint: t(`${base}formats.${format}`), sub: (): MenuItem[] => [
      ...picks('format', FORMATS, format, value => t(`${base}formats.${value}`)),
      ...(format === 'custom' ? [{ input: { placeholder: t(`${base}formatNote`), value: a.formatNote ?? '', onCommit: (value: string) => write?.({ formatNote: value }, 'notetaker:format-note') } }] : []),
    ] };
    // 通話から写したブロック: 言語・話者の分け方・消す は出さない（行はスレッドの投稿に合わせ直されるので、消しても戻る）
    if (call) return [
      ...(rows.length && !busy ? [{ label: a.summary ? t(`${base}regenerate`) : t(`${base}call.summarize`), onClick: () => void controller.current?.summarize() }] : []),
      formatItem, modelItem,
      { label: t(`${base}call.openThread`), onClick: openThread },
    ];
    return [
      ...(rows.length && !busy ? [{ label: t(`${base}regenerate`), onClick: () => void controller.current?.summarize() }] : []),
      formatItem, modelItem,
      { label: t(`${base}language`), hint: language === 'auto' ? t(`${base}languageAuto`) : languageName(language, lang),
        sub: (): MenuItem[] => picks('language', ['auto', ...LANGUAGES] as const, language, value => value === 'auto' ? t(`${base}languageAuto`) : languageName(value, lang)) },
      ...(!busy ? [{ label: t(`${base}split`), hint: t(`${base}splits.${split}`), sub: (): MenuItem[] => SPLIT_CHOICES.map(value => ({
        label: t(`${base}splits.${value}`), note: t(`${base}splitNotes.${value}`), radio: true, checked: value === split,
        onClick: () => void controller.current?.resplit(value) })) }] : []),
      ...(rows.length && !busy ? [{ sep: true } as MenuItem, { label: t(`${base}clear`), danger: true, sub: (): MenuItem[] => [
        { label: t(`${base}clearConfirm`), danger: true, onClick: clear }] }] : []),
    ];
  }

  /** 文字起こしを消す。声の特徴（録った PC に置いた数）は、どのブロックにも指されなくなったのを整理が見て消す（⑫。core/voice/notes-voices.mjs） */
  function clear() {
    write?.(clearedRecording(), 'notetaker:clear');
  }

  function renameItems(key: string): MenuItem[] {
    const self = selfKey(transcript) === key;
    const named = Boolean(transcript?.speakers?.[key]?.name);
    // マイクの行だけの人（同席）は、マイクにいちばん大きく入った人を「自分」にしたのが違っていたら選び直せる（⑪）
    const room = rows.some(row => row.speaker === key) && rows.every(row => row.speaker !== key || row.source === 'mic');
    return [
      { input: { placeholder: t(`${base}speakerName`), value: named ? speakerText(transcript!, key) : '', onCommit: value => write?.({ transcript: renameSpeaker(transcript, key, value) }, 'notetaker:speaker') } },
      ...(!self ? [room
        ? { label: t(`${base}me`), note: t(`${base}setSelfNote`), onClick: () => write?.({ transcript: setSelf(transcript, key) }, 'notetaker:speaker') }
        : { label: t(`${base}setSelf`), onClick: () => write?.({ transcript: setSelf(transcript, key) }, 'notetaker:speaker') }] : []),
      ...(named ? [{ label: t(`${base}resetName`), onClick: () => write?.({ transcript: renameSpeaker(transcript, key, '') }, 'notetaker:speaker') }] : []),
    ];
  }

  /** 通話のスレッドを開く（チャンネルの画面が受ける。web/call/pages.mjs の OPEN_THREAD_EVENT） */
  function openThread() {
    if (call) dispatchEvent(new CustomEvent('pleiad:open-call-thread', { detail: { call: call.call, channel: call.channel, thread: call.thread, host: call.host } }));
  }

  const speakerButton = (key: string) => {
    const text = speakerText((shownRecord ?? { rows: [] }) as Transcript, key);
    // 通話の行の話し手は投稿した人（付け直さない）。bot は顔と名前
    if (call) return <span className="nt-who">{transcript?.speakers?.[key]?.kind === 'bot' && <BotFace bot={null} className="nt-bot" variant={16} decorative />}{text}</span>;
    return readOnly ? <span className="nt-who">{text}</span>
      : <Button className="nt-who" aria-haspopup="menu" aria-label={t(`${base}renameSpeaker`, { name: text })}
        onClick={event => setRename({ key, anchor: below(event.currentTarget), opener: event.currentTarget })}>{text}</Button>;
  };

  const showLine = (key: string) => { setTab('transcript'); setMark(key); setJump(key); };

  function citeButtons(item: Item) {
    // 発言は番号、メモはペンの印で指す（メモだけから書いた項目もある）
    return item.cites.flatMap(id => {
      const n = rows.findIndex(row => row.id === id) + 1;
      if (n > 0) return [<Button key={id} className="nt-cite" aria-label={t(`${base}cite`, { n })} onClick={() => showLine(id)}>{n}</Button>];
      if (!memo.some(row => row.id === id)) return [];
      return [<Button key={id} className="nt-cite nt-pen" aria-label={t(`${base}citeMemo`)} title={t(`${base}citeMemo`)} onClick={() => showLine(id)}><Icon name="pen" /></Button>];
    });
  }

  /** 要約のタブの先頭の「メモ」の節（時刻を押すと文字起こしのその行へ） */
  function memoSection() {
    const list = mergedRows([], memo).flatMap(entry => entry.kind === 'memo' && entry.row.text.trim() ? [entry] : []);
    if (!list.length) return null;
    return <section className="nt-msec">
      <h4>{t(`${base}memo`)}</h4>
      <ul className="nt-mlist">{list.map(entry => <li key={entry.key}>
        {Number.isFinite(entry.row.at)
          ? <Button className="nt-at" onClick={() => showLine(entry.key)}>{clock(entry.row.at as number)}</Button>
          : <span className="nt-at" />}
        <span className="nt-text">{entry.row.text}</span>
      </li>)}</ul>
    </section>;
  }

  function timeOf(at?: number) {
    return at ? new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  }

  function summaryBody() {
    // 要約は話者を分けるのを待たずに作る。できたら、分けている・送るかを聞いている間も出す（担当は分け終わった後に付け替わる）
    if (panel.summary === 'working' || (summarizing && !a.summary)) return <div className="nt-skel" role="status" aria-label={t(`${base}summaryWorking`)}>{[40, 90, 75, 60, 85].map((w, i) => <span key={i} style={{ width: `${w}%` }} />)}</div>;
    if (panel.summary === 'error') {
      const code = panel.summaryError ?? 'upstream';
      const known = ['short', 'empty', 'limited', 'unavailable', 'parse', 'limit'].includes(code) ? code : 'upstream';
      const retry = known === 'parse' || known === 'upstream';
      return <div className="nt-pane-note"><b>{t(base + 'summaryError.' + known + '.title')}</b>
        {(known !== 'limited' || panel.summaryUntil) && <span>{t(base + 'summaryError.' + known + '.detail', { time: timeOf(panel.summaryUntil) })}</span>}
        {!readOnly && <div className="nt-acts">
          {retry && <Button className="btn btn-quiet" onClick={() => void controller.current?.summarize()}>{t(base + 'retry')}</Button>}
          {(retry || known === 'limited') && <Button className="btn btn-quiet" onClick={e => setPicker(e.currentTarget)}>{t(base + 'changeModel')}</Button>}
          {known === 'unavailable' && <Button className="btn btn-quiet" onClick={() => void summaryComposer.settingsConnection.openSettings('connections')}>{t(base + 'connections')}</Button>}
        </div>}</div>;
    }
    if (!a.summary && call) return <p className="nt-empty">{t(`${base}call.summaryEmpty`)}</p>;
    if (!a.summary) return <p className="nt-empty">{recording || panel.phase === 'stopping' ? t(`${base}summaryAfter`) : t(`${base}summaryEmpty`)}</p>;
    const names = { decisions: t(`${base}decisions`), todos: t(`${base}todos`), topics: t(`${base}topics`) };
    const { agent, model, fallback } = a.summary;
    return <>{a.summary.sections.filter(section => section.items.length).map(section => <section key={section.kind}>
      <h4>{names[section.kind]}</h4>
      <ul className={section.kind === 'todos' ? 'nt-todo' : undefined}>{section.items.map((item, index) => <li key={index}>
        {section.kind === 'todos' && <Checkbox checked={!!item.done} disabled={readOnly} aria-label={item.text}
          onChange={event => editSummary(summary => ({ ...summary, sections: summary.sections.map(other => other === section
            ? { ...other, items: other.items.map(entry => entry === item ? { ...entry, done: event.target.checked } : entry) } : other) }))} />}
        <span className="nt-text">{item.owner && transcript && <>{speakerButton(item.owner)}{' '}</>}{item.text}{citeButtons(item)}</span>
      </li>)}</ul>
    </section>)}
      {model && <p className="nt-by"><span className="row-be" aria-hidden="true">◇</span><span>{agent && agent + ' · '}{model}</span>
        {fallback && <span>{t(base + (fallback.limited ? fallback.until ? 'heldUntil' : 'held' : 'unusable'),
          { agent: fallback.agent, time: timeOf(fallback.until) })}</span>}</p>}
    </>;
  }

  function summaryPane() {
    return <div className="nt-sum">{memoSection()}{summaryBody()}</div>;
  }

  function editMemo(index: number, change: (row: MemoRow) => MemoRow | null) {
    writeMemo(memo.flatMap((row, i) => i !== index ? [row] : (next => next ? [next] : [])(change(row))));
  }

  function memoLine(row: MemoRow, index: number, key: string) {
    return <div className="nt-ln nt-mm" key={key} data-mark={mark === key || undefined} data-hit={flash === key || undefined} data-done={row.checked || undefined}
      ref={node => { if (node) lines.current.set(key, node); else lines.current.delete(key); }}
      onAnimationEnd={() => { if (flash === key) setFlash(undefined); }}>
      <span className="nt-ts">{Number.isFinite(row.at) ? clock(row.at as number) : ''}</span>
      <span className="nt-mw">{row.checked !== undefined
        ? <Checkbox checked={row.checked} disabled={readOnly} aria-label={t(`${base}memoDone`)} onChange={event => editMemo(index, other => ({ ...other, checked: event.target.checked }))} />
        : <Icon name="pen" />}<span className="nt-lb">{t(`${base}memo`)}</span></span>
      {readOnly ? <span className="nt-text">{row.text}</span>
        : <TextArea className="nt-text nt-mt" rows={1} value={row.text} spellCheck={false} aria-label={t(`${base}memo`)}
          onChange={event => editMemo(index, other => ({ ...other, text: event.target.value }))}
          onKeyDown={event => {
            if (isComposingKey(event.nativeEvent)) return;
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.blur(); }
            else if (event.key === 'Backspace' && !row.text) { event.preventDefault(); editMemo(index, () => null); composer.current?.focus(); }
          }}
          onBlur={event => { if (!event.currentTarget.value.trim()) editMemo(index, () => null); }} />}
      {!readOnly && <Button className="nt-del" aria-label={t(`${base}memoDelete`)} title={t(`${base}memoDelete`)}
        onClick={() => editMemo(index, () => null)}><Icon name="close" /></Button>}
    </div>;
  }

  function placeMemo() {
    const text = draft.trim();
    if (!text) return;
    const id = newMemoId();
    writeMemo([...memo, { id, ...(pin !== null ? { at: pin } : {}), text }]);
    setDraft('');
    setPin(null);
    setFlash(id);
  }

  function composerRow() {
    const key = isMac() ? '⌥M' : 'Alt+M';
    return <div className="nt-cmp" ref={cmpRef} data-stuck={(recording && stuck) || undefined}>
      <div className="nt-field" onClick={event => { if (event.target === event.currentTarget) composer.current?.focus(); }}>
        <span className="nt-ts">{pin !== null ? clock(pin) : ''}</span>
        <span className="nt-mw"><Icon name="pen" /><span className="nt-lb">{t(`${base}memo`)}</span></span>
        <Input ref={composer} className="nt-in" value={draft} placeholder={t(`${base}memoPlaceholder`)} aria-label={t(`${base}memoPlaceholder`)}
          title={t(`${base}memoShortcut`, { key })} aria-keyshortcuts="Alt+M" spellCheck={false}
          onFocus={event => { setComposerFocus(true); if (event.relatedTarget instanceof HTMLElement && !event.relatedTarget.closest('.nt-cmp')) returnTo.current = event.relatedTarget; }}
          onBlur={() => setComposerFocus(false)}
          onChange={event => {
            const text = event.target.value;
            setDraft(text);
            if (!text) setPin(null);
            else if (pin === null) setPin(memoTime());
          }}
          onKeyDown={event => {
            if (isComposingKey(event.nativeEvent)) return;
            if (event.key === 'Enter') { event.preventDefault(); placeMemo(); }
            else if (event.key === 'Escape') {
              event.preventDefault();
              event.currentTarget.blur();
              if (returnTo.current?.isConnected) returnTo.current.focus();
            }
          }} />
        {recording && !following && <Button className="nt-latest" aria-label={t(`${base}latest`)} title={t(`${base}latest`)}
          onClick={() => { follow.current = true; setFollowing(true); toLatest(reducedMotion() ? 'auto' : 'smooth'); }}><Icon name="arrowDown" /></Button>}
      </div>
    </div>;
  }

  function transcriptPane() {
    // 聞き取りの待ち（まだ 1 行も届いていない間）は字を出さず、場所取りの明暗で表す。言葉は読み上げにだけ残す（design-system §2.8）
    const partials = panel.partials;
    const record = shownRecord ?? { rows: [] };
    const items = mergedRows(shown, memo);
    let lead = null;
    if (!shown.length && !partials.length) lead = recording || panel.phase === 'stopping'
      ? <div className="nt-skel nt-skel-flat" role="status" aria-label={t(`${base}listening`)}>{[70, 90, 55].map((w, i) => <span key={i} style={{ width: `${w}%` }} />)}</div>
      : memo.length ? null : <p className="nt-empty">{t(`${base}transcriptEmpty`)}</p>;
    const speakers = speakerKeys(record);
    // マイクの行を分け直している間は、その行の話し手を場所取りの明暗にする（字は出さない。design-system §2.8）
    const resplitting = panel.splitting === 'mic';
    return <>
      {lead}
      {items.length + partials.length > 0 && <div className="nt-tx" ref={txRef} data-who={speakers.length > 0 || undefined}>{items.map(entry => entry.kind === 'memo'
        ? memoLine(entry.row, entry.index, entry.key)
        : <div className="nt-ln" key={entry.row.id}
          ref={node => { if (node) lines.current.set(entry.row.id, node); else lines.current.delete(entry.row.id); }} data-mark={mark === entry.row.id || undefined}>
          <span className="nt-ts">{clock(entry.row.at)}</span>
          {resplitting && entry.row.source === 'mic' ? <span className="nt-who nt-skel nt-skel-flat nt-who-skel" aria-hidden="true"><span /></span> : speakerButton(entry.row.speaker)}
          <span className="nt-text">{entry.row.text}</span>
        </div>)}
        {/* 話している途中の文字。確定の行と同じ並び・形で薄く出し、確定の行が来たらその場で置き換わる（ページには保存しない） */}
        {partials.map(row => <div className="nt-ln" key={`partial-${row.source}`} data-partial="" aria-live="off">
          <span className="nt-ts">{clock(row.at)}</span>
          <span className="nt-who">{speakerText(record, defaultSpeaker(row.source))}</span>
          <span className="nt-text">{row.text}</span>
        </div>)}
        {recording && !partials.length && (panel.speaking.mic || panel.speaking.system) && <div className="nt-ln" aria-hidden="true"><span className="nt-ts" /><span className="nt-band" /></div>}
      </div>}
      {showComposer && composerRow()}
    </>;
  }

  const spin = <svg className="nt-spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 1-9 9" /></svg>;
  const tabs = [
    { id: 'transcript', label: <>{panel.splitting === 'mic' && <svg className="nt-spin" viewBox="0 0 24 24" role="status" aria-label={t(`${base}splitting`)}><path d="M12 3a9 9 0 1 1-9 9" /></svg>}{t(`${base}tabs.transcript`)}</> },
    { id: 'summary', label: <>{summarizing && spin}{t(`${base}tabs.summary`)}</> },
  ];
  const when = a.startedAt ? new Date(a.startedAt).toLocaleString(uiLanguage(), { dateStyle: 'medium', timeStyle: 'short' }) : '';

  return <div className="wp-notetaker" data-phase={panel.phase} ref={root}>
    <div className="nt-head">
      <Input className="nt-title" value={title} readOnly={readOnly} placeholder={t(`${base}titlePlaceholder`)} aria-label={t(`${base}titleLabel`)}
        onChange={event => { setTitle(event.target.value); write?.({ title: event.target.value }, 'notetaker:title'); }} />
      {call ? <span className="nt-sub">
        <Button className="btn nt-src" aria-label={t(`${base}call.thread`, { name: sourceName })} title={t(`${base}call.openThread`)}
          onClick={openThread}><Icon name="phone" />{sourceName}</Button>
        {when && <span className="nt-when">{when}{elapsed > 0 ? ` · ${clock(elapsed)}` : ''} · {t(`${base}call.made`)}</span>}
      </span> : when && <span className="nt-when">{when}{!recording && elapsed > 0 ? ` · ${clock(elapsed)}` : ''}</span>}
    </div>
    <div className="nt-bar">
      <Tabs label={t(`${base}tabsLabel`)} items={tabs} selected={tab} onSelect={id => setTab(id as Tab)} panelId={panelId} className="nt-tabs" tabClassName="nt-tab" />
      {!readOnly && <div className="nt-ctl">
        {call ? !a.summary && <Button className="btn btn-primary nt-start" disabled={busy || !rows.length} onClick={() => void controller.current?.summarize()}>
          {summarizing ? spin : <Icon name="list" />}{t(`${base}call.summarize`)}
        </Button> : recording ? <>
          <span className="nt-rec" role="status" aria-label={t(`${base}recording`)}
            style={{ '--lvl': panel.level } as React.CSSProperties}><span className="nt-dot" aria-hidden="true"><span className="nt-fill" /><Icon name="mic" /></span><span className="nt-tm">{clock(elapsed)}</span></span>
          <Button className="btn btn-quiet nt-stop" onClick={() => void controller.current?.stop()}><Icon name="stop" />{t(`${base}stop`)}</Button>
        </> : <Button className="btn btn-primary nt-start" disabled={busy} onClick={() => void controller.current?.start()}>
          {panel.phase === 'starting' || panel.phase === 'stopping'
            // 準備・停止の待ちは字を出さず、弧の印で表す（ボタンの字は変えない）。言葉は読み上げにだけ残す（design-system §2.8）
            ? <svg className="nt-spin" viewBox="0 0 24 24" role="status" aria-label={t(`${base}${panel.phase}`)}><path d="M12 3a9 9 0 1 1-9 9" /></svg>
            : <Icon name="mic" />}{rows.length ? t(`${base}resume`) : t(`${base}start`)}
        </Button>}
        <Button className="btn wp-icon-button" aria-label={t(`${base}menu`)} aria-haspopup="menu" disabled={recording}
          onClick={event => setMenu({ anchor: below(event.currentTarget), opener: event.currentTarget })}><Icon name="more" /></Button>
      </div>}
    </div>
    {note && <div className="nt-alert" role={panel.error ? 'alert' : 'status'}><div className="nt-msg"><b>{note.title}</b>{note.detail && <span>{note.detail}</span>}</div></div>}
    <TabPanel id={panelId} className="nt-body" aria-label={t(`${base}tabs.${tab}`)} tabIndex={0} ref={body}>
      {tab === 'summary' ? summaryPane() : transcriptPane()}
    </TabPanel>
    {picker && <SummaryPicker opener={picker} close={() => setPicker(null)} />}
    {menu && <Menu label={t(`${base}menu`)} anchor={menu.anchor} opener={menu.opener} onClose={() => setMenu(null)} items={menuItems()} />}
    {rename && transcript && <Menu label={t(`${base}renameSpeaker`, { name: speakerText(transcript, rename.key) })} anchor={rename.anchor} opener={rename.opener}
      onClose={() => setRename(null)} items={renameItems(rename.key)} />}
  </div>;
}
