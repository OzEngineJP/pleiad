// 試験用の小さな PDF を依存なしで組み立てる（PDF の表示の確かめ用。pdfjs-dist のメジャー更新で壊れないかを見る）。
//   japanese: 日本語（フォントを埋め込まない CID フォント + 90ms-RKSJ-H。文字を取るのに cmaps が要る）
//   pages:    3 ページ（Helvetica。フォントを埋め込まないので描くのに standard_fonts が要る）
//   image:    文字の無い 1 ページ（画像だけ）
// 直接実行すると、出力先のフォルダーに .pdf として書く: node tests/lib/pdf-fixtures.mjs <フォルダー>
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

/** objects: 番号 1 から順の本文（Buffer か文字列）。1 番を Catalog にする */
function assemble(objects) {
  const chunks = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  const offsets = [];
  let length = chunks[0].length;
  objects.forEach((body, index) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`, 'latin1'), Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'), Buffer.from('\nendobj\n', 'latin1')]);
    chunks.push(chunk); length += chunk.length;
  });
  const xref = ['xref', `0 ${objects.length + 1}`, '0000000000 65535 f ', ...offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n `)].join('\n');
  chunks.push(Buffer.from(`${xref}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(chunks);
}

function stream(dictionary, data) {
  return Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]);
}

export function japaneseDocument() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    stream('', Buffer.from('BT /F1 20 Tf 20 100 Td <93fa967b8cea82cc8365834c83588367> Tj ET', 'latin1')),
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /90ms-RKSJ-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
  ];
  return assemble(objects);
}

export function pagesDocument(count = 3) {
  const words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, index) => `${4 + index * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let index = 0; index < count; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${5 + index * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    objects.push(stream('', Buffer.from(`BT /F1 24 Tf 20 100 Td (Page ${index + 1} of ${count}) Tj 0 -30 Td (${words[index % words.length]}) Tj ET`, 'latin1')));
  }
  return assemble(objects);
}

export function imageDocument() {
  const size = 16;
  const raw = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw.set([x * 16, y * 16, 255 - x * 8], (y * size + x) * 3);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>',
    stream('', Buffer.from('q 200 0 0 150 50 25 cm /Im1 Do Q', 'latin1')),
    stream(`/Type /XObject /Subtype /Image /Width ${size} /Height ${size} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`, zlib.deflateSync(raw)),
  ];
  return assemble(objects);
}

export const pdfFixtures = () => ({ 'japanese.pdf': japaneseDocument(), 'pages.pdf': pagesDocument(), 'image.pdf': imageDocument() });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node tests/lib/pdf-fixtures.mjs <folder>');
  await fs.mkdir(out, { recursive: true });
  for (const [name, data] of Object.entries(pdfFixtures())) await fs.writeFile(path.join(out, name), data);
}
