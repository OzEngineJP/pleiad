import { Fragment, useState } from 'react';
import { t } from './history-text';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { CardResult, MarkedHeading, type CardStatus } from './HistoryCard';

interface Question {
  question: string;
  header?: string;
  multiSelect?: boolean;
  custom?: boolean;
  options?: { label?: string; value?: string; description?: string; preview?: string }[];
}

type Answers = Record<string, string | string[]>;

type QuestionCardProps = {
  questions: Question[]; title?: string; host?: string; closed?: string; settled?: string; status?: CardStatus; disabled?: boolean;
  answer: (answers: Answers | null) => void; askAgain?: () => void; result?: string;
  offline?: string; settledInHeading?: boolean; openDetail?: () => void;
};

export function QuestionCard(props: QuestionCardProps) {
  return <div className={props.closed !== undefined ? 'm card closed-question' : props.settled !== undefined ? 'm card done' : 'm card'}>
    <QuestionCardContents {...props} />
  </div>;
}

export function QuestionCardContents({ questions, title = '', host, closed, settled, status, disabled, answer, askAgain, result,
  offline, settledInHeading, openDetail }: QuestionCardProps) {
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [notes, setNotes] = useState<Record<number, string>>({});
  if (!questions.length) return null;
  const entries = questions.flatMap((q, index) => {
    const parts = [...(picked[index] ?? []), ...(notes[index] ? [notes[index]] : [])];
    return parts.length ? [[q.question, q.multiSelect ? parts : parts.join(', ')] as const] : [];
  });
  const answers = Object.fromEntries(entries);
  const locked = disabled || Boolean(offline) || Boolean(status?.sending) || settled !== undefined;
  const done = settled !== undefined;
  return <div className={done ? 'card done' : offline ? 'card relay-offline' : 'card'} data-sending={status?.sending ? '1' : undefined}>
      <div className="card-head">
        {done && closed === undefined ? <span className="card-kind">{t('chat.ask.done')}</span>
          : <MarkedHeading mark={closed !== undefined ? t('chat.closedQuestion.headingMark') : t('chat.ask.headingMark')}
            text={mark => closed !== undefined ? t('chat.closedQuestion.heading', { mark }) : t('chat.ask.heading', { mark })} />}
        <span className="desc">{closed ?? title}</span>
        {host !== undefined && <span className="relay-host">{t('chat.approval.relay.host', { host })}</span>}
        {done && settledInHeading && <span className="res">{settled}</span>}
      </div>
      {questions.map((q, index) => <div key={index} className="q">
        <div className="q-text">{q.question}</div>
        <div className="q-note">{q.header ? q.header + ' · ' : ''}{q.multiSelect ? t('chat.ask.pickMany') : t('chat.ask.pickOne')}</div>
        <div className="opts">{q.options?.map((option, optionIndex) => {
          const key = String(option.value ?? option.label ?? '');
          const selected = picked[index]?.includes(key) ?? false;
          return <Fragment key={optionIndex}>
            <Button className={selected ? 'opt on' : 'opt'} data-v={key} disabled={locked} onClick={() => setPicked(old => {
              const current = old[index] ?? [];
              return { ...old, [index]: !q.multiSelect ? [key] : current.includes(key) ? current.filter(value => value !== key) : [...current, key] };
            })}>
              <span className="opt-label">{option.label}</span>
              {option.description && <span className="opt-desc">{option.description}</span>}
            </Button>
            {option.preview && <details className="opt-preview"><summary>{t('chat.ask.preview', { label: option.label })}</summary>
              <pre><code>{option.preview}</code></pre></details>}
          </Fragment>;
        })}</div>
        {!(q.custom === false && q.options?.length) && <Input className="other" disabled={locked} placeholder={t('chat.ask.other')}
          onChange={event => { const text = event.currentTarget.value.trim(); setNotes(old => ({ ...old, [index]: text })); }} />}
      </div>)}
      {!(done && settledInHeading) && <div className="card-actions">
        {!done && openDetail && <Button className="btn btn-quiet" disabled={locked} onClick={openDetail}>{t('chat.approval.relay.viewDetail')}</Button>}
        {offline && !done ? <span className="res strong" role="status">{offline}</span>
          : (!done || settled) && <CardResult status={done ? undefined : status}>{settled ?? result}</CardResult>}
        {!done && <>
          <Button className="btn" disabled={locked} onClick={() => closed !== undefined ? askAgain?.() : answer(null)}>
            {closed !== undefined ? t('chat.closedQuestion.askAgain') : t('chat.ask.skip')}
          </Button>
          <Button className="btn btn-primary" disabled={locked || Object.keys(answers).length < questions.length} onClick={() => answer(answers)}>
            {closed !== undefined ? t('chat.closedQuestion.send') : t('chat.ask.answer')}
          </Button>
        </>}
      </div>}
  </div>;
}
