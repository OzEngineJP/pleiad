import { t } from '../../../i18n.mjs';
import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { DatabaseButton } from '../../components/WorkspaceDatabaseControls';
import { MORE_PATH } from '../../../icons.mjs';
import { errorMessage } from './model';

const paths: Record<string, string> = {
  table: 'M4 5h16v14H4zM4 10h16M10 10v9',
  board: 'M4 5h16v14H4zM9.3 5v14M14.7 5v14',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  calendar: 'M4 6h16v14H4zM4 10h16M8 4v4m8-4v4',
  plus: 'M12 5v14M5 12h14',
  filter: 'M4 5h16l-6 7v6l-4 2v-8z',
  sort: 'M6 5v14m-3-3 3 3 3-3M12 6h8m-8 5h5m-5 5h2',
  properties: 'M7 5h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a4 4 0 0 1 4-4zm-4 5h18M10 5v5',
  more: MORE_PATH,
  expand: 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7',
  file: 'M5 3h8l6 6v12H5zM13 3v6h6',
  back: 'm14 5-7 7 7 7',
  forward: 'm10 5 7 7-7 7',
  close: 'm6 6 12 12M18 6 6 18',
  up: 'M12 19V5m-5 5 5-5 5 5',
  down: 'M12 5v14m-5-5 5 5 5-5',
  text: 'M4 6h16M4 11h12M4 16h8',
  number: 'M9 4 7 20m10-16-2 16M4 9h16M3 15h16',
  person: 'M9 7a3 3 0 1 0 6 0 3 3 0 0 0-6 0ZM5 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2',
  boolean: 'M5 5h14v14H5zm3 7 3 3 5-6',
  relation: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  rollup: 'M4 17a8 8 0 1 1 16 0zm8 0 4-6',
  formula: 'm8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18',
  time: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 4v5l4 2',
  download: 'M12 4v11m-4-4 4 4 4-4M5 19h14',
  upload: 'M12 15V4M8 8l4-4 4 4M5 19h14',
  email: 'M4 6h16v12H4zm0 0 8 7 8-7',
  phone: 'M8 3h8v18H8zm3 15h2',
  // The mock's sort marks (an arrow beside three bars) and insert marks (a box with an arrow), at 24 units
  asc: 'M7.5 19.5V4.5M3.75 8.25 7.5 4.5l3.75 3.75M14.25 6.75h3M14.25 12h4.5M14.25 17.25h6',
  desc: 'M7.5 4.5v15M3.75 15.75 7.5 19.5l3.75-3.75M14.25 6.75h6M14.25 12h4.5M14.25 17.25h3',
  insertLeft: 'M12.75 4.5H19.5v15h-6.75M9 12H2.7M5.7 9 2.7 12l3 3',
  insertRight: 'M11.25 4.5H4.5v15h6.75M15 12h6.3M18.3 9l3 3-3 3',
  hide: 'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM9.5 12a2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0-5 0zM4 4l16 16',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5',
  chevron: 'M7 9.5l5 5 5-5',
  chevronUp: 'M7 14.5l5-5 5 5',
  moreH: 'M5 12h1m5 0h1m5 0h1',
  open: 'M6 4.5h12a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5zM13.5 4.5v15',
  pencil: 'M4.5 19.5h4l10.2-10.2a2.4 2.4 0 0 0-4-4L4.5 15.5z',
  copy: 'M10.5 8.5h7.5a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-7.5a2 2 0 0 1-2-2v-7.5a2 2 0 0 1 2-2zM15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5',
  epic: 'M12 3.8l8.5 4.6-8.5 4.6-8.5-4.6zM3.5 12.8l8.5 4.6 8.5-4.6',
  icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-3.5 7.5h.01M15.5 10.5h.01M8.5 14.5c1.5 1.8 5.5 1.8 7 0',
};

export function Icon({ name }: { name: string }) {
  return <svg className="workspace-db-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={paths[name] ?? paths.text} strokeWidth={name === 'more' ? 2.6 : 1.65} />
  </svg>;
}

export function Action({ icon, label, children, className = '', ...props }: ComponentProps<typeof DatabaseButton> & {
  icon: string; label: string;
}) {
  return <DatabaseButton {...props} title={label} aria-label={label}
    className={`workspace-db-action ${children ? '' : 'workspace-db-icon-action'} ${className}`}>
    <Icon name={icon} />{children}
  </DatabaseButton>;
}

export function EditorForm({ children, onSave, onBack, backLabel = t('workspacePages.actions.back'), label = t('workspacePages.actions.apply'), disabled = false }: {
  children: ReactNode;
  onSave: () => Promise<unknown>;
  onBack?: () => void;
  backLabel?: string;
  label?: string;
  disabled?: boolean;
}) {
  const inFlight = useRef(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  return <form className="workspace-db-form" onSubmit={async event => {
    event.preventDefault();
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setWorking(true);
    setError('');
    try { await onSave(); }
    catch (failure) { setError(errorMessage(failure)); }
    finally {
      inFlight.current = false;
      setWorking(false);
    }
  }}>
    <fieldset disabled={working} className="workspace-db-fields">
      {children}
      {error && <p role="alert">{error}</p>}
      <div className="workspace-db-form-actions" data-confirm={!!onBack || undefined}>
        {onBack && <DatabaseButton onClick={onBack}>{backLabel}</DatabaseButton>}
        <DatabaseButton className="workspace-db-primary" type="submit" disabled={disabled || working}>
          {working ? t('workspacePages.actions.processing') : label}
        </DatabaseButton>
      </div>
    </fieldset>
  </form>;
}
