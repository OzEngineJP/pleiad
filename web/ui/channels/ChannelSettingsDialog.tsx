// チャンネルのメモ・設定（脇のチャンネルのメニューから。channels.update）。名前・目的・作業フォルダー・メンバー・ここでの決まり・通知。
// 追加・編集のシートと同じ白い <dialog>。メンバーは「一覧に載る bot」で、起こすには投稿の @ が要る。
// 既定の作業フォルダー: パスの表示と［フォルダーを選ぶ…］。押すと、入力欄の作業ディレクトリと同じ「最近」の一覧（host.recentCwds）・
// ［ほかのフォルダーを開く…］（デスクトップ版は OS のフォルダー選択、ブラウザー版はパスを打つ欄と中を辿る一覧 folderBrowser）・［指定しない］を出す。
// 欄の下に、メンバーの bot それぞれが実際に動く場所を出す（判定は core の pickCwd と同じ web/work-place.mjs の workPlace）。
import { desktopBridge } from '../../shell-bridge.mjs';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { contentsHost } from './ChannelComposer';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { Dialog } from '../components/Dialog';
import { Input, Textarea } from '../components/Input';
import { t } from '../../i18n.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import { folderBrowser } from '../../composer-controls.mjs';
import { botIcon as botIconNode } from '../../channels/bot-icon.mjs';
import { createWorkPlaces, whereRows } from '../../channels/work-places.mjs';
import { channelSettingsArgs, saveChannelSettings, matchPeople } from '../../channels/channel-settings-model.mjs';
import { loadChannelPeople, hasPeople } from '../../channels/channel-people.mjs';
import { channelHosts } from '../../workspace-hosts.mjs';
import { hostOrOwnOrNull, isOtherHost } from '../../host-ref.mjs';
import { PersonFace, getSelfPerson } from '../parts/PersonFace';

type Loose = Record<string, any>;
type WhereRow = { bot: Loose; cwd: string; outside: boolean };
type Person = { uid: string; name: string | null };
type PeopleState = { enabled: boolean; people: Person[]; candidates: Person[]; canRemove: boolean };
/**
 * pending: 止まったクラウドのホストを起こしている間の待ち。起きて最新のチャンネルと bot の一覧が取れたら解け、
 * 起きなければ（口が ready にならなければ）Error で落ちる。渡されたら、ダイアログはすぐ開き、解けるまで中身を骨組みにして保存を押させない
 */
export type ChannelSettingsRequest = {
  host: Loose; channel: Loose; bots: Loose[]; returnTo?: HTMLElement | null;
  pending?: Promise<{ channel: Loose; bots: Loose[] }>;
};

const botIcon = botIconNode as (bot: unknown, className: string, size?: number) => Node;
const RECENT_MAX = 6;

/** bot のアイコン（botIcon が返す要素）をそのまま入れる。入れ物は並びに加わらない（display: contents） */
function BotFace({ bot, className, size }: { bot: Loose; className: string; size?: number }) {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = botIcon(bot, className, size) as ChildNode;
    slot.current!.append(node);
    return () => node.remove();
  }, [bot, className, size]);
  return <span ref={slot} style={{ display: 'contents' }} />;
}

/** チャンネルのあるホストで op を呼ぶ（ホストを選ぶチャンネルは invokeOn。web/channels/channel-people.mjs と同じ） */
const callOp = (host: Loose, channel: Loose, op: string, args: Loose) =>
  (channel.hostId && host.invokeOn ? host.invokeOn(channel.hostId, op, args) : host.invoke(op, args));

/** 読み込み中の骨組みの 1 片（.history-line の光。大きさ・並びは本物の部品と同じ） */
function Sk({ className }: { className: string }) {
  return <span className={`history-line cs-sk ${className}`} aria-hidden="true">&nbsp;</span>;
}

function ChannelSettingsDialog({ host, channel: first, bots: firstBots, returnTo, pending, onClose }: ChannelSettingsRequest & { onClose: () => void }) {
  const [channel, setChannel] = useState<Loose>(first);
  const [bots, setBots] = useState<Loose[]>(firstBots);
  // 止まったホストを起こす間（pending）は、まだ最新のチャンネルを読んでいない。一覧の行の値（無いものがある）を保存で書き戻さないよう、
  // 起きて読み直すまでは全部の欄を骨組みにして保存を止める
  const [live, setLive] = useState(!pending);
  const [unavailable, setUnavailable] = useState('');
  const [name, setName] = useState<string>(channel.name ?? '');
  const [purpose, setPurpose] = useState<string>(channel.purpose ?? '');
  const [memo, setMemo] = useState<string>(channel.memo ?? '');
  const [members, setMembers] = useState(() => new Set<string>(channel.members ?? []));
  const [notify, setNotify] = useState(channel.notify !== false);
  const [cwd, setCwd] = useState(() => String(channel.cwd ?? '').trim());
  // 作業フォルダーだけはホストごとの設定。ホストが 2 台以上ある時は、どのホストの物かを見出しに添える
  const hosts: Loose[] = channelHosts(host);
  const cwdHost = hosts.length > 1 ? hosts.find(row => row.id === hostOrOwnOrNull(channel.hostId))?.name : null;
  const [where, setWhere] = useState<WhereRow[]>([]);
  const [popOpen, setPopOpen] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const msg = useRef<HTMLParagraphElement>(null);
  const typed = useRef<HTMLInputElement>(null);
  const browse = useRef<((path: string) => void) | null>(null);
  const popOpenRef = useRef(false);
  popOpenRef.current = popOpen;
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  // ホストが起きたら、最新のチャンネルで全部の欄を入れ直して見せる。起きなければ、作成のときと同じ「ホストが使えない」を出す
  useEffect(() => {
    if (!pending) return;
    let current = true;
    pending.then((got) => {
      if (!current) return;
      const fresh = got.channel;
      setChannel(fresh);
      setBots(got.bots);
      setName(fresh.name ?? '');
      setPurpose(fresh.purpose ?? '');
      setMemo(fresh.memo ?? '');
      setMembers(new Set<string>(fresh.members ?? []));
      setNotify(fresh.notify !== false);
      setCwd(String(fresh.cwd ?? '').trim());
      setLive(true);
    }, () => { if (current) setUnavailable(t('channels:bot.hostUnavailable')); });
    return () => { current = false; };
  }, [pending]);
  const places = useMemo(() => createWorkPlaces({ host }), [host]);
  // 人（第 2 段 A5）。組織のチャンネルで、ホストが同意した PC・クラウドのときだけ読んで出す。同意の無い PC・個人のチャンネル・DM は今の画面のまま
  const [peopleState, setPeopleState] = useState<PeopleState | null>(null);
  const [people, setPeople] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!live || !hasPeople(channel)) return;
    let current = true;
    void loadChannelPeople(host, channel).then((got: PeopleState) => {
      if (!current || !got.enabled) return;
      setPeopleState(got);
      setPeople(got.people.map(p => p.uid));
    });
    return () => { current = false; };
  }, [host, channel, live]);
  // 組織の「通話をページに残す」の決まり（call.pagesPolicy）。組織のチャンネルだけ。変えられるのは組織の owner・admin（canEdit）
  const [pagesPolicy, setPagesPolicy] = useState<{ keep: boolean; canEdit: boolean } | null>(null);
  const [keepPages, setKeepPages] = useState(true);
  useEffect(() => {
    if (!live || !hasPeople(channel)) return;
    let current = true;
    void callOp(host, channel, 'call.pagesPolicy', { channelId: channel.id }).then((got: Loose) => {
      if (!current || !got?.org) return;
      setPagesPolicy({ keep: got.keep !== false, canEdit: got.canEdit === true });
      setKeepPages(got.keep !== false);
    }, () => {});
    return () => { current = false; };
  }, [host, channel, live]);
  const selfUid = getSelfPerson().uid ?? null;
  const directory = useMemo(() => new Map([...(peopleState?.people ?? []), ...(peopleState?.candidates ?? [])].map(p => [p.uid, p])), [peopleState]);
  const matches: Person[] = peopleState ? matchPeople(peopleState.candidates.concat(peopleState.people), people, query) : [];
  function addPerson(uid: string) {
    setPeople(prev => (prev.includes(uid) ? prev : [...prev, uid]));
    setQuery('');
  }
  const removePerson = (uid: string) => setPeople(prev => prev.filter(id => id !== uid));

  // 各 bot の動く場所。モードの表が取れてから描く（範囲を限れないモードは cwd をそのまま使うので、取る前に描くと違う場所を見せる）
  useEffect(() => {
    if (!live) return;
    let current = true;
    const picked = bots.filter(bot => members.has(bot.id) && !bot.plain);
    void places.ensure(picked).then(() => { if (current) setWhere(whereRows(places, picked, cwd)); });
    return () => { current = false; };
  }, [bots, members, cwd, places, live]);

  // ほかのホストの「最近」は読むまで時間がかかる（web/channels/index.mjs の loadRecentCwds）。届いたら足す
  const [fetched, setFetched] = useState<{ value: string }[]>([]);
  useEffect(() => {
    if (!popOpen || !host.loadRecentCwds) return;
    let current = true;
    void host.loadRecentCwds().then((list: { value: string }[]) => { if (current) setFetched(list); }, () => {});
    return () => { current = false; };
  }, [host, popOpen]);
  const recent: { value: string }[] = popOpen ? ((host.loadRecentCwds ? fetched : host.recentCwds?.()) ?? []).slice(0, RECENT_MAX) : [];
  const setMsg = (text: string) => { if (msg.current) msg.current.textContent = text; };

  function closePop(focus = false) {
    if (!popOpenRef.current) return;
    popOpenRef.current = false;
    setPopOpen(false);
    setBrowsing(false);
    if (focus) pick.current?.focus({ preventScroll: true });
  }
  function openPop() {
    popOpenRef.current = true;
    setBrowsing(false);
    if (box.current) box.current.hidden = true;
    setMsg('');
    setPopOpen(true);
  }
  function choose(path: string) {
    setCwd(String(path ?? '').trim());
    closePop(true);
  }
  // 開いたら（「最近」が後から届いたときも）、今の値（無ければ最初）の項目へフォーカスを移す。中を辿っている間は動かさない
  useLayoutEffect(() => {
    if (!popOpen || browsing) return;
    const buttons = items.current.filter((node): node is HTMLButtonElement => Boolean(node));
    (buttons.find(node => node.getAttribute('aria-current') === 'true') ?? buttons[0])?.focus();
  }, [popOpen, fetched]);
  // 作業フォルダーの面の外の押下は、その面だけ閉じる。一覧は押した拍に描き直されて押した要素が外れることがあるので、押した時点の経路で見る
  useEffect(() => {
    if (!popOpen) return;
    const outside = (event: MouseEvent) => {
      const path = event.composedPath();
      if (!path.some(node => node === pop.current || node === pick.current)) closePop();
    };
    document.addEventListener('click', outside);
    return () => document.removeEventListener('click', outside);
  }, [popOpen]);

  async function check(value: string) {
    const path = value.trim();
    if (!path) return;
    setMsg('');
    try { const found = await host.listFolders(path); choose(found?.path || path); }
    catch (failure: any) { setMsg(failure?.code === 'ENOENT' ? t('composer.cwd.notFound') : failure?.message ?? String(failure)); setInvalid(true); }
  }
  async function openBrowser() {
    setMsg('');
    // OS のフォルダー選択が返すのは手元の PC のパス。ほかのホストの設定では出さず、そのホストの中を辿る
    const desktop = isOtherHost(channel.hostId) ? null : desktopBridge(window);
    if (desktop?.chooseFolder) {
      const picked = await desktop.chooseFolder().catch(() => null);
      const chosen = typeof picked === 'string' ? picked : picked?.path ?? picked?.[0];
      if (chosen) choose(chosen);
      return;
    }
    setBrowsing(true);
    if (typed.current) typed.current.value = '';
    browse.current ??= folderBrowser({
      listFolders: host.listFolders, box: box.current, err: msg.current,
      onChoose: (path: string) => choose(path), closed: () => !popOpenRef.current,
    });
    browse.current!(cwd || '');
  }
  function moveInPop(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const target = event.target as HTMLElement;
    if (box.current?.contains(target) || target === typed.current) return;   // 中を辿る一覧は、その中の操作に任せる
    const buttons = items.current.filter((node): node is HTMLButtonElement => Boolean(node));
    const at = buttons.indexOf(target as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    buttons[(at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
  }

  async function save() {
    setError('');
    setSaving(true);
    try {
      await saveChannelSettings(host, channel, channelSettingsArgs(channel, {
        name, purpose, cwd, members, memo, notify,
        ...(peopleState ? { people, peopleBefore: peopleState.people.map(p => p.uid) } : {}),
      }));
      if (pagesPolicy?.canEdit && keepPages !== pagesPolicy.keep) await callOp(host, channel, 'call.setPagesPolicy', { channelId: channel.id, keep: keepPages });
      onClose();
    } catch (failure: any) {
      if (alive.current) setError(t('channels:feed.settings.failed', { error: failure?.message ?? String(failure) }));
    } finally {
      if (alive.current) setSaving(false);
    }
  }
  function toggleMember(id: string, on: boolean) {
    setMembers(prev => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  }

  items.current = [];
  const item = (node: HTMLButtonElement | null) => { if (node) items.current.push(node); };
  const title = t('channels:feed.settings.title', { name: channel.name });
  return <Dialog label={title} labelledBy="chSettingsTitle" className="ch-settings" opener={returnTo ?? undefined}
    initialFocus={nameInput} onClose={onClose}
    // Esc は、作業フォルダーの面が開いていればその面だけ閉じる（ダイアログは閉じない）
    escape={() => { if (!popOpenRef.current) return true; closePop(true); return false; }}>
    <form className="cs-form" method="dialog" aria-busy={live ? undefined : true} data-failed={unavailable ? '' : undefined}
      onSubmit={event => { event.preventDefault(); if (live) void save(); }}>
      <h2 className="cs-title" id="chSettingsTitle">{title}</h2>
      <label className="cs-field">
        <span className="cs-label">{t('channels:feed.settings.name')}</span>
        {live
          ? <Input ref={nameInput} className="cs-input" type="text" maxLength={60} value={name} onChange={event => setName(event.target.value)} />
          : <Sk className="cs-sk-line" />}
      </label>
      <label className="cs-field">
        <span className="cs-label">{t('channels:feed.settings.purpose')}</span>
        {live
          ? <Input className="cs-input" type="text" maxLength={300} value={purpose} onChange={event => setPurpose(event.target.value)} />
          : <Sk className="cs-sk-line" />}
      </label>
      <div className="cs-field">
        <span className="cs-label" id="csCwdLabel">{t('channels:feed.settings.cwd')}{cwdHost && ` · ${cwdHost}`}</span>
        <div className="folder-row">
          {live
            ? <span className={`cs-input cpath${cwd ? '' : ' empty'}`} id="csCwdPath" role="textbox" aria-readonly="true"
              aria-labelledby="csCwdLabel" title={cwd}>{cwd || t('channels:feed.settings.cwdNone')}</span>
            : <Sk className="cs-sk-line cs-sk-path" />}
          <Button ref={pick} className="btn btn-quiet cs-pick" disabled={!live} aria-expanded={popOpen} aria-controls="csCwdPop"
            onClick={() => (popOpenRef.current ? closePop(true) : openPop())}>{t('composer.cwd.choose')}</Button>
          <div ref={pop} className="cs-pop" id="csCwdPop" hidden={!popOpen} role="group"
            aria-label={t('channels:feed.settings.cwdPicker')} onKeyDown={moveInPop}>
            {recent.length > 0 && <div className="caption">{t('channels:feed.settings.cwdRecent')}</div>}
            {recent.map(entry => <Button key={entry.value} ref={item} title={entry.value}
              aria-current={entry.value === cwd ? 'true' : undefined} onClick={() => choose(entry.value)}><code>{entry.value}</code></Button>)}
            <Button ref={item} className="caction" onClick={() => { void openBrowser(); }}>{t('channels:feed.settings.cwdBrowse')}</Button>
            <div className="cs-browse" hidden={!browsing}>
              <div className="cpath-wrap">
                <Input ref={typed} className="cpath" placeholder={t('composer.cwd.placeholder')} aria-label={t('composer.cwd.inputLabel')}
                  autoComplete="off" spellCheck={false} aria-invalid={invalid ? 'true' : undefined}
                  onKeyDown={event => {
                    if (isComposingKey(event.nativeEvent) || event.key !== 'Enter') return;
                    event.preventDefault();
                    event.stopPropagation();
                    void check(event.currentTarget.value);
                  }}
                  onInput={() => { setInvalid(false); setMsg(''); }} />
              </div>
              <div className="cbrowse" ref={box} hidden />
              <p className="cerr" role="alert" ref={msg} />
            </div>
            <Button ref={item} onClick={() => choose('')}>{t('channels:feed.settings.cwdNone')}</Button>
          </div>
        </div>
        <div className="where" role="list" aria-label={t('channels:feed.settings.where')} hidden={!where.length}>
          {where.map(row => <div key={row.bot.id} className="where-row" role="listitem">
            <BotFace bot={row.bot} className="where-face" size={16} />
            <b>{row.bot.name}</b>
            <code title={row.cwd}>{row.cwd || t('channels:feed.settings.whereHome')}</code>
            {row.outside && <span className="why">{t('channels:feed.settings.whereOutside', { name: row.bot.name })}</span>}
          </div>)}
        </div>
        <span className="cs-hint">{t('channels:feed.settings.cwdHint')}</span>
      </div>
      <div className="cs-field">
        <span className="cs-label">{t('channels:feed.settings.members')}</span>
        {/* 人（第 2 段 A5）。外す ✕ は作った人・組織の owner・admin だけ（自分には出さない。まだ保存していない人は取り消せる） */}
        {peopleState && <div className="cs-people">
          <div className="cs-members" role="list" aria-label={t('channels:feed.settings.people')}>
            {people.map(uid => {
              const label = directory.get(uid)?.name || t('channels:feed.unknownPerson');
              const fresh = !peopleState.people.some(p => p.uid === uid);
              return <span key={uid} role="listitem" className={`cs-person${uid === selfUid ? ' self' : ''}`}>
                <PersonFace uid={uid} name={label} className="cs-person-av" />
                <span className="cs-member-name">{label}</span>
                {uid !== selfUid && (fresh || peopleState.canRemove) && <Button className="btn btn-icon cs-person-x"
                  aria-label={t('channels:feed.settings.peopleRemove', { name: label })} title={t('channels:feed.settings.peopleRemove', { name: label })}
                  onClick={() => removePerson(uid)}>
                  <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
                </Button>}
              </span>;
            })}
          </div>
          <Input className="cs-input" type="search" value={query} autoComplete="off" spellCheck={false}
            placeholder={t('channels:feed.settings.peopleAdd')} aria-label={t('channels:feed.settings.peopleAdd')}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (isComposingKey(event.nativeEvent) || event.key !== 'Enter') return;
              event.preventDefault();
              if (matches[0]) addPerson(matches[0].uid);
            }} />
          {matches.length > 0 && <div className="cs-people-pick" role="group" aria-label={t('channels:feed.settings.peopleAdd')}>
            {matches.map(p => <Button key={p.uid} onClick={() => addPerson(p.uid)}>
              <PersonFace uid={p.uid} name={p.name ?? undefined} className="cs-person-av" />
              <span>{p.name}</span>
            </Button>)}
          </div>}
        </div>}
        <div className="cs-members">
          {!live && [0, 1, 2].map(n => <Sk key={n} className="cs-sk-member" />)}
          {live && bots.map(bot => <label key={bot.id} className="cs-member">
            <Checkbox checked={members.has(bot.id)} onChange={event => toggleMember(bot.id, event.target.checked)} />
            <BotFace bot={bot} className="cs-member-icon" />
            <span className="cs-member-name">{bot.name}</span>
          </label>)}
          {live && !bots.length && <span className="cs-hint">{t('channels:feed.settings.noBots')}</span>}
        </div>
        <span className="cs-hint">{t('channels:feed.settings.membersHint')}</span>
      </div>
      <label className="cs-field">
        <span className="cs-label">{t('channels:feed.settings.memo')}</span>
        {live
          ? <Textarea className="cs-input cs-memo" rows={5} maxLength={4000}
            value={memo} onChange={event => setMemo(event.target.value)} />
          : <Sk className="cs-sk-memo" />}
        <span className="cs-hint">{t('channels:feed.settings.memoHint')}</span>
      </label>
      {/* 通知: 切ると完了・失敗・@あなた の知らせ（通知の一覧・スマホ・この PC）が止まる。承認・質問の待ちと未読の印は残る */}
      <label className="cs-field cs-check">
        <span className="cs-label">{t('channels:feed.settings.notifyOn')}</span>
        {live ? <Checkbox checked={notify} onChange={event => setNotify(event.target.checked)} /> : <Sk className="cs-sk-check" />}
        <span className="cs-hint">{t('channels:feed.settings.notifyHint')}</span>
      </label>
      {/* 組織の決まり: 切ると、この組織の通話は入った人のページに残さない（スレッドの書き起こしは残る）。owner・admin でなければ見るだけ */}
      {pagesPolicy && <label className="cs-field cs-check">
        <span className="cs-label">{t('channels:feed.settings.callPagesOn')}</span>
        <Checkbox checked={keepPages} disabled={!pagesPolicy.canEdit} onChange={event => setKeepPages(event.target.checked)} />
        <span className="cs-hint">{pagesPolicy.canEdit ? t('channels:feed.settings.callPagesHint') : t('channels:feed.settings.callPagesAdminOnly')}</span>
      </label>}
      <p className="cs-error" role="alert">{error || unavailable}</p>
      <div className="cs-actions">
        <Button className="btn btn-primary" type="submit" disabled={saving || !live}>{t('channels:feed.settings.save')}</Button>
      </div>
    </form>
    <Button className="btn btn-icon dialog-close dialog-close-corner" aria-label={t('dialog.close')} title={t('dialog.closeEsc')} onClick={onClose}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
    </Button>
  </Dialog>;
}

/** チャンネルの設定を開く。閉じる（保存・×・Esc・背後の押下）と取り外す */
export function openChannelSettings(createRoot: MountRoot, request: ChannelSettingsRequest) {
  const root = createRoot(contentsHost());
  let open = true;
  const close = () => { if (!open) return; open = false; root.unmount(); };
  flushSync(() => root.render(<ChannelSettingsDialog {...request} onClose={close} />));
  return { close };
}
