import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { contentsHost } from './ChannelComposer';
import { ConfirmDialog } from '../patterns/ConfirmDialog';

type Loose = Record<string, any>;

type DeleteRequest = {
  record: Loose;
  channel: boolean;
  opener: HTMLElement | null;
};

type DeleteController = {
  open: (req: DeleteRequest) => void;
  onEvent: (event: Loose) => void;
  dispose: () => void;
};

function BotDeleteDialogView({ host, bind }: {
  host: Loose;
  bind: (api: { open: (req: DeleteRequest) => void; notify: (event: Loose) => void }) => void;
}) {
  const { t } = host;
  const [req, setReq] = useState<DeleteRequest | null>(null);
  const [botInfo, setBotInfo] = useState<Loose | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const seqRef = useRef(0);
  const reqRef = useRef<DeleteRequest | null>(null);
  reqRef.current = req;
  const submittingRef = useRef(false);
  submittingRef.current = submitting;

  const refresh = useCallback(async (targetId: string) => {
    const current = ++seqRef.current;
    try {
      const bot = await host.invoke('bots.get', { botId: targetId });
      if (current !== seqRef.current || submittingRef.current || !reqRef.current) return;
      setBotInfo(bot);
    } catch (e: any) {
      if (current === seqRef.current) setError(e?.message ?? String(e));
    }
  }, [host]);

  useEffect(() => {
    bind({
      open(next) {
        if (reqRef.current) return;
        seqRef.current++;
        setReq(next);
        setBotInfo(null);
        setSubmitting(false);
        setError('');
        if (!next.channel) void refresh(next.record.id);
      },
      notify(event) {
        const cur = reqRef.current;
        if (cur && !cur.channel && !submittingRef.current
          && ['botsChanged', 'running', 'waiting', 'outbox', 'routinesChanged'].includes(event?.type)) {
          void refresh(cur.record.id);
        }
      },
    });
  }, [bind, refresh]);

  if (!req) return null;

  const isChannel = req.channel;
  const info = botInfo?.deletion;
  const title = isChannel
    ? t('channels:channelDelete.title', { name: req.record.name })
    : t('channels:botDelete.title', { name: botInfo?.name ?? req.record.name });

  const bullets: string[] = [];
  if (isChannel) {
    bullets.push(t('channels:channelDelete.remove'));
  } else if (botInfo) {
    bullets.push(t('channels:botDelete.remove'));
    if (info?.conversations) bullets.push(t('channels:botDelete.conversations', { count: info.conversations }));
    if (info?.routines) bullets.push(t('channels:botDelete.routines', { count: info.routines }));
  }
  const why = !isChannel ? (info?.blockedReason ?? '') : '';
  const confirmDisabled = submitting || (!isChannel && (!botInfo || Boolean(info?.blockedReason || botInfo.plain)));

  function close() {
    if (submitting) return;
    seqRef.current++;
    setReq(null);
    setBotInfo(null);
    setError('');
  }

  async function confirm() {
    if (confirmDisabled || !req) return;
    setSubmitting(true);
    seqRef.current++;
    setError('');
    try {
      if (req.channel) await host.invoke('channels.deleteChannel', { channelId: req.record.id });
      else await host.invoke('bots.delete', { botId: req.record.id });
      setSubmitting(false);
      setReq(null);
      setBotInfo(null);
    } catch (e: any) {
      setSubmitting(false);
      setError(t('channels:botDelete.failed', { error: e?.message ?? String(e) }));
      if (!req.channel) await refresh(req.record.id);
    }
  }

  return <ConfirmDialog
    className="bot-delete-confirm"
    title={title}
    message={t('channels:botDelete.irreversible')}
    confirmLabel={submitting ? t('channels:botDelete.deleting') : t('channels:botDelete.confirm')}
    confirmDisabled={confirmDisabled}
    danger
    closable={!submitting}
    opener={req.opener}
    onClose={close}
    onConfirm={() => { void confirm(); }}
    error={error || undefined}>
    {bullets.length > 0 && <ul className="bot-delete-list">{bullets.map((text, i) => <li key={i}>{text}</li>)}</ul>}
    {why && <p className="bot-delete-why" role="status">{why}</p>}
  </ConfirmDialog>;
}

export function createDeleteConfirmation(createRoot: MountRoot, host: Loose): { onEvent: (event: Loose) => void; dispose: () => void } {
  const container = contentsHost();
  const root = createRoot(container);
  let api: { open: (req: DeleteRequest) => void; notify: (event: Loose) => void } | null = null;
  flushSync(() => root.render(<BotDeleteDialogView host={host} bind={next => { api = next; }} />));
  host.deleteBot = (bot: Loose, from: HTMLElement | null = document.activeElement as HTMLElement | null) => {
    if (!bot?.plain) api?.open({ record: bot, channel: false, opener: from ?? null });
  };
  host.deleteChannel = (row: Loose, from: HTMLElement | null = document.activeElement as HTMLElement | null) => {
    if (row?.archivedAt) api?.open({ record: row, channel: true, opener: from ?? null });
  };
  const controller: DeleteController = {
    open: req => api?.open(req),
    onEvent: event => api?.notify(event),
    dispose: () => { root.unmount(); container.remove(); },
  };
  return { onEvent: controller.onEvent, dispose: controller.dispose };
}
