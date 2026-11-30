import { useEffect, useState } from 'react';
import { ToolIcon } from './ToolIcon';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import type { SideToolsTranslation } from './translations';
import './lightbox.css';

export type ImageLightboxProps = {
  src: string;
  caption?: string;
  path?: string;
  origin?: HTMLElement;
  translate: SideToolsTranslation;
  onClose: () => void;
  copyPath: (button: HTMLButtonElement) => void;
  openPreview: () => void;
  reveal?: () => void;
  openDefault?: () => void;
  defaultAppAllowed: () => Promise<boolean>;
  download?: () => void;
};

export function ImageLightbox({ src, caption, path, origin, translate: t, onClose, copyPath, openPreview, reveal, openDefault, defaultAppAllowed, download }: ImageLightboxProps) {
  const [canOpenDefault, setCanOpenDefault] = useState(false);
  useEffect(() => {
    if (!path || !openDefault) return;
    let active = true;
    void defaultAppAllowed().then(allowed => { if (active) setCanOpenDefault(allowed); }, () => {});
    return () => { active = false; };
  }, [path, defaultAppAllowed, openDefault]);
  const close = t('dialog.closeEsc');
  const copy = t('files.menu.copyPath');
  return <Dialog label={caption || path || t('filePreview.kind.image')} opener={origin} onClose={onClose} className="side-image-lightbox">
    <Button className="btn btn-icon lb-close" data-close title={close} aria-label={close} onClick={onClose}>
      <ToolIcon name="close" />
    </Button>
    <img src={src} alt={caption ?? ''} />
    <div className="lb-cap">{caption}</div>
    <div className="lb-foot">
      {path && <>
        <div className="lb-path"><span className="lb-path-text" title={path}>{path}</span>
          <Button className="btn btn-icon lb-copy" title={copy} aria-label={copy} onClick={event => copyPath(event.currentTarget)}>
            <ToolIcon name="copy" />
          </Button></div>
        <Button className="btn lb-panel" onClick={() => { onClose(); openPreview(); }}>{t('files.menu.openInPreview')}</Button>
      </>}
      <span className="lb-gap" />
      {reveal && <Button className="btn lb-reveal" title={t('files.revealTitle')} onClick={reveal}>{t('files.menu.revealFile')}</Button>}
      {canOpenDefault && <Button className="btn lb-default" onClick={openDefault}>{t('files.menu.openDefault')}</Button>}
      {download && <Button className="btn lb-save" onClick={download}>{t('files.menu.save')}</Button>}
    </div>
  </Dialog>;
}
