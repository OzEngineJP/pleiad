import { useState } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { Dialog, DialogClose } from '../components/Dialog';
export type ShareSource = { id: string; name: string; kind: 'screen' | 'window'; thumbnail: string };
export type CallPicker = { sources: ShareSource[] | null; onPick: (source: ShareSource) => void; onCancel: () => void };
export function SharePicker({ picker }: { picker: CallPicker | null }) {
  const [kind, setKind] = useState<'screen' | 'window'>('screen');
  const [chosen, setChosen] = useState<string | null>(null);
  if (!picker) return null;
  const list = (picker.sources ?? []).filter(s => s.kind === kind);
  const pick = (picker.sources ?? []).find(s => s.id === chosen) ?? null;
  const close = () => { setChosen(null); picker.onCancel(); };
  const tab = (value: 'screen' | 'window', label: string) => <Button className={kind === value ? 'on' : undefined} aria-pressed={kind === value}
    onClick={() => { setKind(value); setChosen(null); }}>{label}</Button>;
  return <Dialog label={t('channels:call.pickTitle')} className="chc-pick" onClose={close}>
    <div className="chc-pick-hd"><h2>{t('channels:call.pickTitle')}</h2><DialogClose onClose={close} /></div>
    <div className="seg chc-pick-seg" role="group" aria-label={t('channels:call.pickKind')}>
      {tab('screen', t('channels:call.pickScreen'))}{tab('window', t('channels:call.pickWindow'))}
    </div>
    <div className="chc-pick-list">
      {/* 一覧が届くまでは文字を出さず、届く縮小画像と同じ位置・形の骨組み（読み上げ名だけ残す） */}
      {picker.sources === null ? <DelayedWait label={t('pending.loading')}>
        {['a', 'b'].map(k => <span key={k} className="chc-src-sk" aria-hidden="true"><span className="history-line" /><span className="history-line" /></span>)}
      </DelayedWait>
        : list.length === 0 ? <p className="chc-pick-empty">{t('channels:call.pickNone')}</p>
          : list.map(s => <Button key={s.id} className={`chc-src${chosen === s.id ? ' on' : ''}`} aria-pressed={chosen === s.id}
            onClick={() => setChosen(s.id)} onDoubleClick={() => { setChosen(null); picker.onPick(s); }}>
            {s.thumbnail ? <img src={s.thumbnail} alt="" draggable={false} /> : <span className="chc-src-blank" />}
            <span className="chc-src-nm">{s.name}</span>
          </Button>)}
    </div>
    <div className="chc-pick-ft">
      <Button className="btn" onClick={close}>{t('channels:call.cancel')}</Button>
      <Button className="btn btn-primary" disabled={!pick} onClick={() => { if (pick) { setChosen(null); picker.onPick(pick); } }}>{t('channels:call.shareGo')}</Button>
    </div>
  </Dialog>;
}
