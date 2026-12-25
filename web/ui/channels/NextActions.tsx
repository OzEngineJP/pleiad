// 入力欄の上の「次の一手」（bot が出す次の依頼の候補）。一番上の 1 件を入力欄に薄く出し、Tab か押下で入れる。ほかの候補は「ほか N 件」で開く。
// 帯（div.ch-next-actions）は入力欄の箱の直前に置き、中身を React で描く。候補の取得・薄い提案の扱いは旧 web/channels/next-actions.mjs のまま。
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';
import { flushSync } from 'react-dom';
import { createSuggestion as createSuggestionRaw } from '../../composer/suggestion.mjs';
import { t } from '../../i18n.mjs';
import { inputPrefs } from '../../composer/input-prefs.mjs';
import { announce } from '../../message-actions.mjs';
import { BotFace } from './BotFace';

type Loose = Record<string, any>;
// describe など、旧 .mjs の型に載っていない口も渡すので、緩い型で呼ぶ
const createSuggestion = createSuggestionRaw as unknown as (options: Loose) => Loose;
type Bot = { name: string; color?: number } & Loose;
type Item = { id: string; botId: string; action: string; text: string; expiresAt: number; bot: Bot };
/** toBot: @ が無くても届く bot（bot との DM）。その bot の案には @ を付けない */
type Where = Loose & { channelId: string; toBot?: string | null };

const ARROW = 'M5 12h14m-6-6 6 6-6 6';
const CHEVRON = 'm6 9 6 6 6-6';
const keyOf = (where: Where | null | undefined) => where ? JSON.stringify([where.channelId, where.threadId ?? null]) : null;

function Glyph({ d }: { d: string }) {
  return <svg className="i" viewBox="0 0 24 24"><path d={d} /></svg>;
}

function Label({ item, arrow = false }: { item: Item; arrow?: boolean }) {
  const text = t('channels:nextActions.action', { name: item.bot.name, action: item.action });
  return <>
    <BotFace bot={item.bot} className="ch-next-bot" />
    <span className="ch-next-text">{text}</span>
    {arrow && <Glyph d={ARROW} />}
  </>;
}

type View = {
  current: Item | null;
  alternatives: Item[];
  expanded: boolean;
  choicesId: string;
  take: () => void;
  toggle: () => void;
  choose: (item: Item) => void;
};

const actionText = (item: Item) => t('channels:nextActions.action', { name: item.bot.name, action: item.action });

function Strip({ view }: { view: View }) {
  const { current, alternatives, expanded, choicesId } = view;
  return <>
    <div className="ch-next-line">
      <Button className="ch-next-primary" hidden={!current} title={current ? actionText(current) : undefined}
        onMouseDown={(event) => event.preventDefault()} onClick={view.take}>
        {current && <Label item={current} arrow />}
      </Button>
      <Button className="ch-next-more" hidden={!alternatives.length} aria-controls={choicesId} aria-expanded={expanded} onClick={view.toggle}>
        {t('channels:nextActions.more', { count: alternatives.length })}<Glyph d={CHEVRON} />
      </Button>
    </div>
    <div className="ch-next-choices" id={choicesId} hidden={!expanded}>
      {alternatives.map((item) => <Button key={item.id} className="ch-next-choice" title={actionText(item)} onClick={() => view.choose(item)}>
        <Label item={item} />
      </Button>)}
    </div>
  </>;
}

export function createNextActions({ createRoot, strip, host, input, box, scope, botOf, blocked }: {
  createRoot: MountRoot;
  /** 帯の入れ物（空の div。呼ぶ側が作る） */
  strip: HTMLElement;
  host: Loose;
  input: HTMLTextAreaElement;
  box: HTMLElement;
  scope: () => Where | null | undefined;
  botOf: (id: string) => Bot | null | undefined;
  blocked: () => boolean;
}) {
  strip.className = 'ch-next-actions';
  strip.hidden = true;
  box.before(strip);
  const root = createRoot(strip);
  const choicesId = `${input.id}-next-actions`;
  // 最初の 1 回は、帯が隠れたまま中身の形だけ置く（候補を引くまで何も見せない）
  flushSync(() => root.render(<Strip view={{ current: null, alternatives: [], expanded: false, choicesId, take: () => {}, toggle: () => {}, choose: () => {} }} />));

  let items: Item[] = [], selectedId: string | null = null, current: Item | null = null, key: string | null = null, revision = 0;
  let expanded = false, composing = false, taking = false;
  const enabled = () => inputPrefs(host.state?.prefs).suggestions;
  const focused = (node: Element | EventTarget | null | undefined) => node === input || strip.contains(node as Node) || (node as Element | null)?.closest?.('.cg-take')?.parentNode === box;
  const unavailable = () => !key || blocked() || composing || taking || input.disabled || input.readOnly || Boolean(input.closest('[inert]'));
  const suggestion = createSuggestion({
    prompt: input, box, t, enabled, blocked: unavailable, announce,
    touch: () => matchMedia('(pointer:coarse)').matches,
    describe: (text: string) => t('channels:nextActions.described', { name: current?.bot.name, text }),
    accept: () => void consume(true),
    dismiss: () => void consume(false),
  });

  let dead = false;
  function refresh({ preserveFade = false } = {}) {
    if (dead) return;
    if (!focused(document.activeElement) || selectedId === null) selectedId = items[0]?.id ?? null;
    current = items.find((item) => item.id === selectedId) ?? null;
    const alternatives = items.filter((item) => item !== current);
    if (!alternatives.length) expanded = false;
    strip.hidden = !enabled() || unavailable() || Boolean(input.value) || (!current && !alternatives.length);
    flushSync(() => root.render(<Strip view={{
      current, alternatives, expanded, choicesId,
      take: () => suggestion.take(),
      toggle: () => { expanded = !expanded; refresh(); },
      choose: (item) => { input.focus(); selectedId = item.id; expanded = false; refresh(); },
    }} />));
    if (preserveFade) return;
    if (suggestion.text !== (current?.text ?? null)) suggestion.set(current?.text ?? null);
    else if (current) suggestion.refresh();
  }

  function syncScope() {
    const where = scope();
    const nextKey = keyOf(where);
    if (nextKey !== key) {
      key = nextKey;
      revision++;
      items = [];
      selectedId = null;
      expanded = taking = false;
      refresh();
    }
    return where;
  }

  function put(result: Loose | null) {
    items = (result?.suggestions ?? []).flatMap((item: Loose) => {
      const bot = botOf(item.botId);
      return bot && item.expiresAt > Date.now() ? [{ ...item, bot } as Item] : [];
    });
    refresh();
  }

  async function load(event?: Where) {
    const where = syncScope();
    if (!where || (event && keyOf(event) !== key) || taking) return;
    if (!enabled()) { put(null); return; }
    const version = ++revision;
    const { channelId, threadId } = where;
    try {
      const result = await host.invoke('channels.nextActions', { channelId, threadId });
      if (version === revision && keyOf(scope()) === key) put(result);
    } catch { /* The last valid view is refreshed on reconnect. */ }
  }

  async function consume(adopt: boolean) {
    const item = current;
    const where = scope();
    if (!item || !where || keyOf(where) !== key || unavailable() || input.value) return;
    input.focus();
    taking = true;
    const version = ++revision;
    items = items.filter((candidate) => candidate !== item);
    expanded = false;
    refresh({ preserveFade: !adopt });
    const { channelId, threadId } = where;
    try {
      const result = await host.invoke('channels.nextActions', { channelId, threadId, consumeId: item.id });
      if (version !== revision || keyOf(scope()) !== key) return;
      taking = false;
      if (adopt && result.consumed && enabled() && !unavailable() && !input.value) {
        const bot = botOf(item.botId);
        if (bot) {
          input.setRangeText(`${item.botId === where.toBot ? '' : `@${bot.name} `}${item.text}`, 0, 0, 'end');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    } catch { /* A failed request leaves the candidate available to reload. */ }
    finally {
      if (version === revision) { taking = false; void load(); }
    }
  }

  input.addEventListener('compositionstart', () => { composing = true; refresh(); });
  input.addEventListener('compositionend', () => { composing = false; refresh(); });
  for (const node of [input, strip, box]) node.addEventListener('focusout', (event) => {
    if (focused((event as FocusEvent).relatedTarget as Element | null)) return;
    queueMicrotask(() => {
      if (!focused(document.activeElement)) { expanded = false; refresh(); }
    });
  });
  return {
    load,
    refresh() { syncScope(); refresh(); },
    keydown: suggestion.keydown as (e: KeyboardEvent) => boolean,
    destroy() { dead = true; root.unmount(); strip.remove(); },
  };
}
