import { flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { BrowserIcon, TabCountOutline } from './BrowserIcon';
import type { CreateRoot } from './mountContent';

export function mountAddressToolbar(createRoot: CreateRoot, root: HTMLElement) {
  const view = createRoot(root);
  const bar: Record<string, HTMLElement> = {};
  const attach = (key: string) => (element: HTMLElement | null) => {
    if (element) bar[key] = element;
  };
  const button = (key: string, icon: string, label: string, className?: string, withText = false) =>
    <Button ref={attach(key)} className={className ? `bu-icon ${className}` : 'bu-icon'} title={label} aria-label={label}>
      <BrowserIcon name={icon} />{withText && <span>{label}</span>}
    </Button>;
  const edit = t('tabs:address.edit');
  flushSync(() => view.render(<>
    {button('conversation', 'back', t('tabs:address.conversation'), 'bu-conversation')}
    {button('back', 'back', t('tabs:address.back'))}
    {button('forward', 'forward', t('tabs:address.forward'), 'bu-forward')}
    {button('reload', 'reload', t('tabs:address.reload'))}
    <div ref={attach('omni')} className="bu-omni">
      {button('tree', 'tree', t('tabs:address.tree'), 'bu-tree')}
      <div ref={attach('crumbs')} className="bu-crumbs" tabIndex={0} role="button" aria-label={edit} />
      <div ref={attach('views')} className="bu-views" role="group" aria-label={t('tabs:address.view')}>
        {button('preview', 'preview', t('tabs:address.preview'), undefined, true)}
        {button('source', 'source', t('tabs:address.source'), undefined, true)}
      </div>
      <Button ref={attach('external')} className="bu-icon bu-external" title={t('browser.openExternal')} aria-label={t('browser.openExternal')} hidden>
        <BrowserIcon name="external" />
      </Button>
      <Input ref={attach('input')} className="bu-address-input" type="text" autoComplete="off" spellCheck={false}
        aria-label={edit} aria-autocomplete="list" enterKeyHint="go" hidden />
    </div>
    <Button ref={attach('display')} className="bu-display" aria-haspopup="menu" />
    <Button ref={attach('count')} className="bu-count tabn-badge">
      <TabCountOutline />
      <span ref={attach('countValue')} className="tabn-value" />
    </Button>
    {button('menu', 'more', t('tabs:address.more'), 'bu-more')}
    <div ref={attach('list')} className="bu-suggestions" role="listbox" hidden />
    <div ref={attach('error')} className="bu-address-error" role="status" hidden />
  </>));
  return { ...bar, dispose: () => view.unmount() };
}
