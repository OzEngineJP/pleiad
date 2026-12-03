import { Button } from '../components/Button';
import { CopyGlyph } from '../components/CopyGlyph';

type Props = {
  time: string;
  labels: { copy: string; more: string };
  onCopy?: (button: HTMLButtonElement) => void;
  onMore?: (button: HTMLButtonElement) => void;
};

export function MessageHeader({ time, labels, onCopy, onMore }: Props) {
  return <>
    {onCopy && <Button className="who-btn who-copy" aria-label={labels.copy} title={labels.copy}
      onClick={(event) => { event.stopPropagation(); onCopy(event.currentTarget); }}>
      <CopyGlyph className="copy-glyph" />
      <CopyGlyph className="copied-glyph" copied />
    </Button>}
    <span className="when">{time}</span>
    {onMore && <Button className="who-btn who-more" aria-label={labels.more} title={labels.more}
      aria-haspopup="menu" aria-expanded={false}
      onClick={(event) => { event.stopPropagation(); onMore(event.currentTarget); }}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {[5, 12, 19].map(cy => <circle key={cy} cx="12" cy={cy} r="1.3" />)}
      </svg>
    </Button>}
  </>;
}
