import fs from 'node:fs/promises';
import { parse } from 'yaml';

export const name = 'workflow-permissions';
export const title = '統合試験を呼ぶ全ジョブが試験に必要な権限を渡す';

const directory = new URL('../../.github/workflows/', import.meta.url);
const read = async file => parse(await fs.readFile(new URL(file, directory), 'utf8'));

function covers(granted, required) {
  if (granted === 'write-all') return true;
  if (typeof required === 'string') return granted === required;
  return Object.entries(required).every(([scope, level]) => {
    const available = granted === 'read-all' ? 'read' : granted?.[scope];
    return level === 'none' || available === 'write' || available === level;
  });
}

export default async function (t) {
  const test = await read('test.yml');
  let callers = 0;
  for (const file of await fs.readdir(directory)) {
    if (!/\.ya?ml$/.test(file)) continue;
    const workflow = await read(file);
    for (const [id, caller] of Object.entries(workflow.jobs)) {
      if (caller.uses !== './.github/workflows/test.yml') continue;
      callers++;
      const granted = caller.permissions ?? workflow.permissions;
      // 実行条件で飛ばすジョブも、呼び出し時の権限検査を受ける。
      for (const [job, definition] of Object.entries(test.jobs)) {
        const required = definition.permissions ?? test.permissions ?? {};
        t.ok(`${file} の ${id} は test.yml の ${job} に必要な権限を渡す`,
          covers(granted, required), JSON.stringify({ granted, required }));
      }
    }
  }
  t.ok('統合試験の呼び出し元を検査した', callers > 0);
}
