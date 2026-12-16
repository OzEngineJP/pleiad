import fs from 'node:fs/promises';
import path from 'node:path';
import { inspectFile } from './file-preview.mjs';
import { visualizeReferences } from '../web/visualize-reference.mjs';
import { t } from './i18n.mjs';
import { collectBundle, entryName, htmlOnlyBundle } from './viz-bundle.mjs';
import { PRESENT_MAX_BYTES, PresentFileError, describeFile, storeOriginal } from './present-file.mjs';

// Visualize の案内（エージェントに渡す）。会話の言語ごとの本文: en は skills/visualize/SKILL.md、ja は SKILL.ja.md。
// 1 つの文書として長く、表示の約束（参照の形式・特殊な印）をそのまま保つ必要があるので、辞書ではなく Skill の形のファイルで持つ
const readSkill = async name => (await fs.readFile(new URL(`../skills/visualize/${name}`, import.meta.url), 'utf8')).replace(/^---[\s\S]*?---\s*/, '');
const SKILLS = { en: await readSkill('SKILL.md'), ja: await readSkill('SKILL.ja.md') };
/** 会話の言語（ja|en）の案内。言語を持たなければ英語 */
export const visualizeInstructions = locale => SKILLS[locale] ?? SKILLS.en;

/**
 * 提示の時点で入口の HTML を確定する。検査（inspectFile）を通したファイルを小分けに読んで、
 * <dataDir>/viz-blobs/<sha256> に写す（UTF-8 も確かめる）。返す行は本文を持たず、原本の情報（file）だけを持つ。
 * 500,000,000 バイトを超えるものは写さず、パスの参照と大きさだけを持つ（画面は［保存］だけ。tooLarge）
 */
export async function prepareVisualization(ref, access, { dataDir }) {
  if (ref.error) throw new Error(ref.error);
  const { path: file, title, mode } = ref.value;
  if (!['.html', '.htm'].includes(path.extname(file).toLowerCase())) throw new Error(t('filePreview.visualize.htmlRequired'));
  const { file: real, stat } = await inspectFile(file, access);
  if (!stat.isFile()) throw new Error('unsupported file');
  const base = { kind: 'visualization', path: file, caption: title ?? path.basename(file), mode };
  const name = path.basename(real);
  if (stat.size > PRESENT_MAX_BYTES) return { ...base, file: await describeFile(real, stat, { store: 'path', name }) };
  let stored;
  try { stored = await storeOriginal(dataDir, real, { utf8: true }); }
  catch (error) {
    if (error instanceof PresentFileError && error.code === 'not-utf8') throw new Error(t('filePreview.visualize.notUtf8'));
    // 写している間に上限を超えて伸びた
    if (error instanceof PresentFileError && error.code === 'too-large') return { ...base, file: await describeFile(real, await fs.stat(real), { store: 'path', name }) };
    throw error;
  }
  return { ...base, real, stored, file: await describeFile(real, stat, { store: 'blob', stored, name }) };
}

// Serialize snapshots in response order, and drain before turnEnd. A missing or
// rejected file gets a durable error card, rather than a disappearing reference.
// dataDir は原本と可視化の束の置き場（server.mjs はいつも渡す）。入るときは、写した入口と、HTML と同じフォルダーの
// 下のファイルを束にして viz-blobs/ に書き、行に bundle を載せる（core/viz-bundle.mjs）。関連ファイルを読めなくても、入口だけの束で出す
export function createVisualizationCollector({ access, publish, dataDir }) {
  let text = '', chain = Promise.resolve(), count = 0;
  function end() {
    const refs = visualizeReferences(text); text = '';
    for (const ref of refs) {
      if (++count > 33) continue;
      const overLimit = count > 32;
      chain = chain.then(async () => {
        let payload;
        try {
          if (overLimit) throw new Error(t('filePreview.visualize.tooMany', { max: 32 }));
          const { real, stored, ...prepared } = await prepareVisualization(ref, access, { dataDir });
          payload = prepared;
          if (stored) {
            payload.bundle = await collectBundle(real, access, { dataDir, stored })
              .catch(() => htmlOnlyBundle(dataDir, { entry: entryName(real), stored, reason: 'unreadable' }).catch(() => null));
            if (!payload.bundle) delete payload.bundle;
          }
        }
        catch (e) { payload = { kind: 'visualization', caption: ref.value?.title ?? t('filePreview.visualize.caption'), error: String(e.message) }; }
        await publish({ ...payload, reference: ref.raw });
      });
      // Keep the rejection for close(), without an unhandled rejection while
      // the backend is still streaming other messages.
      chain.catch(() => {});
    }
  }
  return {
    accept(event) {
      if (event.type === 'text.delta') text += String(event.text ?? '');
      if (event.type === 'text.end') end();
    },
    // 付け直しの再生（core/adopt.mjs）の発言の終わり。旧サーバーが書き終えた分なので、集めた本文を書かずに捨てる
    discard() { text = ''; },
    async close() { end(); await chain; },
  };
}
