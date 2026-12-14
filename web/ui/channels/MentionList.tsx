// 入力欄の「@」の補完（bot とメンバー）。web/slash-skills.mjs の「/」の補完と同じ判定・同じキー・同じ面で作る。
// キー: ↑↓ で選び、Enter / Tab / クリックで確定、Esc で閉じる。Ctrl+Enter は送信のまま（keydown が false を返す）。
// 確定すると `@名前 ` まで入り、続けて本文を打てる。判定は mention-model.mjs。
// 一覧（ul.mention-list）は入力欄の箱の左端のすぐ上に出る。履歴や丸い入力欄の重なり・切り取りに入らないよう、浮く層（body）に置いて箱に合わせる。ul は早くから置き、入力欄の配線は attach で後から足す。
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, RefObject } from 'react';
import type { MountRoot } from '../entry';
import { botColorVar as colorVar } from '../../channels/bot-icon.mjs';
import { flushSync } from 'react-dom';
import { isComposingKey } from '../../keyboard.mjs';
import { t } from '../../i18n.mjs';
import { BackendMark } from '../composer/AgentCard';
import { OverlayPortal } from '../components/Popover';
import { BotFace } from './BotFace';
import { PersonFace } from '../parts/PersonFace';
import { filterCandidates as filter, mentionToken as token } from './mention-model.mjs';

// person: 組織のチャンネルの人（第 2 段 A5）。顔は PersonFace（画像か名前の 1 字）。uid はその人
type Candidate = { id: string; name: string; icon: string; backend?: string | null; you?: boolean; glyph?: boolean; person?: boolean; uid?: string; hint?: string; color?: number };
type Token = { query: string; start: number; end: number };
const mentionToken = token as unknown as (value: string, caret?: number, end?: number) => Token | null;
const filterCandidates = filter as unknown as (candidates: Candidate[], query: string) => Candidate[];

const botColorVar = colorVar as unknown as (bot: unknown) => string;

type State = {
  open: boolean;
  items: Candidate[];
  active: number;
  /** 描くたびに増える。選んだ行を見える所へ寄せる処理の合図 */
  paints: number;
  idPrefix: string;
  backendLabel: (backend: string) => string;
  pick: (index: number) => void;
  anchor: HTMLElement | null;
  /** 候補に人がいる（組織のチャンネル。第 2 段 A5）。見出しを「メンバー」にする。絞り込みで人が隠れても替えない */
  people: boolean;
};

function frameOf(anchor: HTMLElement): CSSProperties {
  const r = anchor.getBoundingClientRect();
  const narrow = window.matchMedia?.('(max-width:700px)').matches;
  const width = Math.min(r.width, window.innerWidth - r.left);
  return { left: r.left, bottom: window.innerHeight - r.top + 6, maxWidth: width, ...(narrow ? { width, minWidth: 0 } : { minWidth: Math.min(260, width) }) };
}

function useFrame(anchor: HTMLElement | null, open: boolean, paints: number) {
  const [frame, setFrame] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const update = () => setFrame((prev) => {
      const next = frameOf(anchor);
      return prev.left === next.left && prev.bottom === next.bottom && prev.width === next.width && prev.minWidth === next.minWidth && prev.maxWidth === next.maxWidth ? prev : next;
    });
    update();
    // スマホで入力欄が広がる間は左端と上端が毎コマ動く。描画前の通知で候補も同じコマに合わせる。
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => flushSync(update)) : null;
    observer?.observe(anchor);
    window.addEventListener('resize', update);
    document.addEventListener('scroll', update, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      document.removeEventListener('scroll', update, true);
    };
  }, [anchor, open, paints]);
  return frame;
}

function Item({ c, index, state, activeRef }: { c: Candidate; index: number; state: State; activeRef: RefObject<HTMLLIElement | null> }) {
  const on = index === state.active;
  // あなた・@here・@everyone・人は bot ではない。色の顔にせず、灰色の丸に字（頭文字・@）を置く。人は画像があれば画像（PersonFace）
  const isBot = !c.you && !c.glyph && !c.person;
  // click だと blur が先に走る。mousedown で取る（slash-skills と同じ）
  return <li ref={on ? activeRef : undefined} className={`it${on ? ' on' : ''}`} id={`${state.idPrefix}-option-${index}`} role="option" aria-selected={on} data-id={c.id}
    data-bot={isBot ? '1' : undefined}
    style={isBot ? ({ '--bot-color': botColorVar(c) } as CSSProperties) : undefined}
    onMouseDown={(event) => { event.preventDefault(); state.pick(index); }}>
    {isBot ? <BotFace bot={c} className="mention-av" decorative />
      : c.person ? <PersonFace uid={c.uid} name={c.name} className="mention-av you" />
        : <span className="mention-av you" aria-hidden="true">{c.icon}</span>}
    <span className="lbl">{c.name}</span>
    {c.backend && <BackendMark id={c.backend} label={state.backendLabel(c.backend)} />}
    {c.hint && <span className="hint">{c.hint}</span>}
  </li>;
}

function MentionUl({ id, label, store, listRef }: { id: string; label: string; store: Store; listRef: (node: HTMLUListElement | null) => void }) {
  const state = useSyncExternalStore(store.subscribe, store.get);
  const active = useRef<HTMLLIElement | null>(null);
  const frame = useFrame(state.anchor, state.open, state.paints);
  useLayoutEffect(() => {
    if (state.open) active.current?.scrollIntoView?.({ block: 'nearest' });
  }, [state.open, state.paints]);
  return <OverlayPortal><ul id={id} ref={listRef} className="mention-list" role="listbox" aria-label={label} hidden={!state.open} style={frame}>
    {state.open && <>
      <li className="head" role="presentation">{state.people ? t('channels:feed.mention.headPeople') : t('channels:feed.mention.head')}</li>
      {state.items.map((c, i) => <Item key={c.id} c={c} index={i} state={state} activeRef={active} />)}
    </>}
  </ul></OverlayPortal>;
}

type Store = { get: () => State; subscribe: (fn: () => void) => () => void };

export type MentionListOptions = {
  /** 候補の ul の id と、読み上げの名前 */
  id: string;
  label: string;
};

export type MentionAttach = {
  /** 編集欄（value・selectionStart / End・setRangeText を持つ。web/md-editor.mjs） */
  input: HTMLTextAreaElement;
  /** 今の候補（毎回呼ぶ） */
  candidates: () => Candidate[];
  /** 候補の要素の id の接頭辞（流れとスレッドの入力欄が同じ画面に並ぶので、重ならないようにする） */
  idPrefix?: string;
  backendLabel?: (backend: string) => string;
  /** 候補を挿入して値が変わった */
  onChange?: () => void;
};

/** 候補の ul を root に描く。ul（list）はすぐ使える。入力欄との配線は attach で足す */
export function mountMentionList(root: ReturnType<MountRoot>, { id, label }: MentionListOptions) {
  let state: State = { open: false, items: [], active: 0, paints: 0, idPrefix: 'mention', backendLabel: (b) => b, pick: () => {}, anchor: null, people: false };
  const listeners = new Set<() => void>();
  const store: Store = { get: () => state, subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; } };
  let list!: HTMLUListElement;
  const set = (patch: Partial<State>) => {
    state = { ...state, ...patch };
    flushSync(() => listeners.forEach((fn) => fn()));
  };
  flushSync(() => root.render(<MentionUl id={id} label={label} store={store} listRef={(node) => { if (node) list = node; }} />));

  function attach({ input, candidates, idPrefix = 'mention', backendLabel = (b) => b, onChange = () => {} }: MentionAttach) {
    let items: Candidate[] = [], active = 0, people = false;
    const at = () => mentionToken(input.value, input.selectionStart ?? undefined, input.selectionEnd ?? undefined);
    const isOpen = () => state.open;

    const close = () => {
      if (!isOpen()) return;
      items = [];
      set({ open: false, items: [] });
      input.removeAttribute('aria-activedescendant');
    };

    const paint = () => {
      set({ open: true, items, active, paints: state.paints + 1, idPrefix, backendLabel, pick: commit, anchor: (input.closest('.cbox') ?? input) as HTMLElement, people });
      input.setAttribute('aria-activedescendant', `${idPrefix}-option-${active}`);
    };

    const sync = () => {
      const found = at();
      if (!found) return close();
      const all = candidates();
      people = all.some((c) => c.person);
      const next = filterCandidates(all, found.query);
      if (!next.length) return close();
      if (next.length !== items.length || next.some((c, i) => c.id !== items[i]?.id)) active = 0;
      items = next;
      paint();
    };

    function commit(i: number) {
      const c = items[i];
      const found = at();
      if (!c || !found) return close();
      const suffix = input.value.slice(found.end);
      const insertion = `@${c.name}${/^\s/.test(suffix) ? '' : ' '}`;
      if (typeof input.setRangeText === 'function') input.setRangeText(insertion, found.start, found.end, 'end');
      else input.value = input.value.slice(0, found.start) + insertion + suffix;
      const caret = found.start + insertion.length + (/^\s/.test(suffix) ? 1 : 0);
      close();
      input.focus?.();
      input.setSelectionRange?.(caret, caret);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      onChange();
    }

    input.addEventListener('input', sync);
    input.addEventListener('focus', sync);
    input.addEventListener('click', sync);
    input.addEventListener('keyup', (e) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) sync(); });
    // 外れた直後に閉じるのは、一覧の行を押す間（mousedown で取るので普通は外れない）の保険。120ms のうちに入力欄へ戻って @ を打ち直していたら、開き直した一覧を閉じない
    input.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== input) close(); }, 120); });

    /** 候補が開いている間のキーを取る。取ったら true（呼び出し側は以降を処理しない） */
    const keydown = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return false;
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (!isOpen()) return false;
      if (!at()) { close(); return false; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!items.length) return true;
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        paint();
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (!items.length) return false;
        e.preventDefault();
        commit(active);
        return true;
      }
      if (e.key === 'Escape') { e.preventDefault(); close(); return true; }
      return false;
    };

    return { keydown, close, isOpen, sync };
  }

  return { list, attach };
}
