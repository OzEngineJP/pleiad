import { useEffect, useRef, useState } from 'react';
import { DatabaseInput, DatabaseSelect, DatabaseTextarea } from '../../components/WorkspaceDatabaseControls';
import { EditorForm } from './controls';
import { databaseTitle, displayValue, fields, isComputed, rowTitle, type Value, type ViewData } from './model';
import { writeDatabase, type DatabaseClient } from './queries';

type Format = 'csv' | 'markdown' | 'json';
const extensions: Record<Format, string> = { csv: '.csv', markdown: '.md,.markdown,.json', json: '.json' };
const formats = <><option value="csv">CSV</option><option value="markdown">Markdown</option><option value="json">構造データ（JSON）</option></>;
type CsvPreview = { headers: string[]; rows: { title: string; cells: Record<string, Value> }[];
  errors: { record: number; column?: number; message: string }[] };
type BundlePreview = { pages: number; databases: number; rows: number; dangling: string[] };

function parsedJson(source: string) {
  try { return JSON.parse(source); }
  catch { throw new Error('JSON の形式を確認してください。'); }
}

export function ImportData({ client, data, name: databaseName, parentId, onComplete }: {
  client: DatabaseClient; data: ViewData; name: string; parentId: string | null; onComplete: (message: string) => void;
}) {
  const [format, setFormat] = useState<Format>('csv');
  const [source, setSource] = useState('');
  const [name, setName] = useState('');
  const [headers, setHeaders] = useState<string[]>();
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [csv, setCsv] = useState<CsvPreview>();
  const [bundle, setBundle] = useState<BundlePreview>();
  const [revision, setRevision] = useState<number>();
  const [markdown, setMarkdown] = useState(false);
  const [fileError, setFileError] = useState('');
  const confirmation = useRef<HTMLDivElement>(null);
  const formatControl = useRef<HTMLSelectElement>(null);
  const properties = fields(data.database, data.view).filter(property => property.kind !== 'relation' && !isComputed(property));
  const previewFields = mapping.map(id => properties.find(property => property.id === id)).filter(property => property !== undefined);
  const databaseId = data.database.id;
  const packaged = format === 'json' || (format === 'markdown' && (/\.json$/i.test(name) || /^\s*\{\s*"manifest"\s*:/.test(source)));

  function reset() {
    setHeaders(undefined); setMapping([]); setCsv(undefined); setBundle(undefined); setMarkdown(false); setRevision(undefined);
  }
  function getBundle() {
    const value = parsedJson(source);
    return format === 'markdown' ? value?.manifest ?? value : value;
  }
  const ready = csv || bundle || markdown;
  const disabled = !source.trim() || !!csv?.errors.length;
  useEffect(() => { (ready ? confirmation.current : formatControl.current)?.focus(); }, [ready]);

  return <EditorForm label={ready ? '取り込む' : 'プレビュー'} disabled={disabled}
    onBack={ready ? () => { setCsv(undefined); setBundle(undefined); setMarkdown(false); } : undefined} onSave={async () => {
    if (packaged) {
      const input = { bundle: getBundle() };
      if (!bundle) {
        setBundle(await client.request('previewWorkspace', input) as BundlePreview);
        return;
      }
      await writeDatabase(client, 'importWorkspace', { ...input, parentId }, { idempotent: true });
      return onComplete(`${bundle.pages} ページを取り込みました。`);
    }
    if (format === 'markdown') {
      if (!markdown) { setMarkdown(true); return; }
      const heading = /^# (.+)$/m.exec(source)?.[1];
      const title = name.replace(/\.(md|markdown)$/i, '') || heading || '取り込んだページ';
      await writeDatabase(client, 'importMarkdown', { title, markdown: source, parentId }, { idempotent: true });
      return onComplete('Markdown をページとして取り込みました。');
    }
    const input = { databaseId, csv: source };
    if (!headers) {
      const result = await client.request('previewCsv', { ...input, headersOnly: true }) as Pick<CsvPreview, 'headers'>;
      setHeaders(result.headers);
      const used = new Set<string>();
      setMapping(result.headers.map(column => {
        const property = properties.find(item => !used.has(item.id) &&
          (item.name === column || (item.id === 'title' && /^title$/i.test(column))));
        if (property) used.add(property.id);
        return property?.id ?? null;
      }));
      return;
    }
    if (!csv) {
      const result = await client.request('previewCsv', { ...input, mapping }) as CsvPreview;
      setRevision(data.database.revision);
      setCsv(result);
      return;
    }
    try {
      const result = await writeDatabase<{ rowIds: string[] }>(client, 'importCsv',
        { ...input, mapping, ifRevision: revision }, { idempotent: true });
      onComplete(`${result.rowIds.length} 行を取り込みました。`);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'CONFLICT') reset();
      throw error;
    }
  }}>
    <div className="workspace-db-import-inputs" hidden={!!ready}>
      <label>形式<DatabaseSelect ref={formatControl} value={format} onChange={event => {
        setFormat(event.currentTarget.value as Format); setSource(''); setName(''); setFileError(''); reset();
      }}>{formats}</DatabaseSelect></label>
      <label>ファイル<DatabaseInput key={format} type="file" accept={extensions[format]}
        onChange={async event => {
          const file = event.currentTarget.files?.[0];
          if (!file) return;
          reset(); setSource(''); setFileError('');
          try { setSource((await file.text()).replace(/^\uFEFF/, '')); setName(file.name); }
          catch { setFileError('ファイルを読み込めませんでした。'); }
        }} /></label>
      {fileError && <p role="alert">{fileError}</p>}
      <label>内容を貼り付け<DatabaseTextarea rows={4} value={source} onChange={event => {
        setSource(event.currentTarget.value); setName(''); reset();
      }} /></label>
      {headers && <fieldset className="workspace-db-choice">
        <legend>CSV の列を対応付ける</legend>
        {headers.map((header, index) => <label key={index}>{header || `列 ${index + 1}`}
          <DatabaseSelect aria-label={`${header || index + 1}の取り込み先`} value={mapping[index] ?? ''} onChange={event => {
            const target = event.currentTarget.value || null;
            setMapping(mapping.map((id, at) => at === index ? target : id));
            setCsv(undefined);
          }}>
            <option value="">読み飛ばす</option>
            {properties.map(property => <option key={property.id} value={property.id}
              disabled={mapping.some((id, at) => at !== index && id === property.id)}>{property.name}</option>)}
          </DatabaseSelect>
        </label>)}
      </fieldset>}
    </div>
    {ready && <div ref={confirmation} tabIndex={-1} aria-live="polite">
      <h3>取り込み内容の確認</h3>
      {csv && <>
        <dl className="workspace-db-import-summary">
          <div><dt>取り込み元</dt><dd>{name || '貼り付けた内容'}</dd></div>
          <div><dt>取り込み先</dt><dd>{databaseName}</dd></div>
          <div><dt>追加する行</dt><dd>{csv.rows.length} 件</dd></div>
        </dl>
        {csv.errors.length ? <ul>{csv.errors.map((error, index) => <li key={index} role="alert">
          {error.record} 行目{error.column ? `、${error.column} 列目` : ''} {error.message}
        </li>)}</ul> : previewFields.length > 0 && <div className="workspace-db-scroll">
          <table className="workspace-db-import-preview" aria-label="追加する行のプレビュー">
            <thead><tr>{previewFields.map(property => <th key={property.id} scope="col">{property.name}</th>)}</tr></thead>
            <tbody>{csv.rows.slice(0, 3).map((row, index) => <tr key={index}>{previewFields.map(property => <td key={property.id}>
              {property.id === 'title' ? rowTitle(row.title) : displayValue(property, row.cells[property.id] ?? null, {})}
            </td>)}</tr>)}</tbody>
          </table>
        </div>}
      </>}
      {markdown && <p>Markdown を新しいページとして取り込みます。</p>}
      {bundle && <>
        <p>{bundle.pages} ページ、{bundle.databases} データベース、{bundle.rows} 行</p>
        {bundle.dangling.length > 0 && <p>ファイルに含まれていない参照が {bundle.dangling.length} 件あります。</p>}
      </>}
    </div>}
  </EditorForm>;
}

export function ExportData({ client, data, name, onComplete }: {
  client: DatabaseClient; data: ViewData; name: string; onComplete: (message: string) => void;
}) {
  const [format, setFormat] = useState<Format>('markdown');
  const [allRows, setAllRows] = useState(false);
  const [dependencies, setDependencies] = useState(true);
  return <EditorForm label="書き出す" onSave={async () => {
    const { database, view } = data;
    const input = { databaseId: database.id, viewId: view.id, allRows };
    let body: string;
    let suffix: string;
    let mime: string;
    if (format === 'json') {
      const bundle = await client.request('exportWorkspace', { pageIds: [database.id], includeDependencies: dependencies });
      body = JSON.stringify(bundle, null, 2); suffix = '.json'; mime = 'application/json';
    } else if (format === 'csv') {
      const result = await client.request('exportCsv', input) as { csv: string };
      body = result.csv; suffix = '.csv'; mime = 'text/csv';
    } else {
      const result = await client.request('exportMarkdown', input) as { markdown: string };
      body = result.markdown; suffix = '.md'; mime = 'text/markdown';
    }
    const href = URL.createObjectURL(new Blob([body], { type: mime + ';charset=utf-8' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = databaseTitle(name).replace(/[<>:"/\\|?*]/g, '_') + suffix;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
    onComplete('書き出しを開始しました。');
  }}>
    <label>形式<DatabaseSelect autoFocus value={format} onChange={event => setFormat(event.currentTarget.value as Format)}>
      {formats}
    </DatabaseSelect></label>
    {format === 'json'
      ? <label className="workspace-db-check"><DatabaseInput type="checkbox" checked={dependencies}
        onChange={event => setDependencies(event.currentTarget.checked)} />関係先のデータも含める</label>
      : <label>範囲<DatabaseSelect value={allRows ? 'all' : 'current'}
        onChange={event => setAllRows(event.currentTarget.value === 'all')}>
        <option value="current">現在のビュー</option><option value="all">すべての行</option>
      </DatabaseSelect></label>}
  </EditorForm>;
}
