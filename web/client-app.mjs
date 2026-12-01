// 入口（client.mjs）と、それを分けた配線（client-wire/*.mjs）が共有する名前の表。
// 分ける前は client.mjs の最上位の const・let・function だった名前を、ここの項目として持つ。
// 配線は client.mjs が順に呼ぶ（wireX()）。呼ぶ順が、元の最上位の文の順。
export const app = {};
