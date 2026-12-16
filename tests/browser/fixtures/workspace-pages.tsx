import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createWorkspaceUiStore } from '../../../web/ui/data/ui-store.mjs';
import { createWorkspaceHttpTransport } from '../../../web/ui/data/workspace-http';
import { createPagesArea, createWorkspaceClient } from '../../../web/ui/workspace-pages';
import { Icon } from '../../../web/ui/workspace-pages/Icon';
import '../../../web/tokens.css';
import { installMarkdownMermaid } from '../../../web/md-mermaid-browser.mjs';
import { t } from '../../../web/i18n.mjs';
import { presentMermaid } from '../../../web/ui/history/MermaidDiagram';

installMarkdownMermaid(t, (targets, labels) => presentMermaid(createRoot(document.createDocumentFragment()), targets, labels));

const search = new URLSearchParams(location.search);
document.documentElement.dataset.theme = search.get('theme') ?? 'light';
const client = createWorkspaceClient(createWorkspaceUiStore({}), createWorkspaceHttpTransport());
// ?database=1: the app's database screens (entry.tsx passes the same three parts), for the tests that create a database in a page body
const databaseParts = search.has('database') ? await import('../../../web/ui/workspace-pages/database') : {};
const { List, Body } = createPagesArea({
  client, workspaceName: '制作チーム', author: '佐倉 美咲', mentionNames: ['佐倉 美咲', '田中 翔'], openPolicy: () => {},
  ...databaseParts,
});

function Fixture() {
  const [path, navigate] = useState<readonly string[]>([search.get('page') ?? '']);
  const [open, setOpen] = useState(search.has('tree'));
  const props = { path, navigate, active: true, closeList: () => setOpen(false) };
  return <div className="fixture">
    <nav aria-label="試験用の画面枠" className="fixture-rail">
      <Icon name="comment" /><Icon name="text" /><span aria-current="page"><Icon name="page" /></span>
    </nav>
    <button className="fixture-toggle" aria-label="ページの一覧を切り替える" aria-expanded={open}
      onClick={() => setOpen(!open)}><Icon name={open ? 'close' : 'list'} /></button>
    <aside className="fixture-list" data-open={open || undefined}>
      <div className="fixture-workspace">制作チーム</div>
      <List {...props} />
    </aside>
    <main className="fixture-main"><Body {...props} /></main>
  </div>;
}

createRoot(document.getElementById('fixture')!).render(<Fixture />);
