/** 英字で終わる名前（この PC・CLAUDE.md など）の直後に日本語の助詞が続くときだけ空白を入れる */
export function formatJaSpacing(text: string): string {
  return text.replace(/([!-~])(の|から|で|を|に|が)/g, '$1 $2');
}
