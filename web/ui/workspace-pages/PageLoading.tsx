import type { ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { DelayedWait } from '../components/DelayedWait';
import { StorageBanner } from '../storage/StorageBanner';
import { Icon } from './Icon';
import { BackToChat } from './BackToChat';
import type { StorageHooks } from './editor/PageEditor';

/** ページの読み込み。見出し行と本文の列を先に置き、字の位置にチャットと同じ帯を出す（文字は読み上げ名だけ）。 */
export function PageLoading({ listOpener, title, storage, hostName }: { listOpener?: ReactNode; title?: string; storage?: StorageHooks; hostName?: string }) {
  const line = (className: string) => <span className={`history-line ${className}`} />;
  return <div className="wp-editor wp-loading">
    <header className="wp-top">{listOpener}
      {hostName ? <span className="wp-crumbs wp-host-crumbs">
        <span className="wp-crumb wp-crumb-home"><Icon name="monitor" /><span>{hostName}</span></span>
      </span> : <strong>{title ? <span className="wp-load-known">{title}</span> : line('wp-load-heading')}</strong>}
      <BackToChat />
    </header>
    {storage && <StorageBanner client={storage.client} openStorage={storage.open} />}
    <DelayedWait label={t('workspacePages.pages.loading')}>
      <div className="wp-scroll" aria-hidden="true">
        <article className="wp-document">
          <h1>{line('wp-load-title')}</h1>
          <div className="wp-meta"><span className="wp-avatar wp-load-avatar"><span className="history-line" /></span>{line('wp-load-meta')}</div>
          <div className="wp-blocks">
            <div className="wp-block"><p>{line('wp-load-paragraph-a')}</p></div>
            <div className="wp-block"><p>{line('wp-load-paragraph-b')}</p></div>
            <div className="wp-block"><p>{line('wp-load-paragraph-c')}</p></div>
          </div>
        </article>
      </div>
    </DelayedWait>
  </div>;
}
