// ログインの途中の、端末で打つコマンドの案内と、コールバックを取れないときの認可コードの手貼り（設定のカードと初回の案内で共有）
import { useState } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { isLoginUrl } from '../../auth-link-utils.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import type { Translate } from '../frame/types';

export function LoginBox({ backend, pending, submitCode, t }: {
  backend: { id: string; capabilities?: Record<string, any> };
  pending: { url: string; message?: string };
  submitCode: (backend: any, input: string) => Promise<boolean>;
  t: Translate;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    const input = value.trim();
    if (!input) return;
    setBusy(true);
    if (!(await submitCode(backend, input))) setBusy(false);
  }
  // ブラウザーで開く URL は入口のボタンだけで足りる。端末で打つコマンドは、どこで打つかの案内を添える。
  // 貼り戻しを受けられるバックエンドにだけ入力欄を出す（受け取る口が無いのに出すと、貼っても何も起きない欄になる）
  const message = pending.message && !isLoginUrl(pending.url) ? pending.message : '';
  const paste = Boolean(pending.message && backend.capabilities?.submitCode);
  if (!message && !paste) return null;
  return <>
    {message && <div className="auth-url">{message}</div>}
    {paste && <div className="auth-paste">
      <Input className="field" value={value} placeholder={t('settings.agents.pasteCode')}
        onChange={event => setValue(event.target.value)}
        onKeyDown={event => { if (isComposingKey(event.nativeEvent)) return; if (event.key === 'Enter') { event.preventDefault(); void submit(); } }} />
      <Button className="btn" disabled={busy} onClick={event => { event.stopPropagation(); void submit(); }}>{t('settings.agents.submitCode')}</Button>
    </div>}
  </>;
}
