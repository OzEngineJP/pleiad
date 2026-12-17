import { useEffect, useRef, useState } from 'react';
import type { MountRoot } from '../entry';
import { writeClipboard } from '../../code-copy.mjs';
import { setCommentEntry } from '../../chat-ref.mjs';
import { Button } from '../components/Button';
import { CopyGlyph } from '../components/CopyGlyph';
import { CommentGlyph } from './CommentGlyph';
import { t } from './history-text';

function CodeCopy({ host, quiet }: { host: HTMLElement; quiet: boolean }) {
  const [result, setResult] = useState<'copied' | 'selected'>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const attempt = useRef(0);
  useEffect(() => () => {
    attempt.current++;
    clearTimeout(timer.current);
  }, []);

  async function copy() {
    const pre = host.parentElement?.nextElementSibling;
    const code = pre?.firstElementChild;
    if (pre?.tagName !== 'PRE' || code?.tagName !== 'CODE') return;
    const current = ++attempt.current;
    let next: 'copied' | 'selected' = 'copied';
    try { await writeClipboard(code.textContent ?? ''); }
    catch {
      if (quiet || current !== attempt.current || !code.isConnected) return;
      const selection = code.ownerDocument.getSelection();
      if (!selection) return;
      const range = code.ownerDocument.createRange();
      range.selectNodeContents(code);
      selection.removeAllRanges();
      selection.addRange(range);
      next = 'selected';
    }
    if (quiet || current !== attempt.current) return;
    setResult(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setResult(undefined), 1800);
  }

  // コメントを付けながらモーダルのプレビューで開く（メインの会話の返事のコードだけ。出し分けは CSS の .code-comment）。
  // 図（Mermaid）の中のコピーは、図の操作（MermaidDiagram）が同じ入口を持つので出さない
  function comment(origin: HTMLElement) {
    const code = host.parentElement?.nextElementSibling?.firstElementChild;
    if (!code) return;
    origin.dispatchEvent(new CustomEvent('pleiad-chat-preview', {
      bubbles: true, detail: { what: 'code', text: code.textContent ?? '', tool: 'comment' },
    }));
  }

  const label = result === 'copied' ? t('timeline.code.copied')
    : result === 'selected' ? t('timeline.code.selected') : t('timeline.code.copy');
  const mermaid = host.closest('md-mermaid') !== null;
  // コメントの束から開き直すとき、💬 を探して押す代わりにここから頼む（web/chat-ref.mjs）
  useEffect(() => {
    const block = quiet || mermaid ? null : host.closest('.code-block');
    return block ? setCommentEntry(block, () => comment(host)) : undefined;
  }, [host, quiet, mermaid]);
  return <>
    {!quiet && !mermaid && <Button className="btn code-copy code-comment" aria-label={t('timeline.present.comment')} title={t('timeline.present.comment')}
      onClick={click => comment(click.currentTarget)}><CommentGlyph /></Button>}
    <Button className="btn code-copy" aria-label={label} title={label} onClick={copy}>
      <CopyGlyph className="i" copied={result === 'copied'} />
    </Button>
  </>;
}

// Markdown is rendered to HTML first. Mount the action when its block enters the document.
export function registerCodeCopy(makeRoot: MountRoot) {
  if (!globalThis.customElements || customElements.get('md-code-copy')) return;
  customElements.define('md-code-copy', class extends HTMLElement {
    #root?: ReturnType<MountRoot>;

    connectedCallback() {
      if (this.#root) return;
      this.#root = makeRoot(this);
      this.#root.render(<CodeCopy host={this} quiet={this.hasAttribute('data-quiet')} />);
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
