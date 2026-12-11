import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import {
  AVATAR_MASK_INSET, AVATAR_ZOOM, AvatarError, clampPan, clampZoom, encodeAvatar, previewRect,
} from '../../plus-avatar.mjs';
import { Input } from '../components/Input';
import { Button } from '../components/Button';
import { Menu, type MenuItem } from '../components/Menu';
import { ConfirmDialog } from '../patterns/ConfirmDialog';
import { AccountFace } from './AccountFace';
import { ArrowRightIcon, DownIcon, FileIcon, ImageIcon, MinusIcon, PlusIcon, TrashIcon, UserIcon } from './icons';
import type { AvatarActions, FrameState, Translate } from './types';

/** 顔に出す画像の URL。画像の口が無い・画像が無い（版が null）・uid が無いときは undefined（名前の 1 字のまま） */
export function avatarSrc(plus: Pick<FrameState['plus'], 'uid' | 'avatarVersion'>, avatar?: AvatarActions) {
  return avatar && plus.uid && typeof plus.avatarVersion === 'number' ? avatar.url(plus.uid, plus.avatarVersion) : undefined;
}

/** 失敗の文言（ui.json の app.frame.avatar.errors.<code>）。知らない種類は failed */
// i18n-dynamic: app.frame.avatar.errors.
function errorText(error: unknown, t: Translate) {
  const code = error instanceof AvatarError ? error.code : 'failed';
  return t(`app.frame.avatar.errors.${code}`);
}

/** 位置を合わせる枠の一辺（画素）。canvas の中の座標で、見た目の大きさは CSS が決める */
const FRAME = 320;
/** キーで動かす幅（枠の一辺に対する割合） */
const KEY_STEP = 0.02;

/** 位置を合わせる画面。選んだ画像を丸の中に収め、ずらす（ドラッグ・矢印）・大きさ（つまみ）を決めて保存すると 256×256 に縮めて送る。 */
function CropDialog({ file, name, actions, t, onClose }: { file: File; name: string | undefined; actions: AvatarActions; t: Translate; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<ImageBitmap | null>(null);
  const [view, setView] = useState<{ zoom: number; x: number; y: number }>({ zoom: AVATAR_ZOOM.initial, x: 0, y: 0 });
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; view: typeof view } | null>(null);

  const translate = useRef(t);
  translate.current = t;
  useEffect(() => {
    let alive = true;
    let bitmap: ImageBitmap | undefined;
    createImageBitmap(file).then(made => {
      if (!alive) { made.close(); return; }
      bitmap = made;
      setImage(made);
    }, () => { if (alive) setError(errorText(new AvatarError('image'), translate.current)); });
    return () => { alive = false; bitmap?.close(); };
  }, [file]);

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !image) return;
    const { dx, dy, width, height } = previewRect(image, view, FRAME);
    context.clearRect(0, 0, FRAME, FRAME);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, dx, dy, width, height);
    // 丸の外は暗くして、書き出される所（丸に外接する正方形のうち丸の中）を見せる
    const radius = FRAME * (0.5 - AVATAR_MASK_INSET);
    context.save();
    context.fillStyle = 'rgb(0 0 0 / 0.45)';
    context.beginPath();
    context.rect(0, 0, FRAME, FRAME);
    context.arc(FRAME / 2, FRAME / 2, radius, 0, Math.PI * 2);
    context.fill('evenodd');
    context.restore();
  }, [image, view]);

  const move = (x: number, y: number, zoom = view.zoom) => {
    if (!image) return;
    const pan = clampPan({ x, y }, image, zoom);
    setView({ zoom: clampZoom(zoom), ...pan });
  };
  const rendered = () => canvas.current?.getBoundingClientRect().width || FRAME;
  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!image) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view };
  };
  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const size = rendered();
    move(start.view.x + (event.clientX - start.x) / size, start.view.y + (event.clientY - start.y) / size, start.view.zoom);
  };
  const onPointerEnd = (event: PointerEvent<HTMLCanvasElement>) => {
    if (drag.current?.id === event.pointerId) drag.current = null;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const step = { ArrowLeft: [-KEY_STEP, 0], ArrowRight: [KEY_STEP, 0], ArrowUp: [0, -KEY_STEP], ArrowDown: [0, KEY_STEP] }[event.key];
    if (!step) return;
    event.preventDefault();
    move(view.x + step[0], view.y + step[1]);
  };

  const save = async () => {
    if (!image || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await actions.set(await encodeAvatar(image, view));
      onClose();
    } catch (failure) {
      setError(errorText(failure, t));
      setSaving(false);
    }
  };

  return <ConfirmDialog title={t('app.frame.avatar.cropTitle')} confirmLabel={t('app.frame.avatar.save')} onConfirm={() => { void save(); }}
    confirmDisabled={!image || saving} onClose={saving ? undefined : onClose} closable={!saving} error={error} className="avatar-crop-dialog">
    <div className="avatar-crop">
      <canvas ref={canvas} className="avatar-crop-canvas" width={FRAME} height={FRAME} tabIndex={0} role="img"
        aria-label={t('app.frame.avatar.cropHint', { name: name ?? '' })}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onKeyDown={onKeyDown} />
      <div className="avatar-crop-zoom">
        <MinusIcon />
        <Input type="range" className="avatar-crop-range" aria-label={t('app.frame.avatar.zoom')} min={AVATAR_ZOOM.min} max={AVATAR_ZOOM.max} step={AVATAR_ZOOM.step}
          value={view.zoom} disabled={!image} onChange={(event: ChangeEvent<HTMLInputElement>) => move(view.x, view.y, Number(event.currentTarget.value))} />
        <PlusIcon />
      </div>
    </div>
  </ConfirmDialog>;
}

/** 削除の確かめ。画像 → 名前の 1 字、を絵で見せる。 */
function DeleteDialog({ name, src, actions, t, onClose }: { name: string | undefined; src?: string; actions: AvatarActions; t: Translate; onClose: () => void }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try { await actions.remove(); onClose(); } catch (failure) { setError(errorText(failure, t)); setBusy(false); }
  };
  return <ConfirmDialog title={t('app.frame.avatar.deleteTitle')} message={t('app.frame.avatar.deleteMessage')} danger
    confirmLabel={t('app.frame.avatar.delete')} confirmDisabled={busy} onConfirm={() => { void remove(); }} onClose={busy ? undefined : onClose} closable={!busy} error={error}>
    <div className="avatar-delete-pair" aria-hidden="true">
      <AccountFace name={name} src={src} className="avatar-lg" />
      <ArrowRightIcon />
      <AccountFace name={name} className="avatar-lg" />
    </div>
  </ConfirmDialog>;
}

/** 失敗を伝えるだけの小さな画面（Google の写真が無いときなど） */
function ErrorDialog({ message, t, onClose }: { message: string; t: Translate; onClose: () => void }) {
  return <ConfirmDialog title={t('app.frame.avatar.errorTitle')} message={message} confirmLabel={t('dialog.close')} onConfirm={onClose} onClose={onClose} />;
}

export interface AvatarFlow {
  /** 画像のファイルを選ぶ窓を開く */
  pickFile: () => void;
  /** ログインの Google の写真を写す */
  useGoogle: () => void;
  /** 削除の確かめを出す */
  askDelete: () => void;
  /** 一度の操作が動いているあいだ true */
  busy: boolean;
  /** 隠したファイル欄と、位置合わせ・削除・失敗の画面。使う側が 1 度だけ描く */
  element: ReactNode;
}

/**
 * プロフィール画像の操作（ファイル・Google の写真・削除）と、それに要る画面。アカウントのメニューと設定の行が同じものを使う。
 * actions が無い（画像を持たない Plus・ログインしていない）ときは何もしない。
 */
export function useAvatarFlow({ actions, name, src, t }: { actions: AvatarActions | undefined; name: string | undefined; src?: string; t: Translate }): AvatarFlow {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.currentTarget.files?.[0];
    event.currentTarget.value = ''; // 同じファイルをもう一度選べるように
    if (picked) setFile(picked);
  };
  const element = actions && <>
    <Input ref={input} type="file" accept="image/*" hidden tabIndex={-1} aria-hidden="true" onChange={onFile} />
    {file && <CropDialog file={file} name={name} actions={actions} t={t} onClose={() => setFile(null)} />}
    {deleting && <DeleteDialog name={name} src={src} actions={actions} t={t} onClose={() => setDeleting(false)} />}
    {message && <ErrorDialog message={message} t={t} onClose={() => setMessage(undefined)} />}
  </>;
  return {
    pickFile: () => input.current?.click(),
    useGoogle: () => {
      if (!actions || busy) return;
      setBusy(true);
      void actions.google().catch(error => setMessage(errorText(error, t))).finally(() => setBusy(false));
    },
    askDelete: () => setDeleting(true),
    busy,
    element,
  };
}

/**
 * 設定 › Pleiad Plus のアカウントの行の「画像を変える」（ファイル・Google の写真）と「削除」（画像があるときだけ）。
 * 画像の口が無い Plus・ログインしていないときは何も出さない。lead は同じ並びの先頭に置くもの（設定の行の「名前を変える」）。
 */
export function AvatarControls({ actions, hasImage, googlePhoto, name, src, lead, t }: {
  actions: AvatarActions; hasImage: boolean; googlePhoto: boolean; name: string | undefined; src?: string; lead?: ReactNode; t: Translate;
}) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const flow = useAvatarFlow({ actions, name, src, t });
  const items: MenuItem[] = [{ label: t('app.frame.avatar.chooseFile'), icon: <FileIcon />, onClick: flow.pickFile }];
  if (googlePhoto) items.push({ label: t('app.frame.avatar.useGoogle'), icon: <UserIcon />, disabled: flow.busy, onClick: flow.useGoogle });
  return <span className="avatar-controls">
    {lead}
    <Button className="btn" data-fk="avatarChange" aria-haspopup="menu" aria-expanded={trigger !== null} onClick={event => setTrigger(event.currentTarget)}>
      <ImageIcon />{t('app.frame.avatar.changeShort')}<DownIcon />
    </Button>
    {hasImage && <Button className="btn danger" data-fk="avatarDelete" onClick={flow.askDelete}><TrashIcon />{t('app.frame.avatar.delete')}</Button>}
    {trigger && <Menu label={t('app.frame.avatar.changeShort')} items={items} anchor={{ x: 0, y: 0, beside: trigger }} opener={trigger} onClose={() => setTrigger(null)} />}
    {flow.element}
  </span>;
}
