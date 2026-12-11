import { useEffect, useState } from 'react';
import { hostMediaTarget, resolveHostMediaSrc } from '../../host-media.mjs';

export type MediaScope = { hostId?: string | null; sessionId?: string | null };

/**
 * <img src> に入れる URL。手元から読むもの（ホスト 1 つ・手元の会話）は src をそのまま返す（これまでと同じ）。
 * ほかのホストの会話の /local-file・/present-body は、その会話のホストの口から取った blob の URL を返す。取れるまでは undefined、
 * 取れなければ failed（web/host-media.mjs）
 */
export function useHostMediaSrc(src: string | null | undefined, scope: MediaScope = {}) {
  const { hostId = null, sessionId = null } = scope;
  const remote = src ? hostMediaTarget(src, { hostId, sessionId }) : null;
  const [loaded, setLoaded] = useState<{ from: string; src?: string; failed?: boolean }>();
  useEffect(() => {
    if (!src || !remote) return;
    let active = true;
    resolveHostMediaSrc(src, { hostId, sessionId }).then(
      blobUrl => { if (active) setLoaded({ from: src, src: blobUrl }); },
      () => { if (active) setLoaded({ from: src, failed: true }); },
    );
    return () => { active = false; };
  }, [src, remote, hostId, sessionId]);
  if (!src || !remote) return { src: src ?? undefined, failed: false };
  const current = loaded?.from === src ? loaded : undefined;
  return { src: current?.src, failed: Boolean(current?.failed) };
}
