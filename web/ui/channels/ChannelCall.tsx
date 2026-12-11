// チャンネルの通話（C2。docs/design-system.md「チャンネルの通話」、モック cmh-tobe 06・08・09）。
// 中身（つなぎ方・席・合図）は web/call/engine.mjs、組み立ては web/call/index.mjs。ここは描くだけで状態を持たない。
//   頭の電話       チャットの通話と同じ部品（CallButton）。押すと入る・出る。
//   今の通話の行   流れの先頭。入っていなければ押して入る。人数と経った時間、顔の並び。
//   舞台           入っている間、行の下に出す。カメラか共有があるときだけ枠を並べる（声だけのときはオーロラと行だけ）。
//                  共有があれば共有の画面を大きく、ほかの人を下の小さな枠に寄せる。
//   脇の下の札     どのチャンネルを見ていても出る。マイク・カメラ・画面共有（デスクトップだけ）・退出。相手の声（audio）もここで鳴らす。
//   共有の画面選び デスクトップの desktopCapturer の一覧（画面｜ウィンドウ）。共有の音は送らない。
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { Dialog, DialogClose } from '../components/Dialog';
import { CallButton } from '../conversation-support/VoiceControls';
import { PersonFace, getSelfPerson, subscribeSelfPerson } from '../parts/PersonFace';
import { MIC_OFF_PATHS, PHONE_PATH } from '../../voice/view.mjs';

export type CallFace = {
  id: string;
  self: boolean;
  uid?: string;
  name: string;
  talking: boolean;
  muted: boolean;
  /** カメラの映像。消えていれば null（顔を出す） */
  camera: MediaStream | null;
  /** つながり（connecting・connected・lost）。自分は connected */
  conn: string;
};

export type CallHead = { on: boolean; time: string; onClick: () => void };
export type CallRow = { joined: boolean; count: number; time: string; faces: CallFace[]; onJoin: () => void };
export type CallScreen = { stream: MediaStream | null; name: string; self: boolean; source: string };
export type CallStage = { faces: CallFace[]; screen: CallScreen | null; onStopShare: () => void };
export type CallCard = {
  channel: string; time: string; faces: CallFace[]; audio: { id: string; stream: MediaStream }[];
  mic: boolean; camera: boolean; screen: boolean; canShare: boolean; shareBusy: boolean;
  onMic: () => void; onCamera: () => void; onShare: () => void; onLeave: () => void; onOpen: () => void;
};
export type ShareSource = { id: string; name: string; kind: 'screen' | 'window'; thumbnail: string };
export type CallPicker = { sources: ShareSource[] | null; onPick: (source: ShareSource) => void; onCancel: () => void };
export type ChannelCallProps = { head: CallHead | null; row: CallRow | null; stage: CallStage | null; card: CallCard | null; picker: CallPicker | null };

function Icon({ children, className = 'i' }: { children: ReactNode; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;
}
const Phone = () => <Icon><path d={PHONE_PATH} /></Icon>;
const Mic = ({ off }: { off: boolean }) => <Icon>{off ? MIC_OFF_PATHS.map(d => <path key={d} d={d} />)
  : <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>}</Icon>;
const Camera = ({ off }: { off: boolean }) => <Icon><path d="M3 7h12v10H3zM15 10.5l6-3.5v10l-6-3.5" />{off && <path d="M2 3l20 18" />}</Icon>;
const ScreenIcon = () => <Icon><path d="M3 4h18v12H3zM8 20h8M12 16v4" /><path d="M9.5 10l2.5-2.5 2.5 2.5M12 7.5V13" /></Icon>;

/** MediaStream を video・audio に繋ぐ（srcObject は属性で渡せない） */
function useStream<T extends HTMLMediaElement>(stream: MediaStream | null) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current;
    if (node && node.srcObject !== stream) node.srcObject = stream;
  }, [stream]);
  return ref;
}

function Video({ stream, self = false, className }: { stream: MediaStream; self?: boolean; className?: string }) {
  const ref = useStream<HTMLVideoElement>(stream);
  // 自分の映像は鏡にする（相手に届くのは鏡でない形）。声は audio の方で鳴らすので、映像はいつも消音
  return <video ref={ref} className={`${className ?? ''}${self ? ' self' : ''}`} autoPlay playsInline muted />;
}

function Sound({ stream }: { stream: MediaStream }) {
  const ref = useStream<HTMLAudioElement>(stream);
  return <audio ref={ref} autoPlay />;
}

function Face({ face, className }: { face: CallFace; className: string }) {
  // 自分は載っている名前の 1 字。名前が無い（ログインしていない手元）ときは「あなた」の 1 字（流れの投稿の顔と同じ）
  const me = useSyncExternalStore(subscribeSelfPerson, getSelfPerson);
  return <PersonFace uid={face.self ? undefined : face.uid} name={face.self ? (me.name ? undefined : face.name) : face.name} className={className} />;
}

function Faces({ faces, limit = 4 }: { faces: CallFace[]; limit?: number }) {
  const more = faces.length - limit;
  return <span className="chc-faces" aria-hidden="true">
    {faces.slice(0, limit).map(face => <Face key={face.id} face={face} className={`chc-av${face.talking ? ' talk' : ''}`} />)}
    {more > 0 && <span className="chc-av chc-more">+{more}</span>}
  </span>;
}

function faceLabel(face: CallFace) {
  const name = face.self ? t('channels:call.you') : face.name;
  if (face.conn === 'lost') return t('channels:call.lost', { name });
  return face.muted ? t('channels:call.muted', { name }) : name;
}

function Tile({ face, small = false }: { face: CallFace; small?: boolean }) {
  const label = faceLabel(face);
  return <div className={`chc-tile${face.camera ? ' cam' : ''}${face.talking ? ' talk' : ''}${small ? ' small' : ''}`}
    data-conn={face.conn} role="img" aria-label={label} title={label}>
    {face.camera ? <Video stream={face.camera} self={face.self} className="chc-vid" /> : <Face face={face} className="chc-av big" />}
    {!small && <span className="chc-name">{face.muted && <Mic off />}{face.self ? t('channels:call.you') : face.name}</span>}
  </div>;
}

/** チャンネルの頭の電話（チャットの通話と同じ部品・同じ形） */
export function ChannelCallHead({ head }: { head: CallHead | null }) {
  if (!head) return null;
  return <CallButton on={head.on} time={head.time} label={head.on ? t('channels:call.leave') : t('channels:call.start')} onClick={head.onClick} />;
}

/** 流れの先頭の今の通話の行と、入っている間の舞台 */
export function ChannelCallBlock({ row, stage }: { row: CallRow | null; stage: CallStage | null }) {
  if (!row) return null;
  const meta = row.time ? t('channels:call.meta', { count: row.count, time: row.time }) : t('channels:call.count', { count: row.count });
  const inner = <>
    <span className="chc-ic"><Phone /></span>
    <span className="chc-tx"><b>{t('channels:call.title')}</b><small>{meta}</small></span>
    <Faces faces={row.faces} />
  </>;
  return <>
    {row.joined
      ? <div className="chc-row on" role="group" aria-label={`${t('channels:call.title')} ${meta}`}>{inner}</div>
      : <Button className="chc-row" title={t('channels:call.join')} aria-label={`${t('channels:call.join')} ${meta}`} onClick={row.onJoin}>{inner}</Button>}
    {stage && <Stage stage={stage} />}
  </>;
}

function Stage({ stage }: { stage: CallStage }) {
  const { screen, faces } = stage;
  if (screen?.self) {
    // 自分の画面は大きく出さない（合わせ鏡になる）。上の帯で「共有中」とやめる口だけ
    return <div className="chc-stage">
      <div className="chc-sharing">
        <ScreenIcon />
        <span>{t('channels:call.sharingSelf', { name: screen.source })}</span>
        <Button className="chc-stop" onClick={stage.onStopShare}>{t('channels:call.stopShare')}</Button>
      </div>
      <div className="chc-tiles">{faces.map(face => <Tile key={face.id} face={face} />)}</div>
    </div>;
  }
  if (screen) {
    return <div className="chc-stage">
      <div className="chc-screen">
        {screen.stream && <Video stream={screen.stream} className="chc-svid" />}
        <span className="chc-who">{t('channels:call.sharingBy', { name: screen.name })}</span>
      </div>
      <div className="chc-strip">{faces.map(face => <Tile key={face.id} face={face} small />)}</div>
    </div>;
  }
  if (!faces.some(face => face.camera)) return null;
  return <div className="chc-stage"><div className="chc-tiles">{faces.map(face => <Tile key={face.id} face={face} />)}</div></div>;
}

/** 脇の下の札（入っている間だけ）。相手の声はここで鳴らす（どのチャンネルを見ていても聞こえる） */
export function ChannelCallCard({ card }: { card: CallCard | null }) {
  if (!card) return null;
  const micLabel = card.mic ? t('channels:call.micOff') : t('channels:call.micOn');
  const camLabel = card.camera ? t('channels:call.cameraOff') : t('channels:call.cameraOn');
  const shareLabel = card.screen ? t('channels:call.stopShare') : card.shareBusy ? t('channels:call.shareBusy') : t('channels:call.share');
  return <div className="chc-card" role="group" aria-label={t('channels:call.card', { name: card.channel })}>
    <Button className="chc-card-hd" title={t('channels:call.open')} onClick={card.onOpen}>
      <Phone /><b>{t('channels:call.title')}</b><span className="chc-card-ch"># {card.channel}</span><span className="chc-card-tm">{card.time}</span>
    </Button>
    <div className="chc-card-faces">{card.faces.map(face => <span key={face.id} className="chc-card-face" title={faceLabel(face)}>
      <Face face={face} className={`chc-av${face.talking ? ' talk' : ''}`} />
      {face.muted && <span className="chc-mute"><Mic off /></span>}
    </span>)}</div>
    <div className="chc-card-ops">
      <Button className="btn btn-icon chc-op" aria-pressed={card.mic} aria-label={micLabel} title={micLabel} onClick={card.onMic}><Mic off={!card.mic} /></Button>
      <Button className="btn btn-icon chc-op" aria-pressed={card.camera} aria-label={camLabel} title={camLabel} onClick={card.onCamera}><Camera off={!card.camera} /></Button>
      {card.canShare && <Button className="btn btn-icon chc-op" aria-pressed={card.screen} aria-label={shareLabel} title={shareLabel}
        disabled={card.shareBusy && !card.screen} onClick={card.onShare}><ScreenIcon /></Button>}
      <Button className="chc-leave" onClick={card.onLeave}>{t('channels:call.leaveShort')}</Button>
    </div>
    {card.audio.map(a => <Sound key={a.id} stream={a.stream} />)}
  </div>;
}

/** 脇の行の右端の印（電話と人数） */
export function ChannelCallMark({ count, joined }: { count: number; joined: boolean }) {
  return <span className={`chc-mark${joined ? ' on' : ''}`} role="img" aria-label={t('channels:call.count', { count })} title={t('channels:call.count', { count })}>
    <Phone />{count}
  </span>;
}

/** 共有する画面を選ぶ（デスクトップだけ） */
export function SharePicker({ picker }: { picker: CallPicker | null }) {
  const [kind, setKind] = useState<'screen' | 'window'>('screen');
  const [chosen, setChosen] = useState<string | null>(null);
  if (!picker) return null;
  const list = (picker.sources ?? []).filter(s => s.kind === kind);
  const pick = (picker.sources ?? []).find(s => s.id === chosen) ?? null;
  const close = () => { setChosen(null); picker.onCancel(); };
  const tab = (value: 'screen' | 'window', label: string) => <Button className={kind === value ? 'on' : undefined} aria-pressed={kind === value}
    onClick={() => { setKind(value); setChosen(null); }}>{label}</Button>;
  return <Dialog label={t('channels:call.pickTitle')} className="chc-pick" onClose={close}>
    <div className="chc-pick-hd"><h2>{t('channels:call.pickTitle')}</h2><DialogClose onClose={close} /></div>
    <div className="seg chc-pick-seg" role="group" aria-label={t('channels:call.pickKind')}>
      {tab('screen', t('channels:call.pickScreen'))}{tab('window', t('channels:call.pickWindow'))}
    </div>
    <div className="chc-pick-list">
      {/* 一覧が届くまでは文字を出さず、届く縮小画像と同じ位置・形の骨組み（読み上げ名だけ残す） */}
      {picker.sources === null ? <DelayedWait label={t('pending.loading')}>
        {['a', 'b'].map(k => <span key={k} className="chc-src-sk" aria-hidden="true"><span className="history-line" /><span className="history-line" /></span>)}
      </DelayedWait>
        : list.length === 0 ? <p className="chc-pick-empty">{t('channels:call.pickNone')}</p>
          : list.map(s => <Button key={s.id} className={`chc-src${chosen === s.id ? ' on' : ''}`} aria-pressed={chosen === s.id}
            onClick={() => setChosen(s.id)} onDoubleClick={() => { setChosen(null); picker.onPick(s); }}>
            {s.thumbnail ? <img src={s.thumbnail} alt="" draggable={false} /> : <span className="chc-src-blank" />}
            <span className="chc-src-nm">{s.name}</span>
          </Button>)}
    </div>
    <div className="chc-pick-ft">
      <Button className="btn" onClick={close}>{t('channels:call.cancel')}</Button>
      <Button className="btn btn-primary" disabled={!pick} onClick={() => { if (pick) { setChosen(null); picker.onPick(pick); } }}>{t('channels:call.shareGo')}</Button>
    </div>
  </Dialog>;
}
