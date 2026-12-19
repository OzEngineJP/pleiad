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
  const files = (await fs.readdir(directory)).filter(file => /\.ya?ml$/.test(file));
  const workflows = new Map(await Promise.all(files.map(async file => [file, await read(file)])));
  let callers = 0;
  function visit(file, path, granted) {
    if (path.includes(file)) throw new Error('循環する呼び出し ' + [...path, file].join(' → '));
    const workflow = workflows.get(file);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      const required = job.permissions ?? workflow.permissions;
      // 実行条件で飛ばすジョブも、呼び出し時の権限検査を受ける。
      if (path.length && required) {
        t.ok([...path, file, id].join(' → ') + ' に必要な権限を渡す',
          covers(granted, required), JSON.stringify({ granted, required }));
      }
      const child = job.uses?.match(/^\.\/\.github\/workflows\/(.+)$/)?.[1];
      if (!child) continue;
      if (child === 'test.yml') callers++;
      visit(child, [...path, file], required ?? granted);
    }
  }
  for (const file of files) visit(file, []);
  t.ok('統合試験の呼び出し元を検査した', callers > 0);
}
