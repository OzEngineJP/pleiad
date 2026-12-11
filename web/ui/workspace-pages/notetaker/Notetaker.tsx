import { useEffect, useId, useRef, useState } from 'react';
import { lang, languageName, t } from '../../../i18n.mjs';
import { Checkbox } from '../../components/Checkbox';
import { Button, Input } from '../../components/Controls';
import { Menu, type MenuItem } from '../../components/Menu';
import type { OverlayAnchor } from '../../components/Popover';
import { TabPanel, Tabs } from '../../components/Tabs';
import { clearedRecording, clock, defaultSpeaker, renameSpeaker, selfKey, setSelf, speakerKeys, speakerLabel } from '../../../../core/notetaker/record.mjs';
import { Icon } from '../Icon';
import type { Block } from '../model';
import { below } from '../tree/PageMenu';
import { createNotetaker, INITIAL_TAB, splitOf } from './controller.mjs';
import { systemAudioReason } from './recorder.mjs';
import './notetaker.css';

type Attrs = NonNullable<Block['attrs']>;
type Row = { id: string; at: number; end: number; source: string; speaker: string; text: string };
type Transcript = { rows: Row[]; speakers?: Record<string, { name?: string }>; me?: string };
type Item = { text: string; done?: boolean; owner?: string; cites: string[] };
type Summary = { sections: { kind: 'decisions' | 'todos' | 'topics'; items: Item[] }[] };
type Memo = { text: string; checked?: boolean }[];
type Tab = 'summary' | 'memo' | 'transcript';
type Panel = { phase: 'idle' | 'starting' | 'recording' | 'stopping'; summary: 'idle' | 'working' | 'error'; summaryError: string | null;
  error: { code: string } | null; system: 'on' | 'lost' | 'off'; level: number; speaking: { mic: boolean; system: boolean }; limit: 'session' | 'daily' | null; startedAt: number | null;
  splitting: 'all' | 'mic' | null; consent: boolean; splitError: string | null; partials: { source: 'mic' | 'system'; utt: number; at: number; text: string }[] };

// i18n-dynamic: ui:workspacePages.notetaker.
const FORMATS = ['auto', 'team', 'standup', 'sales', 'custom'] as const;
const LANGUAGES = ['ja', 'en', 'zh', 'ko', 'es', 'fr', 'de'] as const;
const SPLIT_CHOICES = ['them', 'all'] as const;
const NO_PANEL: Panel = { phase: 'idle', summary: 'idle', summaryError: null, error: null, system: 'off', level: 0, speaking: { mic: false, system: false }, limit: null, startedAt: null,
  splitting: null, consent: false, splitError: null, partials: [] };

const token = () => new URL(location.href).searchParams.get('token') ?? '';
const uiLanguage = () => lang;
const ERRORS = new Set(['denied', 'no-device', 'busy', 'unavailable', 'no-key', 'daily-limit', 'credit_exhausted', 'not_plus', 'account_disabled', 'start', 'stt', 'stt-busy', 'lost']);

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

/** ブロックの場所（声の特徴のファイルに書き添え、録った PC の整理が「まだ指されているか」を確かめる先。controller.mjs） */
export type NotetakerOwner = { place: 'pc' | 'plus'; page: string; block: string; tenant?: string };

export function Notetaker({ attrs, write, owner }: { attrs: Attrs; write?: (patch: Record<string, unknown>, key?: string) => void; owner?: NotetakerOwner | null }) {
  const a = attrs as Attrs & { title?: string; memo?: Memo; transcript?: Transcript; summary?: Summary; format?: string; formatNote?: string;
    startedAt?: string; durationMs?: number; language?: string; split?: string; voices?: { ref?: string } | null };
  const readOnly = !write;
  const latest = useRef({ attrs: a, write, owner });
  latest.current = { attrs: a, write, owner };
  const [panel, setPanel] = useState<Panel>(NO_PANEL);
  const controller = useRef<ReturnType<typeof createNotetaker> | null>(null);
  const [tab, setTab] = useState<Tab>(INITIAL_TAB);
  const [menu, setMenu] = useState<{ anchor: OverlayAnchor; opener: HTMLElement } | null>(null);
  const [rename, setRename] = useState<{ key: string; anchor: OverlayAnchor; opener: HTMLElement } | null>(null);
  const [mark, setMark] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const [title, setTitle] = useDraft(a.title ?? '');
  const [memo, setMemo] = useDraft<Memo>(a.memo ?? []);
  const panelId = useId();
  const memoRows = useRef(new Map<number, HTMLInputElement>());
  const [memoFocus, setMemoFocus] = useState<number>();
  const lines = useRef(new Map<string, HTMLElement>());
  const [jump, setJump] = useState<string>();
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
  const summarizing = panel.summary === 'working' || panel.splitting === 'all' || panel.consent;
  useEffect(() => { if (summarizing) setTab('summary'); }, [summarizing]);
  useEffect(() => {
    if (memoFocus === undefined) return;
    memoRows.current.get(memoFocus)?.focus();
    setMemoFocus(undefined);
  }, [memoFocus]);

  const transcript = a.transcript;
  const rows = transcript?.rows ?? [];
  const split = splitOf(a) as (typeof SPLIT_CHOICES)[number];
  const recording = panel.phase === 'recording';
  // 止めた直後に分けている間（summarizing）は、要約もまだ（要約の場所取りを出す）
  const busy = panel.phase !== 'idle' || summarizing || panel.splitting !== null;
  const elapsed = (a.durationMs ?? 0) + (recording && panel.startedAt ? Math.max(0, now - panel.startedAt) : 0);
  const reason = systemAudioReason();
  const base = 'workspacePages.notetaker.';

  function writeMemo(next: Memo) { setMemo(next); write?.({ memo: next }, 'notetaker:memo'); }
  function editSummary(change: (summary: Summary) => Summary) {
    if (a.summary) write?.({ summary: change(a.summary) }, 'notetaker:summary-edit');
  }

  function problem() {
    const code = panel.error?.code;
    if (code) return { title: t(`${base}error.${ERRORS.has(code) ? code : 'start'}.title`), detail: t(`${base}error.${ERRORS.has(code) ? code : 'start'}.detail`) };
    if (panel.limit) return { title: t(`${base}limit.${panel.limit}`), detail: '' };
    if (recording && panel.system === 'lost') return { title: t(`${base}systemLost`), detail: t(`${base}systemLostDetail`) };
    if (panel.splitError) {
      const which = panel.splitError === 'credit_exhausted' ? 'credit' : panel.splitError === 'elsewhere' ? 'elsewhere' : 'detail';
      return { title: t(`${base}splitError.title`), detail: t(`${base}splitError.${which}`) };
    }
    if (!readOnly && !busy && reason && !rows.length) return { title: t(`${base}micOnly`), detail: t(`${base}micOnlyWhy.${reason}`) };
    return null;
  }
  const note = problem();

  function menuItems(): MenuItem[] {
    const format = a.format ?? 'auto';
    const language = a.language ?? 'auto';
    const lang = uiLanguage();
    const picks = <T extends string>(key: 'format' | 'language', values: readonly T[], current: string, label: (value: T) => string): MenuItem[] =>
      values.map(value => ({ label: label(value), radio: true, checked: value === current, onClick: () => write?.({ [key]: value === 'auto' ? null : value }, `notetaker:${key}`) }));
    return [
      ...(rows.length && !busy ? [{ label: t(`${base}regenerate`), onClick: () => void controller.current?.summarize() }] : []),
      { label: t(`${base}format`), hint: t(`${base}formats.${format}`), sub: (): MenuItem[] => [
        ...picks('format', FORMATS, format, value => t(`${base}formats.${value}`)),
        ...(format === 'custom' ? [{ input: { placeholder: t(`${base}formatNote`), value: a.formatNote ?? '', onCommit: (value: string) => write?.({ formatNote: value }, 'notetaker:format-note') } }] : []),
      ] },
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

  const speakerButton = (key: string) => {
    const text = speakerText(transcript!, key);
    return readOnly ? <span className="nt-who">{text}</span>
      : <Button className="nt-who" aria-haspopup="menu" aria-label={t(`${base}renameSpeaker`, { name: text })}
        onClick={event => setRename({ key, anchor: below(event.currentTarget), opener: event.currentTarget })}>{text}</Button>;
  };

  function citeButtons(item: Item) {
    const known = item.cites.map(id => ({ id, n: rows.findIndex(row => row.id === id) + 1 })).filter(cite => cite.n > 0);
    return known.map(({ id, n }) => <Button key={id} className="nt-cite" aria-label={t(`${base}cite`, { n })}
      onClick={() => { setTab('transcript'); setMark(id); setJump(id); }}>{n}</Button>);
  }

  function summaryPane() {
    // 要約は話者を分けるのを待たずに作る。できたら、分けている・送るかを聞いている間も出す（担当は分け終わった後に付け替わる）
    if (panel.summary === 'working' || (summarizing && !a.summary)) return <div className="nt-skel" role="status" aria-label={t(`${base}summaryWorking`)}>{[40, 90, 75, 60, 85].map((w, i) => <span key={i} style={{ width: `${w}%` }} />)}</div>;
    if (panel.summary === 'error') {
      const code = panel.summaryError ?? 'upstream';
      const known = ['short', 'empty', 'plus', 'parse', 'limit'].includes(code) ? code : 'upstream';
      return <div className="nt-pane-note"><b>{t(`${base}summaryError.${known}.title`)}</b><span>{t(`${base}summaryError.${known}.detail`)}</span>
        {!readOnly && !['short', 'empty', 'plus', 'limit'].includes(known) && <Button className="btn btn-quiet" onClick={() => void controller.current?.summarize()}>{t(`${base}retry`)}</Button>}</div>;
    }
    if (!a.summary) return <p className="nt-empty">{recording || panel.phase === 'stopping' ? t(`${base}summaryAfter`) : t(`${base}summaryEmpty`)}</p>;
    const names = { decisions: t(`${base}decisions`), todos: t(`${base}todos`), topics: t(`${base}topics`) };
    return <div className="nt-sum">{a.summary.sections.filter(section => section.items.length).map(section => <section key={section.kind}>
      <h4>{names[section.kind]}</h4>
      <ul className={section.kind === 'todos' ? 'nt-todo' : undefined}>{section.items.map((item, index) => <li key={index}>
        {section.kind === 'todos' && <Checkbox checked={!!item.done} disabled={readOnly} aria-label={item.text}
          onChange={event => editSummary(summary => ({ ...summary, sections: summary.sections.map(other => other === section
            ? { ...other, items: other.items.map(entry => entry === item ? { ...entry, done: event.target.checked } : entry) } : other) }))} />}
        <span className="nt-text">{item.owner && transcript && <>{speakerButton(item.owner)}{' '}</>}{item.text}{citeButtons(item)}</span>
      </li>)}</ul>
    </section>)}</div>;
  }

  function memoPane() {
    const list = memo.length ? memo : readOnly ? [] : [{ text: '' }];
    if (readOnly && !list.length) return <p className="nt-empty">{t(`${base}memoEmpty`)}</p>;
    return <div className="nt-memo">{list.map((row, index) => <div className="nt-memo-row" key={index}>
      {row.checked !== undefined && <Checkbox checked={row.checked} disabled={readOnly} aria-label={t(`${base}memoDone`)}
        onChange={event => writeMemo(list.map((other, i) => i === index ? { ...other, checked: event.target.checked } : other))} />}
      <Input value={row.text} readOnly={readOnly} placeholder={index === 0 ? t(`${base}memoPlaceholder`) : undefined} aria-label={t(`${base}memoRow`, { n: index + 1 })}
        ref={node => { if (node) memoRows.current.set(index, node); else memoRows.current.delete(index); }}
        onChange={event => {
          const text = event.target.value;
          const check = row.checked === undefined && /^\[ ?\] /.test(text);
          writeMemo(list.map((other, i) => i === index ? check ? { text: text.replace(/^\[ ?\] /, ''), checked: false } : { ...other, text } : other));
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            writeMemo([...list.slice(0, index + 1), row.checked === undefined ? { text: '' } : { text: '', checked: false }, ...list.slice(index + 1)]);
            setMemoFocus(index + 1);
          } else if (event.key === 'Backspace' && !row.text && list.length > 1) {
            event.preventDefault();
            writeMemo(list.filter((_, i) => i !== index));
            setMemoFocus(Math.max(0, index - 1));
          }
        }} />
    </div>)}</div>;
  }

  function transcriptPane() {
    // 聞き取りの待ち（まだ 1 行も届いていない間）は字を出さず、場所取りの明暗で表す。言葉は読み上げにだけ残す（design-system §2.8）
    const partials = panel.partials;
    if ((!transcript || !rows.length) && !partials.length) return recording || panel.phase === 'stopping'
      ? <div className="nt-skel nt-skel-flat" role="status" aria-label={t(`${base}listening`)}>{[70, 90, 55].map((w, i) => <span key={i} style={{ width: `${w}%` }} />)}</div>
      : <p className="nt-empty">{t(`${base}transcriptEmpty`)}</p>;
    const record = transcript ?? { rows: [] };
    const speakers = speakerKeys(record);
    // マイクの行を分け直している間は、その行の話し手を場所取りの明暗にする（字は出さない。design-system §2.8）
    const resplitting = panel.splitting === 'mic';
    return <div className="nt-tx" data-who={speakers.length > 0 || undefined}>{rows.map(row => <div className="nt-ln" key={row.id}
      ref={node => { if (node) lines.current.set(row.id, node); else lines.current.delete(row.id); }} data-mark={mark === row.id || undefined}>
      <span className="nt-ts">{clock(row.at)}</span>
      {resplitting && row.source === 'mic' ? <span className="nt-who nt-skel nt-skel-flat nt-who-skel" aria-hidden="true"><span /></span> : speakerButton(row.speaker)}
      <span className="nt-text">{row.text}</span>
    </div>)}
      {/* 話している途中の文字。確定の行と同じ並び・形で薄く出し、確定の行が来たらその場で置き換わる（ページには保存しない） */}
      {partials.map(row => <div className="nt-ln" key={`partial-${row.source}`} data-partial="" aria-live="off">
        <span className="nt-ts">{clock(row.at)}</span>
        <span className="nt-who">{speakerText(record, defaultSpeaker(row.source))}</span>
        <span className="nt-text">{row.text}</span>
      </div>)}
      {recording && !partials.length && (panel.speaking.mic || panel.speaking.system) && <div className="nt-ln" aria-hidden="true"><span className="nt-ts" /><span className="nt-band" /></div>}
    </div>;
  }

  const spin = <svg className="nt-spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 1-9 9" /></svg>;
  const tabs = [
    { id: 'summary', label: <>{summarizing && spin}{t(`${base}tabs.summary`)}</> },
    { id: 'memo', label: t(`${base}tabs.memo`) },
    { id: 'transcript', label: <>{panel.splitting === 'mic' && <svg className="nt-spin" viewBox="0 0 24 24" role="status" aria-label={t(`${base}splitting`)}><path d="M12 3a9 9 0 1 1-9 9" /></svg>}{t(`${base}tabs.transcript`)}</> },
  ];
  const when = a.startedAt ? new Date(a.startedAt).toLocaleString(uiLanguage(), { dateStyle: 'medium', timeStyle: 'short' }) : '';

  return <div className="wp-notetaker" data-phase={panel.phase}>
    <div className="nt-head">
      <Input className="nt-title" value={title} readOnly={readOnly} placeholder={t(`${base}titlePlaceholder`)} aria-label={t(`${base}titleLabel`)}
        onChange={event => { setTitle(event.target.value); write?.({ title: event.target.value }, 'notetaker:title'); }} />
      {when && <span className="nt-when">{when}{!recording && elapsed > 0 ? ` · ${clock(elapsed)}` : ''}</span>}
    </div>
    <div className="nt-bar">
      <Tabs label={t(`${base}tabsLabel`)} items={tabs} selected={tab} onSelect={id => setTab(id as Tab)} panelId={panelId} className="nt-tabs" tabClassName="nt-tab" />
      {!readOnly && <div className="nt-ctl">
        {recording ? <>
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
    {/* 送るかを聞くカード（モーダルではない。ほかの操作は止めない）。答えるまで分けるのを待つ */}
    {panel.consent && !readOnly && <div className="nt-alert" role="alert">
      <div className="nt-msg"><b>{t(`${base}consent.title`)}</b><span>{t(`${base}consent.detail`)}</span></div>
      <Button className="btn btn-quiet" onClick={() => controller.current?.answerConsent(false)}>{t(`${base}consent.no`)}</Button>
      <Button className="btn btn-primary" onClick={() => controller.current?.answerConsent(true)}>{t(`${base}consent.yes`)}</Button>
    </div>}
    {note && <div className="nt-alert" role={panel.error ? 'alert' : 'status'}><div className="nt-msg"><b>{note.title}</b>{note.detail && <span>{note.detail}</span>}</div></div>}
    <TabPanel id={panelId} className="nt-body" aria-label={t(`${base}tabs.${tab}`)} tabIndex={0}>
      {tab === 'summary' ? summaryPane() : tab === 'memo' ? memoPane() : transcriptPane()}
    </TabPanel>
    {menu && <Menu label={t(`${base}menu`)} anchor={menu.anchor} opener={menu.opener} onClose={() => setMenu(null)} items={menuItems()} />}
    {rename && transcript && <Menu label={t(`${base}renameSpeaker`, { name: speakerText(transcript, rename.key) })} anchor={rename.anchor} opener={rename.opener}
      onClose={() => setRename(null)} items={renameItems(rename.key)} />}
  </div>;
}
