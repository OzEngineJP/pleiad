// 試験用の「失敗を差し込める」git。普段は本物の git にそのまま渡し、決めた呼び出しだけ失敗・遅延・停止させる。
// `setGitBin(process.execPath, { args: [このファイル] })` で差し替える（tests/lib/fake-git.mjs は本物を呼ばない偽物。こちらは本物のリポジトリの上で一部だけ壊す）。
//
// 環境変数（呼び出し側のプロセスで決める。Pleiad の git 呼び出しは process.env を子へ渡す）:
//   PROXY_GIT_CTL   動きを決める JSON のファイル（呼ばれるたびに読む。試験の途中で書き換えられる）
//                   { "rules": [ { "sub": "status", "has": ["--untracked-files=normal"], "exit": 1 } ] }
//                   sub はサブコマンド、has は引数に全部含まれること（部分一致ではなく完全一致の引数）、re は引数を空白で繋いだ文字列に当てる正規表現（has で選べないとき）。先に当たった規則を使う。
//                   exit: その終了コードで落ちる（既定 1）/ hang: 終わらずに生き続ける（呼び出し側の時間切れで落ちる）/ delayMs: その分だけ待ってから本物へ渡す
//   PROXY_GIT_LOG   呼ばれるたびに 1 行（引数を空白で繋いだもの）を足すファイル（何を呼んだかを見る）
//   PROXY_GIT_REAL  本物の git の実行ファイル（既定 git）
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
let at = 0;
while (argv[at] === '-c') at += 2;
const args = argv.slice(at);

let ctl = {};
try { ctl = JSON.parse(fs.readFileSync(process.env.PROXY_GIT_CTL, 'utf8')); } catch { /* 決めていない */ }
if (process.env.PROXY_GIT_LOG) { try { fs.appendFileSync(process.env.PROXY_GIT_LOG, `${args.join(' ')}\n`); } catch { /* 数えられなくても動く */ } }

const line = args.join(' ');
const rule = (ctl.rules ?? []).find(r => r.sub === args[0] && (r.has ?? []).every(x => args.includes(x)) && (!r.re || new RegExp(r.re).test(line)));
if (rule?.delayMs) await new Promise((resolve) => setTimeout(resolve, rule.delayMs));
if (rule?.hang) { setInterval(() => {}, 1 << 30); await new Promise(() => {}); }
if (rule && !rule.delayMs) process.exit(rule.exit ?? 1);

const real = spawnSync(process.env.PROXY_GIT_REAL || 'git', argv, { stdio: 'inherit', windowsHide: true });
process.exit(real.status ?? 1);
