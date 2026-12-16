import { t } from '../../../i18n.mjs';
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { safeMediaUrl, type Block } from '../model';
import type { WorkspaceClient } from '../workspace-client';
import { fromBase64, toBase64 } from '../../../../core/workspace-data-core/validation.mjs';

export async function uploadAttachment(client: WorkspaceClient, pageId: string, file: File, id: string) {
  return client.request<{ id: string; name?: string }>('addAttachment', {
    id, requestId: id, pageId, name: file.name, mediaType: file.type || 'application/octet-stream',
    bytes: toBase64(new Uint8Array(await file.arrayBuffer())),
  });
}

export function Attachment({ image, attrs, client, pageId }: { image: boolean; attrs: Block['attrs']; client: WorkspaceClient; pageId: string }) {
  const [attachment, setAttachment] = useState<{ id: string; url?: string }>();
  const id = attrs?.attachmentId;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let url: string | undefined;
    if (image && client.attachmentUrls) {
      // The Plus-served browser version only allows images of its own origin (CSP img-src 'self'): a blob: URL is blocked and the
      // image shows broken. The host gives the address it serves the attachment at, and the browser fetches it with the session cookie.
      void client.request<{ url: string }>('attachmentUrl', { id, pageId }, { signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) setAttachment({ id, url: result.url }); })
        .catch(() => { if (!controller.signal.aborted) setAttachment({ id }); });
      return () => controller.abort();
    }
    void client.request<{ bytes: string; mediaType: string }>('getAttachment', { id, pageId }, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        const type = image && result.mediaType.startsWith('image/') ? result.mediaType : 'application/octet-stream';
        url = URL.createObjectURL(new Blob([Uint8Array.from(fromBase64(result.bytes))], { type }));
        setAttachment({ id, url });
      }).catch(() => { if (!controller.signal.aborted) setAttachment({ id }); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [client, id, image, pageId]);
  const url = id && attachment?.id === id ? attachment.url : safeMediaUrl(attrs?.url);
  if (!url) return <p role="status">{id && attachment?.id !== id ? t('workspacePages.editor.loadingAttachment') : t('workspacePages.editor.attachmentLoadFailed')}</p>;
  if (image) return <img className="wp-image" src={url} alt={attrs?.alt ?? attrs?.name ?? ''} />;
  return <a href={url} className="wp-page-link" download={attrs?.name ?? ''} target="_blank" rel="noreferrer">
    <Icon name="upload" />{attrs?.name || t('workspacePages.editor.openFile')}
  </a>;
}
