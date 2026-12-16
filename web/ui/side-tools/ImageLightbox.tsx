import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../i18n.mjs';
import { Dialog } from '../components/Dialog';
import { Preview, type PreviewFile, type PreviewHandle, type PreviewHost } from '../preview/Preview';

export type ImageLightboxProps = {
  src: string;
  caption?: string;
  path?: string;
  origin?: HTMLElement;
  /** 書き込みを分ける範囲（会話） */
  scope: string;
  /** コメントの道具を出すか（束のあるメインの会話のプレビューだけで出す） */
  comments?: boolean;
  onClose: () => void;
  openPreview: () => void;
  /** 元の画像の保存先の URL（無ければ保存は描いた画像から作る） */
  download?: string;
  reveal?: () => void;
  openDefault?: () => void;
  defaultAppAllowed: () => Promise<boolean>;
};

const SVG = /(?:\.svg(?:$|[?#]))|^data:image\/svg\+xml[;,]/i;

/** 画像を大きく見るモーダル。中身は右パネルと同じプレビューの部品（拡大・書き込み・書き出し） */
export function ImageLightbox({ src, caption, path, origin, scope, comments, onClose, openPreview, download, reveal, openDefault, defaultAppAllowed }: ImageLightboxProps) {
  const [canOpenDefault, setCanOpenDefault] = useState(false);
  const [max, setMax] = useState(false);
  const handle = useRef<PreviewHandle>(null);
  useEffect(() => {
    if (!path || !openDefault) return;
    let active = true;
    void defaultAppAllowed().then(allowed => { if (active) setCanOpenDefault(allowed); }, () => {});
    return () => { active = false; };
  }, [path, defaultAppAllowed, openDefault]);
  const name = path?.split(/[\\/]/).at(-1) || caption || t('filePreview.kind.image');
  const file = useMemo((): PreviewFile => ({
    id:path || src, name, kind:SVG.test(path || src) ? 'svg' : 'image', path, src,
  }), [path, src, name]);
  const host = useMemo((): PreviewHost => ({ download, reveal, openDefault:canOpenDefault ? openDefault : undefined }), [download, reveal, openDefault, canOpenDefault]);
  return <Dialog label={caption || name} opener={origin} onClose={onClose} className={`pv-modal${max ? ' is-max' : ''}`}
    escape={() => !handle.current?.escape()}>
    <Preview file={file} where="modal" scope={scope} comments={comments} host={host} handle={handle} win={{
      toPanel:path ? () => { onClose(); openPreview(); } : undefined,
      max:{ on:max, toggle:() => setMax(value => !value) },
      close:onClose,
    }} />
  </Dialog>;
}
