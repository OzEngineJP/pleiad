import { useSyncExternalStore, type CSSProperties } from 'react';
import { AccountFace } from '../frame/AccountFace';

/**
 * 人の顔（docs/design-system.md「人の顔」）。プロフィール画像があれば画像、無いとき・読み込み中・読めないときは名前の 1 字
 * （くるくる・壊れた画像の印は出さない）。描き方は AccountFace（#747）そのもので、大きさ・地の色・字は className の今の部品
 * （side-av・rm-av・post-av・ch-av）が決める。bot の顔は botIcon のまま。
 */

/**
 * このホストのオーナー（今ログインしている自分）。脇の下のアカウントの入口（AccountMenu）が、自分の顔に使う名前と画像を載せる。
 * name: 表示名、無ければ（古い Plus）メール。ログインしていなければ空。
 * src: 自分の画像の URL（avatarSrc。スマホの中は殻が読んだ data: の URL）。画像が無ければ undefined。
 * url: ほかの人の画像の URL を作る口（Plus は同じ組織のメンバーの画像も返す）。画像の口が無ければ undefined。
 */
export interface SelfPerson {
  uid?: string;
  name?: string;
  src?: string;
  url?: (uid: string, version: number) => string;
}

let self: SelfPerson = {};
const listeners = new Set<() => void>();

export function getSelfPerson(): SelfPerson {
  return self;
}

export function subscribeSelfPerson(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 自分を載せ替える。中身が同じなら何もしない（描き直さない） */
export function setSelfPerson(next: SelfPerson) {
  if (next.uid === self.uid && next.name === self.name && next.src === self.src && next.url === self.url) return;
  self = { ...next };
  for (const listener of [...listeners]) listener();
}

export interface PersonFaceProps {
  /** 誰の顔か。無い・自分の uid なら自分（ホストのオーナー） */
  uid?: string;
  /** 1 字に使う名前。無ければ自分の名前（自分のときだけ） */
  name?: string;
  /** ほかの人の画像の版（名簿から）。null は「画像なし」。自分のときは使わない */
  avatarVersion?: number | null;
  /** 画像の URL をそのまま渡す（自分の顔を出す今の 3 か所）。キーがあれば、undefined でも「画像なし」として引かない */
  src?: string;
  className: string;
  style?: CSSProperties;
}

/** uid が自分を指すか（uid の無い投稿は、ホストのオーナーのもの） */
export function isSelfPerson(person: SelfPerson, uid?: string) {
  return !uid || uid === person.uid;
}

/** 顔に出す画像の URL。自分は載っている画像、ほかの人は版があるときだけ。無ければ undefined（1 字のまま） */
export function personSrc(person: SelfPerson, uid?: string, avatarVersion?: number | null) {
  if (isSelfPerson(person, uid)) return person.src;
  return uid && person.url && typeof avatarVersion === 'number' ? person.url(uid, avatarVersion) : undefined;
}

/** 自分を渡して描く形（mjs の取り付けと試験が使う） */
export function PersonFaceView({ self: person, ...props }: PersonFaceProps & { self: SelfPerson }) {
  const { uid, name, avatarVersion, className, style } = props;
  const src = 'src' in props ? props.src : personSrc(person, uid, avatarVersion);
  return <AccountFace name={name ?? (isSelfPerson(person, uid) ? person.name : undefined)} src={src} className={className} style={style} />;
}

/** React の中で使う形。自分が替わると描き直す */
export function PersonFace(props: PersonFaceProps) {
  const person = useSyncExternalStore(subscribeSelfPerson, getSelfPerson);
  return <PersonFaceView self={person} {...props} />;
}
