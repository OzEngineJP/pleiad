// 通話の画面の小さな部品と道具。画面は渡された View を描き、押されたことを Action にして dispatch へ渡すだけ
// （購読・送受信・機器はつなぐ側。View と Action の形は web/call/contract.ts）。
import { useEffect, useState, useSyncExternalStore, type ComponentPropsWithRef, type ReactNode } from 'react';
import type { Action, View } from '../../call/contract';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { PersonFace } from '../parts/PersonFace';
import { BotFace } from '../channels/BotFace';
import { t } from '../../i18n.mjs';
import { icons, type IconName } from './icons';

export type Dispatch = (action: Action) => unknown;
export type Tile = View['tiles'][number];
export type Person = View['people'][number];
export type Panel = NonNullable<View['tab']>;
type ValueOf<A, K> = A extends { action: infer X; value: infer V } ? (K extends X ? V : never) : never;

let counter = 0;
/** 操作ごとの識別子。結果（callWindow.result）をつなぐ側が突き合わせる */
export function requestId() {
  counter += 1;
  return globalThis.crypto?.randomUUID?.() ?? `call-request-${counter}`;
}

/** 押されたことを 1 つの Action にして渡す */
export function send<K extends Action['action']>(dispatch: Dispatch, action: K, value: ValueOf<Action, K>) {
  return dispatch({ requestId: requestId(), action, value } as Action);
}

const SECOND = 1000;
/** 今の時刻（秒の変わり目で描き直す）。fixed を渡すと止まった時刻（試験と見本の頁） */
export function useNow(fixed?: number) {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const at = Date.now();
      setNow(at);
      timer = setTimeout(tick, SECOND - at % SECOND);
    };
    timer = setTimeout(tick, SECOND - Date.now() % SECOND);
    return () => clearTimeout(timer);
  }, [fixed]);
  return fixed ?? now;
}

const NARROW = '(max-width:700px)';
function watchNarrow(listener: () => void) {
  const query = globalThis.matchMedia?.(NARROW);
  query?.addEventListener('change', listener);
  return () => query?.removeEventListener('change', listener);
}
/** スマホの幅（トークンの --hit が 44px になる幅と同じ） */
export function useNarrow() {
  return useSyncExternalStore(watchNarrow, () => globalThis.matchMedia?.(NARROW).matches ?? false, () => false);
}

const pad = (n: number) => String(n).padStart(2, '0');
/** 経過時間（m:ss、1 時間を超えたら h:mm:ss） */
export function elapsed(ms: number) {
  const total = Math.max(0, Math.floor(ms / SECOND));
  const minutes = Math.floor(total / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}:${pad(minutes % 60)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
}
/** 発言の時刻（HH:MM。端末の時刻帯） */
export function clock(at: number) {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 通話の名前。外部の人の着信・ラベルの無い通話は訳語 */
export function callTitle(label: string | undefined) {
  return label || t('channels:call.title');
}
/** 通話の窓・カードの読み上げの名前（「Example の通話」。ラベルが無ければ「通話」だけ） */
export function callName(label: string | undefined) {
  return label ? t('channels:call.card', { name: label }) : t('channels:call.title');
}

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return <Glyph markup={icons[name]} className={className} />;
}

/** 人の顔。uid が null はこのホストのオーナー（自分）、undefined は名簿で引けない人（名前の 1 字だけ） */
export function PersonAv({ uid, name, avatarVersion }: { uid: string | null | undefined; name: string; avatarVersion: number | null }) {
  if (uid === null) return <PersonFace name={name} className="cv-av" />;
  if (uid === undefined) return <PersonFace name={name} src={undefined} className="cv-av" />;
  return <PersonFace uid={uid} name={name} avatarVersion={avatarVersion} className="cv-av" />;
}

/** bot の顔。View には色が無いので、既定の色（--bc1）で描く */
export function BotAv({ name }: { name: string }) {
  return <BotFace bot={{ name }} className="cv-av" variant={32} decorative />;
}

/**
 * bot を使えない理由（ホストの reason）の短い 1 行。知らない値・無いときは「いまは使えません」。
 * 鍵を入れる案内はしない（PC のホストの読み上げは手元のモデルになり、鍵が要らなくなるため）
 */
export function botReason(reason: string | undefined) {
  switch (reason) {
    case 'tts': return t('channels:call.v2.bot.reason.noVoice');
    case 'usage': return t('channels:call.v2.bot.reason.usage');
    case 'daily': return t('channels:call.v2.bot.reason.daily');
    case 'call': return t('channels:call.v2.bot.reason.call');
    default: return t('channels:call.v2.bot.unavailable');
  }
}

/**
 * 枠（tile）の人の顔。自分の枠は今の自分の顔、相手の枠は枠の uid の顔。
 * 相手の枠で uid が null（メンバーから見たホストのオーナー）は、自分の顔と取り違えないよう画像なしの 1 字にする
 */
export function TileAv({ view, tile }: { view: View; tile: Tile }) {
  const uid = tile.id === view.self ? null : tile.uid ?? undefined;
  return <PersonAv uid={uid} name={tile.name} avatarVersion={tile.avatarVersion} />;
}

/** 重なった顔（参加中の人） */
export function Stack({ view, limit = 3 }: { view: View; limit?: number }) {
  return <span className="cv-stack" aria-hidden="true">
    {view.tiles.slice(0, limit).map(tile => <TileAv key={tile.id} view={view} tile={tile} />)}
  </span>;
}

/** 音の印（話している間だけ動く 3 本の棒） */
export function Level({ still }: { still?: boolean }) {
  return <svg className="cv-lvl" viewBox="0 0 13 12" aria-hidden="true" data-still={still ? '' : undefined}>
    <rect x="0" y="0" width="3" height="12" rx="1.5" />
    <rect x="5" y="0" width="3" height="12" rx="1.5" />
    <rect x="10" y="0" width="3" height="12" rx="1.5" />
  </svg>;
}

/** 書き起こしの状態（操作の帯の左。全員に出ていることが分かるよう常に出す） */
export function Rec({ view }: { view: View }) {
  const { status } = view.transcription;
  const text = {
    starting: t('channels:call.v2.transcription.starting'),
    active: t('channels:call.v2.transcription.active'),
    partial: t('channels:call.v2.transcription.partial'),
    off: t('channels:call.v2.transcription.off'),
    error: t('channels:call.v2.transcription.error'),
  }[status];
  const live = status === 'active' || status === 'partial';
  // 準備の間は字を出さず、点だけが明滅する。点は書き起こし中と同じ先頭に置くので、始まっても帯がずれない。言葉は読み上げにだけ
  const starting = status === 'starting';
  return <span className="cv-rec" data-off={live ? undefined : ''} data-wait={starting ? '' : undefined}
    role="status" aria-label={starting ? text : undefined}>
    <svg viewBox="0 0 8 8" aria-hidden="true"><circle cx="4" cy="4" r="4" /></svg>{starting ? null : text}
  </span>;
}

export function Elapsed({ view, now }: { view: View; now: number }) {
  return <span className="cv-tmr">{elapsed(now - view.startedAt)}</span>;
}

type CtrlProps = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  icon: IconName; label: string; tip?: boolean; rot?: boolean;
  off?: boolean; mute?: boolean; ghost?: boolean; selected?: boolean; badge?: ReactNode; className?: string;
};
/** 操作の帯の丸いボタン。名前は aria-label、広い画面では上に吹き出し */
export function Ctrl({ icon, label, tip = true, rot, off, mute, ghost, selected, badge, className = 'cv-cb', ...props }: CtrlProps) {
  return <Button {...props} className={className} aria-label={label} data-tip={tip ? label : undefined}
    data-off={off ? '' : undefined} data-mute={mute ? '' : undefined} data-ghost={ghost ? '' : undefined} data-sel={selected ? '' : undefined}>
    <Icon name={icon} className={rot ? 'cv-rot' : undefined} />
    {badge !== undefined && <span className="cv-cnt" aria-hidden="true">{badge}</span>}
  </Button>;
}

/** 自分の枠（マイク・カメラ・共有の今の状態） */
export function selfTile(view: View) {
  return view.tiles.find(tile => tile.id === view.self);
}

/** マイクとカメラのボタン（窓・小窓・脇のカードで同じ動き） */
export function micProps(view: View, dispatch: Dispatch) {
  const on = selfTile(view)?.media.audio ?? false;
  return {
    icon: on ? 'mic' as const : 'micOff' as const,
    label: on ? t('channels:call.micOff') : t('channels:call.micOn'),
    off: !on,
    onClick: () => send(dispatch, 'mic', !on),
  };
}
export function cameraProps(view: View, dispatch: Dispatch) {
  const on = selfTile(view)?.media.camera ?? false;
  return {
    icon: on ? 'cam' as const : 'camOff' as const,
    label: on ? t('channels:call.cameraOff') : t('channels:call.cameraOn'),
    off: !on,
    onClick: () => send(dispatch, 'camera', !on),
  };
}
export function shareProps(view: View, dispatch: Dispatch) {
  const mine = selfTile(view)?.media.screen ?? false;
  const other = view.sharing !== null && view.sharing !== view.self;
  return {
    icon: 'share' as const,
    label: mine ? t('channels:call.stopShare') : other ? t('channels:call.shareBusy') : t('channels:call.share'),
    selected: mine,
    disabled: other,
    onClick: () => send(dispatch, 'share', !mine),
  };
}

export type Row = View['rows'][number];
export type CallTask = NonNullable<Row['task']>;

export function taskStatus(status: CallTask['status']) {
  // i18n-dynamic: channels:call.v2.task.status.
  return t(`channels:call.v2.task.status.${status}`);
}

/** 作業の札の状態の印。受け付け・作業中は考え中と同じく点が回り、終わり・失敗は止まった印 */
export function TaskIcon({ status }: { status: CallTask['status'] }) {
  if (status === 'done') return <Icon name="check" />;
  if (status === 'failed') return <Icon name="alert" />;
  return <svg className="sp" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" /><circle cx="8" cy="2" r="2" /></svg>;
}

/**
 * 出す書き起こしの行。同じ id は rev の大きい 1 行にまとめ、空の確定行（phase:'final'・text:''）は
 * 「取り消し」なので、その id の行ごと出さない。空の途中行は「話し始め」の印として残す。
 * 作業の札は本文を持たないので、取り消しと混ぜない。
 */
export function shownRows(rows: readonly Row[]) {
  const latest = new Map<string, Row>();
  for (const row of rows) {
    const prev = latest.get(row.id);
    if (!prev || row.rev > prev.rev) latest.set(row.id, row);
  }
  return [...latest.values()].filter(row => row.task || row.phase !== 'final' || row.text !== '');
}

/** 最後の発言（脇のカード・小窓の 1 行）。話し始めの空の行は飛ばす */
export function lastRow(view: View) {
  return shownRows(view.rows).filter(row => row.text !== '').at(-1);
}

/** 書き起こしの行の時刻。行の at は通話の開始からのミリ秒 */
export function rowClock(view: View, row: Row) {
  return clock(view.startedAt + row.at);
}

function ownSpeaker(view: View, row: Row) {
  const tile = selfTile(view);
  return tile && row.speaker.kind === 'person' && row.speaker.id === (tile.uid ?? 'owner') ? tile : null;
}

export function rowName(view: View, row: Row) {
  return ownSpeaker(view, row) ? t('channels:call.you') : row.speaker.name;
}

export function RowAv({ view, row }: { view: View; row: Row }) {
  const { speaker } = row;
  if (speaker.kind === 'bot') return <BotAv name={speaker.name} />;
  const self = ownSpeaker(view, row);
  if (self) return <TileAv view={view} tile={self} />;
  const known = view.people.find(person => person.uid === speaker.id)
    ?? view.people.find(person => person.uid === null && person.name === speaker.name);
  return <PersonAv uid={known ? known.uid : undefined} name={speaker.name} avatarVersion={speaker.avatarVersion} />;
}

/** 古い版のホストでは、通話の入口の代わりにこの 1 行だけ出す */
export function HostUpdateNotice() {
  return <span className="cv-root cv-old" role="note">{t('channels:call.v2.hostUpdate')}</span>;
}
