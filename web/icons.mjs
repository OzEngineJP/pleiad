// 24×24 の共通線画。文字列の描画と DOM の描画で同じパスを使う。
export const COPY_PATHS = ['M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z', 'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2'];
export const copyIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${COPY_PATHS.map(d => `<path d="${d}"/>`).join('')}</svg>`;
export const checkIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
/** うまくいかなかった印（コピーできなかったメニューの行） */
export const warnIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v5M12 16v.01"/></svg>';
/** 文字を選ぶ（四隅の枠と I の形のカーソル） */
export const selectTextIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H6a2 2 0 0 0-2 2v2M16 4h2a2 2 0 0 1 2 2v2M8 20H6a2 2 0 0 1-2-2v-2M16 20h2a2 2 0 0 0 2-2v-2"/><path d="M12 8.5v7M10 8.5h4M10 15.5h4"/></svg>';
export const downloadIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M8 12l4 4 4-4M5 19h14"/></svg>';
export const trashIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>';
export const closeIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
export const backIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
// 会話とプレビューの並び。開く・広げる・並べて戻すで、同じ枠の中の仕切りを動かす
export const openInBrowserIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/></svg>';
// 右の欄で開く・閉じる（仕切られた窓）。タブの列のパネル（tab-strip.mjs の panel）と同じ絵
export const panelIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4ZM3 9.5h18M10.5 4v5.5"/></svg>';
export const shareIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4M7 11H6a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1h-1"/></svg>';
export const commentIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-10.9 6.7L4 19.5l1.3-4.6A7.5 7.5 0 1 1 20 11.5z"/><path d="M12.5 8.5v6M9.5 11.5h6"/></svg>';
export const expandIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>';
export const collapseIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10h-6V4M4 14h6v6M14 10l6-6M10 14l-6 6"/></svg>';
export const folderIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
export const fileIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h10l6 6v10H4z"/><path d="M14 4v6h6"/></svg>';
// ページのリンクのカード: データベース（表）と、ページの置き場所（この PC・Plus）。ページの画面の印（web/ui/workspace-pages/Icon.tsx）と同じ絵
export const tableIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18v14H3zM3 10h18M3 15h18M10 5v14"/></svg>';
export const monitorIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18v11H3zM9 20h6M12 16v4"/></svg>';
export const cloudIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .6-7.96A5.5 5.5 0 0 0 7.2 9.2 4.4 4.4 0 0 0 7 18z"/></svg>';
// 操作のメニューを開く「…」は、どこでも縦の 3 点（⋮）。点は太めの線で打つ
export const MORE_PATH = 'M12 5v.01M12 12v.01M12 19v.01';
export const moreIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${MORE_PATH}" stroke-width="2.6"/></svg>`;
// メインの頭の行（Chats・チャンネル・DM・スレッド・bot のページ）で共通の絵。index.html の静的な頭も同じパスを書く
// （tests/unit/main-head-icons.mjs が見比べる）。≡ は脇を開く入口、虫眼鏡は会話内の検索、✦ は題の候補
export const MENU_PATH = 'M4 7h16M4 12h16M4 17h16';
export const menuIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${MENU_PATH}"/></svg>`;
export const WAND_PATH = 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z';
// 差分の畳んだ行（隠れている行がある）の印。メニューではないので横の 3 点のまま
export const GAP_PATH = 'M5 12h.01M12 12h.01M19 12h.01';
export const gapIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${GAP_PATH}" stroke-width="2.6"/></svg>`;
// バックグラウンドの入口: 裏のコマンド・端末の絵（ターミナルの >_）
export const TERMINAL_PATHS = ['M4 5h16v14H4z', 'M7.5 10l2.5 2.5-2.5 2.5', 'M12.5 15h4'];
// git の動き: ブランチ・コミット・PR・会話のこの場所へ・›
export const BRANCH_CIRCLES = [[6.75, 5.4], [6.75, 18.6], [17.25, 8.1]];
export const BRANCH_PATH = 'M6.75 7.8v8.4M17.25 10.5c0 3.3-2.4 4.35-5.4 4.8-2.85.45-5.1 1.05-5.1 2.1';
export const branchIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${BRANCH_CIRCLES.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.4"/>`).join('')}<path d="${BRANCH_PATH}"/></svg>`;
export const prIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6.75" cy="5.4" r="2.4"/><circle cx="6.75" cy="18.6" r="2.4"/><circle cx="17.25" cy="18.6" r="2.4"/><path d="M6.75 7.8v8.4M17.25 16.2v-5.85c0-1.95-1.2-3.15-3.15-3.15h-1.8M14.4 4.65 12 7.05l2.4 2.4"/></svg>';
export const jumpIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M18.75 5.25v6a3 3 0 0 1-3 3H5.25M9.75 9l-4.5 5.25 4.5 5.25"/></svg>';
export const chevRightIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
// worktree: 退避（箱）・リンク・鍵・元へ戻す
export const archiveIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 5h17v4h-17zM5 9v10h14V9M10 13h4"/></svg>';
export const LINK_PATH = 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1';
export const linkIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${LINK_PATH}"/></svg>`;
// 画像だけの発言の印（引用の札・カードの「画像」）
export const imageIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4z"/><path d="M4 16l5-5 4 4 2-2 5 5"/><path d="M15.5 9.5h.01"/></svg>';
// 図（visualize）だけの発言の印（引用の札）: 棒グラフ
export const visualizeIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4z"/><path d="M8 15.5v-3M12 15.5V9M16 15.5v-5"/></svg>';
// コードだけの返事の印
export const codeIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>';
export const undoIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
// 会話に保存した版（その時点の写し）: 時計
export const historyIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/></svg>';

// 発言のメニューの項目の絵。メニュー（web/ui/components/Menu.tsx）は <path> だけを描くので、円も弧の path で書く。
// 返信・リアクションは投稿の道具（web/channels/post.mjs・reactions.mjs）と同じ形を共有する
export const REPLY_PATH = 'M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z';
export const REACT_PATHS = ['M3.5 13a7.5 7.5 0 1 0 15 0 7.5 7.5 0 1 0-15 0z', 'M8 15c1.6 1.7 4.4 1.7 6 0M8.6 11h.01M13.4 11h.01', 'M19.5 2.5v4M17.5 4.5h4'];
export const replyIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${REPLY_PATH}"/></svg>`;
export const reactIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${REACT_PATHS.map(d => `<path d="${d}"/>`).join('')}</svg>`;
export const forkIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0zM4 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0zM16 9a2 2 0 1 0 4 0 2 2 0 1 0-4 0z"/><path d="M6 7v10M18 11c0 4-6 3-12 6"/></svg>';
export const editIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/></svg>';
// その場で本文を直す（Channels の投稿の「編集」）: 文の行。鉛筆（編集して再送信）と見分ける。表の「テキスト」の列と同じ形
export const editTextIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 11h12M4 16h8"/></svg>';
export const resendIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5"/></svg>';
export const reportIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>';
// チャンネルの表示の切り替え: 投稿（点と行）・ボード（枠と高さの違う棒）・列・縦の一覧
export const postsViewIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>';
export const boardViewIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z"/><path d="M8 7v8M12 7v4M16 7v10"/></svg>';
export const colsLayoutIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M9 4v16M15 4v16"/></svg>';
export const rowsLayoutIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M3 9.5h18M3 15h18"/></svg>';
// 設定の歯車（外形と中の円）。外形は設定の入口（web/ui/frame/icons.tsx の GearIcon・SolidRailIcon）と同じ。bot の ⋮ の「bot の設定」で使う
export const GEAR_PATH = 'm9.5 3-.5 2a8 8 0 0 0-1.5.9l-2-.6-2.5 4.4 1.5 1.4a8 8 0 0 0 0 1.8L3 14.3l2.5 4.4 2-.6A8 8 0 0 0 9 19l.5 2h5l.5-2a8 8 0 0 0 1.5-.9l2 .6 2.5-4.4-1.5-1.4a8 8 0 0 0 0-1.8L21 9.7l-2.5-4.4-2 .6A8 8 0 0 0 15 5l-.5-2z';
export const gearIcon = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${GEAR_PATH}"/><circle cx="12" cy="12" r="3"/></svg>`;
export const plusIcon = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
