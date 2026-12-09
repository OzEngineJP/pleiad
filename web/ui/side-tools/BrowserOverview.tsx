import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { tabFavicon } from '../../browser-icon-paths.mjs';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { useShownMotion, useShownMotionOf } from '../components/useShownMotion';
import { BrowserIcon } from './BrowserIcon';
import type { SideToolsTranslation } from './translations';

type OverviewTab = { sessionId: string; targetId: string; local?: boolean; page?: { kind: string }; favicon?: string; loading?: boolean };
export type BrowserOverviewProps = {
  tabs: OverviewTab[];
  current?: string | null;
  label: (tab: OverviewTab) => string;
  thumbnail: (tab: OverviewTab) => Promise<{ data?: string }>;
  translate: SideToolsTranslation;
  onPick: (tab: OverviewTab) => void;
  onClose: (tab: OverviewTab) => void;
  onCloseList: () => void;
  onNew: () => void;
  conversation: { picker: HTMLElement; visible: boolean; running: boolean };
};

function ConversationPicker({ picker, visible, running }: BrowserOverviewProps['conversation']) {
  const host = useRef<HTMLSpanElement>(null);
  const [mounted, setMounted] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const parent = host.current;
    if (!parent) return;
    parent.append(picker);
    setMounted(picker);
    return () => { picker.remove(); setMounted(null); };
  }, [picker]);
  useShownMotionOf(picker, visible);
  useShownMotion<HTMLSpanElement>(visible, { ref: host });
  return <>
    <span ref={host} style={{ display: 'contents' }} />
    {mounted && running ? createPortal(<RunningMark />, mounted) : null}
  </>;
}

function Thumbnail({ sessionId, targetId, load }: { sessionId: string; targetId: string; load: BrowserOverviewProps['thumbnail'] }) {
  const [data, setData] = useState<string>();
  useEffect(() => {
    let current = true;
    void load({ sessionId, targetId }).then(value => { if (current) setData(value?.data); }, () => {});
    return () => { current = false; };
  }, [sessionId, targetId, load]);
  return <img alt="" className="bu-card-preview" src={data ? `data:image/jpeg;base64,${data}` : undefined} />;
}

export function BrowserOverview({ tabs, current, label, thumbnail, translate: t, onPick, onClose, onCloseList, onNew, conversation }: BrowserOverviewProps) {
  const cards = tabs.map(tab => {
    const name = label(tab);
    const close = t('tabs:strip.close', { title: name });
    const favicon = tabFavicon(tab);
    const iconClass = `bu-favicon${tab.loading ? ' bu-loading' : ''}`;
    return <div key={JSON.stringify([tab.sessionId, tab.targetId])} className={`bu-card${tab.targetId === current ? ' on' : ''}`}>
      <Button className="bu-card-pick" onClick={() => onPick(tab)}>
        {!tab.local && <Thumbnail sessionId={tab.sessionId} targetId={tab.targetId} load={thumbnail} />}
        <div className="bu-card-label">
          {favicon ? <img src={favicon} alt="" className={iconClass} /> : <BrowserIcon name={tab.page?.kind ?? 'web'} className={iconClass} />}
          <span className="bu-card-title">{name}</span>
        </div>
      </Button>
      <Button className="bu-icon bu-card-close" title={close} aria-label={close} onClick={() => onClose(tab)}>
        <BrowserIcon name="close" />
      </Button>
    </div>;
  });
  return <>
    <div className="bu-ov-head">
      <Button className="bu-icon" title={t('tabs:strip.closeList')} aria-label={t('tabs:strip.closeList')} onClick={onCloseList}>
        <BrowserIcon name="back" />
      </Button>
      <ConversationPicker {...conversation} />
      <Button className="bu-icon" title={t('tabs:strip.new')} aria-label={t('tabs:strip.new')} onClick={onNew}>
        <BrowserIcon name="plus" />
      </Button>
    </div>
    <div className="bu-ov-cards">{cards}</div>
  </>;
}
