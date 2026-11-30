import { useRef, useState, type RefObject } from 'react';
import { t } from './history-text';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { ApprovalHeading, CardResult, type CardStatus } from './HistoryCard';

interface SecretRequest {
  kind: string;
  name: string;
  label?: string;
  username?: string;
  reason?: string;
  sites?: string[];
  scope?: 'all' | { folders: string[] };
  agent?: { label?: string };
}

type SecretAnswer = { username: string; password: string } | { value: string };

function PasswordField({ field, label }: { field: RefObject<HTMLInputElement | null>; label: string }) {
  const [visible, setVisible] = useState(false);
  return <div className="mp-keyrow">
    <Input ref={field} aria-label={label} type={visible ? 'text' : 'password'} autoComplete="new-password" spellCheck={false} placeholder="" />
    <Button className="btn" onClick={() => setVisible(value => !value)}>{visible ? t('apiKeys.hide') : t('apiKeys.show')}</Button>
  </div>;
}

export function SecretRequestCard(props: Parameters<typeof SecretRequestContents>[0]) {
  return <div className={props.settled ? 'm card done' : 'm card'}><SecretRequestContents {...props} /></div>;
}

export function SecretRequestContents({ request, status, settled, save, cancel }: {
  request: SecretRequest; status?: CardStatus; settled?: { text: string; at: string };
  save: (answer: SecretAnswer) => void; cancel: () => void;
}) {
  const value = useRef<HTMLInputElement>(null);
  const username = useRef<HTMLInputElement>(null);
  const { kind } = request;
  const login = kind === 'login';
  const variable = kind === 'var';
  const name = request.name || request.label || '';
  const askOptions = { name: request.label || name };
  const ask = login ? t('chat.secretRequest.ask.login', askOptions)
    : variable ? t('chat.secretRequest.ask.var', askOptions) : t('chat.secretRequest.ask.secret', askOptions);
  const mark = t('chat.secretRequest.headingMark');
  const where = login ? (request.sites ?? []).join(', ')
    : request.scope && request.scope !== 'all' ? request.scope.folders.join(', ') : t('secrets.scope.all');
  const submit = () => {
    const field = value.current;
    if (status?.sending || !field) return;
    if (!variable && !field.value) { field.focus(); return; }
    save(login ? { username: username.current!.value.trim(), password: field.value } : { value: field.value });
  };
  return <div className={settled ? 'card sr-card done' : 'card sr-card'} role="group" aria-label={`${mark} ${name}`.trim()}>
      <div className="card-head">
        {settled ? <span className="card-kind">{mark}</span> : <ApprovalHeading mark={mark} />}
        <span className="desc">{settled ? name : request.agent?.label ? t('chat.secretRequest.from', { agent: request.agent.label }) : ''}</span>
        <span className="relay-host">{where}</span>
        {settled && <span className="res" data-at={settled.at}>{`${settled.text} · ${settled.at}`}</span>}
      </div>
      {!settled && <>
        <div className="sr-body" onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            submit();
          }
        }}>
          <p className="sr-ask">{ask}</p>
          {request.reason && <p className="sr-reason">{request.reason}</p>}
          {login && <label className="mp-field"><span>{t('secrets.fields.username')}</span>
            <Input ref={username} type="text" autoComplete="off" spellCheck={false} defaultValue={request.username}
              aria-label={t('secrets.fields.username')} />
          </label>}
          <label className="mp-field"><span className={login ? undefined : 'ak-mono'}>{login ? t('secrets.fields.password') : request.name}</span>
            {variable ? <Input ref={value} className="ak-mono" type="text" autoComplete="off" spellCheck={false} aria-label={request.name} />
              : <PasswordField field={value} label={login ? t('secrets.fields.password') : request.name} />}
          </label>
        </div>
        <div className="card-actions cu-actions">
          <CardResult status={status} />
          <Button className="btn btn-quiet" disabled={Boolean(status?.sending)} onClick={() => cancel()}>{t('chat.secretRequest.cancel')}</Button>
          <Button className="btn btn-primary" disabled={Boolean(status?.sending)} onClick={submit}>{t('chat.secretRequest.save')}</Button>
        </div>
      </>}
  </div>;
}
