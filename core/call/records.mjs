// 組織の止め方: 組織（チャンネルのワークスペース）の owner・admin が「この組織の通話をページに残さない」にすると、
// その後に終わった通話の知らせは keep: false になり、PC はページを作らない（既定は残す）。組織でないチャンネルは止めない。
import fs from 'node:fs/promises';
import { writeAtomic } from '../atomic-file.mjs';
export function createCallRecords({ file }) {
  let data = null;
  let writing = Promise.resolve();

  async function load() {
    if (data) return data;
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'));
      data = {
        ...raw, // 既存の記録には触れず、組織設定だけ更新する
        orgs: raw?.orgs && typeof raw.orgs === 'object' && !Array.isArray(raw.orgs) ? raw.orgs : {},
      };
    } catch (err) { if (err.code !== 'ENOENT') throw err; data = { orgs: {} }; }
    return data;
  }

  function save() {
    const text = JSON.stringify({ version: 1, calls: data.calls, orgs: data.orgs }) + '\n';
    writing = writing.catch(() => {}).then(() => writeAtomic(file, text));
    return writing;
  }

  /** その組織の通話をページに残すか（既定は残す） */
  async function keepFor(workspaceId) {
    if (!workspaceId) return true;
    return (await load()).orgs[workspaceId]?.keep !== false;
  }

  return {
    /** 組織の決まり（読む） */
    async policy(workspaceId) { return { keep: await keepFor(workspaceId) }; },

    /** 組織の決まり（書く。確かめるのは呼ぶ側の op） */
    async setPolicy(workspaceId, keep, by = null, at = Date.now()) {
      await load();
      if (keep) delete data.orgs[workspaceId];
      else data.orgs[workspaceId] = { keep: false, by, at };
      await save();
      return { keep: await keepFor(workspaceId) };
    },

    flush: () => writing,
  };
}
