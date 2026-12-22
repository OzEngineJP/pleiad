import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileReference } from '../../web/file-reference.mjs';
import { parseTable } from '../../web/file-preview-content.mjs';
import { renderMarkdown } from '../../web/render.mjs';
import { startServer } from '../lib/server.mjs';
import { writeSessions } from '../lib/data-store.mjs';
import { TEXT_LIMIT } from '../../core/file-preview.mjs';
import { PRESENT_MAX_BYTES } from '../../core/present-file.mjs';
export const name = 'file-preview';
export const title = 'ファイル参照・作業場所・認証・表示上限・ダウンロード';

export default async function(t) {
  assert.deepEqual(fileReference('D:/日本語/a b.ts:42:9'), {path:'D:/日本語/a b.ts',line:42});
  assert.deepEqual(fileReference('./docs/readme.md#L12'), {path:'./docs/readme.md',line:12});
  assert.deepEqual(fileReference('code.mjs:42'), {path:'code.mjs',line:42});
  assert.deepEqual(fileReference('LICENSE'), {path:'LICENSE',line:null});
  assert(renderMarkdown('[code](code.mjs:42)').includes('data-file-line="42"'));
  assert.deepEqual(fileReference('file:///D:/a%20b.md'), {path:'D:/a b.md',line:null});
  assert.deepEqual(fileReference('/D:/a.md'), {path:'D:/a.md',line:null});
  for (const input of ['https://example.com/a.md','//host/a','\\\\host\\a','javascript:alert(1)','data:text/html,x','#heading','a\0.md']) assert.equal(fileReference(input),null,input);
  const markdown = renderMarkdown('[file](<D:/a b.ts:42>) [site](https://example.com)');
  assert(markdown.includes('data-file-line="42"')); assert.equal((markdown.match(/target="_blank"/g)||[]).length,1);
  t.ok('Windows・空白・日本語・行指定を保持し、Webリンクと危険なスキームを分離',true);
  assert.deepEqual(parseTable('a,b\r\n"x,y","one\ntwo"\r\n"a""b",',',').rows,[['a','b'],['x,y','one\ntwo'],['a"b','']]);
  assert.equal(parseTable('a\nb\nc',',',2).truncated,true);
  assert.deepEqual(parseTable('a\tb\n1\t2','\t').rows,[['a','b'],['1','2']]);
  t.ok('CSVの引用符・改行・TSV・表示上限を扱う',true);

  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'ply-preview-'));
  const one=path.join(scratch,'one'),two=path.join(scratch,'two'),data=path.join(scratch,'data');
  await Promise.all([one,two,data].map(p=>fs.mkdir(p)));
  await fs.writeFile(path.join(one,'日本語 file.md'),'# old workspace\n\n|a|b|\n|---|---|\n|1|2|');
  await fs.writeFile(path.join(two,'日本語 file.md'),'# new workspace');
  await fs.writeFile(path.join(one,'unsafe.html'),'<script>parent.evil=true</script><h1>Test</h1>');
  await fs.writeFile(path.join(one,'cover.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  await fs.writeFile(path.join(one,'binary.zip'),Buffer.from([0,1,2,3]));
  await fs.writeFile(path.join(one,'large.md'),'a'.repeat(8*1024*1024+1));
  await fs.writeFile(path.join(one,'empty.txt'),'');
  await fs.writeFile(path.join(one,"日本語 file's (1).txt"),'name');
  await fs.writeFile(path.join(one,'large.css'),' '.repeat(600*1024));
  await fs.writeFile(path.join(scratch,'secret.txt'),'private');
  writeSessions(data, {fixture:{cwd:two,backend:'fake',history:[{field:'cwd',at:'2026-09-15T12:00:00Z',from:one,to:two}]}});
  const server=await startServer({dataDir:data,env:{PLEIAD_BACKENDS:'fake'}});
  const origin=`http://127.0.0.1:${server.port}`,auth={headers:{cookie:`pleiad_token=${server.token}`}};
  const url=(file,extra={})=>`${origin}/file-preview?${new URLSearchParams({path:file,sessionId:'fixture',...extra})}`;
  try {
    assert.equal((await fetch(url('日本語 file.md'))).status,401);
    const old=await (await fetch(url('日本語 file.md:2',{at:'2026-09-15T11:00:00Z'}),auth)).json();
    assert.equal(old.kind,'markdown'); assert.equal(old.line,2); assert.equal(old.path,await fs.realpath(path.join(one,'日本語 file.md'))); assert(old.text.includes('old workspace'));
    const current=await (await fetch(url('日本語 file.md',{at:'2026-09-15T13:00:00Z'}),auth)).json();
    assert(current.text.includes('new workspace'));
    const ambiguous=await (await fetch(url('日本語 file.md'),auth)).json(); assert.equal(ambiguous.error.code,'cwd-unknown');
    const nested=await (await fetch(url('日本語 file.md',{base:path.join(one,'unsafe.html')}),auth)).json(); assert(nested.text.includes('old workspace'));
    t.ok('認証が必要。作業場所変更後も発言時点と文書内リンクの基準を保持',true);
    const html=await (await fetch(url(path.join(one,'unsafe.html')),auth)).json(); assert.equal(html.kind,'html'); assert(html.text.includes('<script>'));
    const svg=await (await fetch(url(path.join(one,'cover.svg')),auth)).json(); assert.equal(svg.mime,'image/svg+xml'); assert(svg.data);
    const empty=await (await fetch(url(path.join(one,'empty.txt')),auth)).json(); assert.equal(empty.text,'');
    const binary=await (await fetch(url(path.join(one,'binary.zip')),auth)).json(); assert.equal(binary.kind,'unsupported'); assert(!binary.text); assert(binary.downloadable);
    const large=await (await fetch(url(path.join(one,'large.md')),auth)).json(); assert.equal(large.kind,'unsupported'); assert(!large.text); assert(large.downloadable);
    const resource=await (await fetch(url(path.join(one,'large.css'),{resource:'1'}),auth)).json(); assert.equal(resource.kind,'unsupported'); assert(!resource.text);
    const missing=await fetch(url(path.join(one,'missing.md')),auth); assert.equal(missing.status,404); assert.equal((await missing.json()).error.code,'not-found');
    const directory=await (await fetch(url(one),auth)).json();
    assert.equal(directory.kind,'directory');
    assert.equal(directory.downloadable,false);
    assert(Array.isArray(directory.items));
    assert(directory.items.some(it=>it.name==='日本語 file.md'&&it.kind==='file'));
    assert(Array.isArray(directory.tree));
    const outsideDir=await (await fetch(url(scratch),auth)).json(); assert.equal(outsideDir.kind,'directory');
    assert(!outsideDir.items.some(item => item.name === 'data'));
    assert(!JSON.stringify(outsideDir.tree).includes('pleiad.db'));
    const outside=await (await fetch(url(path.join(scratch,'secret.txt')),auth)).json(); assert.equal(outside.text,'private');
    await fs.symlink(scratch,path.join(one,'escape'),process.platform==='win32'?'junction':'dir');
    const symlink=await (await fetch(url(path.join(one,'escape/secret.txt')),auth)).json(); assert.equal(symlink.text,'private');
    const based=await (await fetch(url('secret.txt',{base:path.join(scratch,'secret.txt')}),auth)).json(); assert.equal(based.text,'private');
    for (const target of [data, path.join(data,'pleiad.db'), path.join(one,'escape/data/pleiad.db')]) {
      const denied=await (await fetch(url(target),auth)).json(); assert.equal(denied.error.code,'protected-data');
    }
    const deniedBase=await (await fetch(url('secret.txt',{base:path.join(data,'pleiad.db')}),auth)).json(); assert.equal(deniedBase.error.code,'protected-data');
    const upload=path.join(data,'uploads','attachment.txt');
    await fs.mkdir(path.dirname(upload),{recursive:true}); await fs.writeFile(upload,'attachment');
    const attachment=await (await fetch(url(upload),auth)).json(); assert.equal(attachment.text,'attachment');
    t.ok('種類・上限・欠損と相対解決を維持し、作業場所外は許可、データ置き場はリンク経由も拒否、添付は許可',true);
    const download=await fetch(`${origin}/local-file?${new URLSearchParams({path:path.join(one,'unsafe.html'),download:'1'})}`,auth);
    assert(download.headers.get('content-disposition').startsWith('attachment')); assert.equal(download.headers.get('content-type'),'application/octet-stream');
    const named=await fetch(`${origin}/local-file?${new URLSearchParams({path:path.join(one,"日本語 file's (1).txt"),download:'1'})}`,auth);
    assert.equal(named.headers.get('content-disposition'),"attachment; filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E%20file%27s%20%281%29.txt");
    // /local-file は流して返し、範囲（Range・If-Range・HEAD）を受ける。大きさの上限は無い（メモリに載せない）
    {
      const file=path.join(one,'range.bin');
      await fs.writeFile(file,Buffer.from(Array.from({length:1000},(_,i)=>i%251)));
      const local=(headers={},method='GET',extra={})=>fetch(`${origin}/local-file?${new URLSearchParams({path:file,...extra})}`,{method,headers:{...auth.headers,...headers}});
      const whole=await local();
      const etag=whole.headers.get('etag');
      const part=await local({range:'bytes=10-19'});
      const bytes=Buffer.from(await part.arrayBuffer());
      const stale=await local({range:'bytes=10-19','if-range':'"0-0"'});
      const fresh=await local({range:'bytes=10-19','if-range':etag});
      const outside=await local({range:'bytes=5000-'});
      const head=await local({},'HEAD');
      const noAuth=await fetch(`${origin}/local-file?${new URLSearchParams({path:file})}`);
      const secret=await local({},'GET',{path:path.join(data,'pleiad.db')});
      assert(whole.status===200 && whole.headers.get('accept-ranges')==='bytes' && /^"[0-9a-f]+-[0-9a-f]+"$/.test(etag ?? '') && whole.headers.get('content-length')==='1000');
      assert(part.status===206 && part.headers.get('content-range')==='bytes 10-19/1000' && bytes.length===10 && bytes[0]===10 && bytes[9]===19);
      assert(stale.status===200 && (await stale.arrayBuffer()).byteLength===1000,'If-Range が合わなければ全体を 200 で返す');
      assert.equal(fresh.status,206);
      assert(outside.status===416 && outside.headers.get('content-range')==='bytes */1000');
      assert(head.status===200 && head.headers.get('content-length')==='1000' && (await head.text())==='');
      assert.equal(noAuth.status,401); assert.notEqual(secret.status,200);
      await fs.appendFile(file,'x');
      const changed=await local({range:'bytes=10-19','if-range':etag});
      assert(changed.status===200 && changed.headers.get('etag')!==etag,'書き換わったファイルは範囲を返さず新しい版の全体（版を混ぜない）');
      t.ok('/local-file は範囲で配る（206・416・If-Range の不一致は 200・HEAD・認証・データ置き場は断る）',true);
    }
    // 画像と PDF の情報だけの取得（中身は /local-file から範囲で読む）。500,000,000 バイトちょうどまでは表示の種類、超えたら保存だけ
    {
      const png=path.join(one,'dot.png');
      await fs.writeFile(png,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64'));
      const image=await (await fetch(url(png),auth)).json();
      assert(image.kind==='image' && !image.data && image.mime==='image/png' && image.pixels?.width===1 && image.pixels.height===1, JSON.stringify(image));
      const sizes={};
      for (const [name,size] of [['below.pdf',499_999_999],['edge.pdf',500_000_000],['over.pdf',500_000_001]]) {
        const file=path.join(one,name);
        await fs.writeFile(file,''); await fs.truncate(file,size);
        sizes[name]=await (await fetch(url(file),auth)).json();
      }
      assert(sizes['below.pdf'].kind==='pdf' && !sizes['below.pdf'].data && sizes['edge.pdf'].kind==='pdf' && sizes['edge.pdf'].size===PRESENT_MAX_BYTES);
      assert(sizes['over.pdf'].kind==='unsupported' && sizes['over.pdf'].downloadable===true && /500/.test(sizes['over.pdf'].reason ?? ''), JSON.stringify(sizes['over.pdf']));
      const tail=await fetch(`${origin}/local-file?${new URLSearchParams({path:path.join(one,'over.pdf')})}`,{headers:{...auth.headers,range:'bytes=-1'}});
      assert(tail.status===206 && tail.headers.get('content-range')==='bytes 500000000-500000000/500000001');
      await tail.arrayBuffer();
      t.ok('画像・PDF は情報だけ返し（画素数つき）、499,999,999・500,000,000 は表示、500,000,001 は保存だけ。大きいファイルも範囲で読める',true);
    }
    // HTML の表示は隔離の origin が原本を流す。8 MiB を超えても 500,000,000 バイトちょうどまでは種類を返し、原文の全文は返さない
    {
      const sizes={};
      for (const [name,size] of [['large.html',TEXT_LIMIT+1],['edge.html',PRESENT_MAX_BYTES],['over.html',PRESENT_MAX_BYTES+1]]) {
        const file=path.join(one,name);
        await fs.writeFile(file,'<!doctype html><html><body>boundary</body></html>'); await fs.truncate(file,size);
        sizes[name]=await (await fetch(url(file),auth)).json();
      }
      assert(sizes['large.html'].kind==='html' && sizes['large.html'].sourceLimited===true && !sizes['large.html'].text);
      assert(sizes['edge.html'].kind==='html' && sizes['edge.html'].sourceLimited===true && sizes['edge.html'].size===PRESENT_MAX_BYTES && !sizes['edge.html'].text);
      assert(sizes['over.html'].kind==='unsupported' && sizes['over.html'].downloadable===true && /500/.test(sizes['over.html'].reason ?? ''), JSON.stringify(sizes['over.html']));
      t.ok('HTML は 8 MiB+1・500,000,000 では本文なしの表示種類、500,000,001 は保存だけ',true);
    }
    assert.equal((await fetch(`${origin}/vendor/pdfjs/build/pdf.mjs`)).status,401);
    assert.equal((await fetch(`${origin}/vendor/pdfjs/build/pdf.mjs`,auth)).status,200);
    assert.equal((await fetch(`${origin}/vendor/pdfjs/package.json`,auth)).status,404);
    t.ok('保存は添付として配信。PDFブラウザー資源にも認証が必要',true);
  } finally {await server.stop();await fs.rm(scratch,{recursive:true,force:true});}
}
