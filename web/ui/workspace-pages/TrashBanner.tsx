import { t } from '../../i18n.mjs';
import { useState } from 'react';
import { Button } from '../components/Controls';
import { ConfirmDialog } from '../patterns/ConfirmDialog';
import type { Deletion, PagesStore } from './pages-store';
import { purgeFailureText, type Notice } from './delete-page';

/** The strip under the breadcrumbs of a page that was moved to the trash while it was open: undo, or delete it for good. */
export function TrashBanner({ store, deletion, open, notify }: {
  store: PagesStore; deletion: Deletion; open: (path: string[]) => void; notify?: Notice;
}) {
  const [confirming, setConfirming] = useState(false);
  return <>
    <div className="wp-trash-banner" role="status">
      <span>{t('workspacePages.pages.inTrash')}</span>
      <span className="wp-trash-banner-acts">
        <Button type="button" className="btn" onClick={() => void store.restorePage(deletion).catch(() => notify?.(t('workspacePages.pages.restoreFailed')))}>{t('workspacePages.pages.restore')}</Button>
        <Button type="button" className="btn wp-danger-link" onClick={() => setConfirming(true)}>{t('workspacePages.actions.deletePermanently')}</Button>
      </span>
    </div>
    {confirming && <ConfirmDialog title={t('workspacePages.pages.confirmPermanentDelete')} danger
      confirmLabel={t('workspacePages.actions.deletePermanently')} onClose={() => setConfirming(false)}
      onConfirm={() => {
        setConfirming(false);
        void store.purgeTrash(deletion).then(() => {
          const landing = deletion.parentId ?? deletion.next;
          open(landing ? [landing] : []);
        }).catch(error => notify?.(purgeFailureText(error)));
      }} />}
  </>;
}
