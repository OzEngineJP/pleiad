import { createPortal, flushSync } from 'react-dom';
import { Button } from '../components/Button';
import type { CreateRoot } from './mountContent';

export function mountPanelHandoff(root: ReturnType<CreateRoot>, host: HTMLElement, onPress: () => void) {
  const parts = {
    button: null as HTMLButtonElement | null,
    entryGlyph: null as HTMLSpanElement | null,
    closeGlyph: null as HTMLSpanElement | null,
    mark: null as HTMLSpanElement | null,
  };
  flushSync(() => root.render(createPortal(
    <Button className="panel-flier" tabIndex={-1} hidden aria-hidden="true" onClick={onPress}
      ref={node => { parts.button = node; }}>
      <span className="panel-flier-g" ref={node => { parts.entryGlyph = node; }} />
      <span className="panel-flier-g" ref={node => { parts.closeGlyph = node; }} />
      <span className="panel-flier-mark" ref={node => { parts.mark = node; }} />
    </Button>, host,
  )));
  return parts;
}
