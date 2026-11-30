import { useLayoutEffect, useRef } from 'react';
import type { createRemoteSettings } from '../../../remote-settings-source.mjs';

export type RemoteSettingsSource = ReturnType<typeof createRemoteSettings>;

export function RemoteSettings({ source }: { source: RemoteSettingsSource }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!body.current) return;
    return source.attach(body.current);
  }, [source]);
  return <div ref={body} style={{ display: 'contents' }} />;
}
