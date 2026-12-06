import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Controls';
import { label } from './api';

/** Puts a link on the clipboard and says so for a moment. Without a clipboard (an old webview) nothing is drawn: the link is still in its field. */
export function CopyButton({ text, name = 'copyLink' }: { text: string; name?: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return null;
  return <Button className="btn btn-quiet wp-sharing-copy" onClick={() => {
    void navigator.clipboard.writeText(text).then(() => {
      setDone(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 2000);
    }).catch(() => {});
  }}>
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>
    <span>{done ? label('copied') : label(name)}</span>
  </Button>;
}
