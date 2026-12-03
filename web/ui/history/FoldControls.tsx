import { useSyncExternalStore } from 'react';
import type { MountRoot } from '../entry';
import type { mountFold } from '../../fold.mjs';
import { Button } from '../components/Button';
import { t } from './history-text';

type Fold = ReturnType<typeof mountFold>;

export function FoldControls({ fold, more, less }: { fold: Fold; more: string; less: string }) {
  const expanded = useSyncExternalStore(fold.subscribe, fold.isOpen);
  const label = expanded ? less : more;
  return <>
    <div className="fold-fade" aria-hidden="true" onClick={fold.toggle} />
    <div className="fold-row">
      <Button ref={fold.setButton} className="fold-btn" aria-controls={fold.controls} aria-expanded={expanded}
        aria-label={label} title={label} onClick={fold.toggle}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </Button>
    </div>
  </>;
}

// Message text is inserted as sanitized Markdown HTML and can be replaced as attachments arrive.
export function registerFoldControls(makeRoot: MountRoot) {
  if (!globalThis.customElements || customElements.get('history-fold-controls')) return;
  customElements.define('history-fold-controls', class extends HTMLElement {
    #fold?: Fold;
    #root?: ReturnType<MountRoot>;

    set fold(controls: Fold) {
      this.#fold = controls;
      this.connectedCallback();
    }

    connectedCallback() {
      if (!this.isConnected || !this.#fold || this.#root) return;
      this.#root = makeRoot(this);
      this.#root.render(<FoldControls fold={this.#fold} more={t('chat.message.showMore')} less={t('chat.message.showLess')} />);
    }

    disconnectedCallback() {
      queueMicrotask(() => {
        if (this.isConnected) return;
        this.#root?.unmount();
        this.#root = undefined;
      });
    }
  });
}
