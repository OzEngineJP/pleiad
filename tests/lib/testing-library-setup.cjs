// Testing Library の非同期の待ち（waitFor・findBy*）の既定の上限（ミリ秒）。
// 混んだ実行機では画面の束の読み込みが 1 秒を超えることがあるので、条件が満たされるまで余裕を持って待つ。
// 条件を満たせばすぐ進むので、通るときの時間は変わらない。
const { configure } = require('@testing-library/dom');

configure({ asyncUtilTimeout: 5000 });
