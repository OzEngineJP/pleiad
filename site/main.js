import './screen.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const root = document.documentElement;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 文言は index.html の <script id="strings">（言語ごとに build-site.mjs が差し替える）
const T = JSON.parse(document.getElementById('strings').textContent);
// 画像はこのファイルからの相対で引く（英語のページは /en/ にあり、文書からの相対では届かない）
const asset = (name) => new URL(`assets/${name}`, import.meta.url).href;
const isDark = () => root.dataset.theme === 'dark';
// テーマが替わったら呼ぶ（ボタン・OS の設定のどちらから替わっても、data-theme の変化で拾う）
const onTheme = (fn) => new MutationObserver(fn).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

// 星図の札のロゴ（公式のもの。暗いテーマで色が替わるものは logoDark も渡す）
const brand = (name) => asset(`brand/${name}`);
const LG = {
  claude: { logo: brand('claude-spark-clay.svg') },
  codex: { logo: brand('openai-blossom-black.svg'), logoDark: brand('openai-blossom-white.svg') },
  antigravity: { logo: brand('antigravity-icon-full-color.svg') },
};

// ヒーローの星図。WebGL が無いか、暗いテーマの描画が遅いときは、テーマに合わせて焼いた一枚
(async () => {
  const canvas = $('.sky');
  const useStill = () => {
    $('.sky-labels')?.replaceChildren();
    const img = new Image();
    img.className = 'sky-still';
    img.alt = '';
    const pick = () => { img.src = asset(isDark() ? 'sky-dark.webp' : 'sky.webp'); };
    pick();
    onTheme(pick);
    canvas.replaceWith(img);
  };
  if (!document.createElement('canvas').getContext('webgl2')) {
    useStill();
    return;
  }
  try {
    const { initSky } = await import('./hero.js');
    initSky({
      canvas,
      labelsEl: $('.sky-labels'),
      avoid: $('.hero-copy'),
      onSlow: useStill,
      // 題は画面の模型の脇の行と同じ会話（文言は #strings の sky.*）
      labels: [
        { ...LG.antigravity, title: T['sky.coupon'], status: T['status.wait'], kind: 'wait' },
        { ...LG.codex, title: T['sky.cart'], status: T['status.run'], kind: 'run' },
        { ...LG.codex, title: T['sky.index'], status: T['status.done'], kind: 'done' },
        { ...LG.claude, title: T['sky.refund'], status: T['status.run'], kind: 'run' },
      ],
    });
  } catch (e) {
    console.warn(e);
  }
})();

// 明るい・暗いの切り替え。選んだ値は次に開いたときも使う（theme.js が head で読む）。画面ごと溶かして替える
const setTheme = (t, save) => {
  root.dataset.theme = t;
  if (save) try { localStorage.setItem('pl-theme', t); } catch { /* 保存できない環境では、このページの間だけ替える */ }
  const meta = $('meta[name="theme-color"]');
  if (meta) meta.content = t === 'dark' ? '#0d0e13' : '#f5f6fa';
};
$('.nav-theme')?.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  if (reduce || !document.startViewTransition) setTheme(next, true);
  else document.startViewTransition(() => setTheme(next, true));
});
// 自分で選んでいなければ、OS の設定の変化に合わせる
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  let saved = null;
  try { saved = localStorage.getItem('pl-theme'); } catch { /* 読めなければ OS に合わせる */ }
  if (!saved && !new URLSearchParams(location.search).get('theme')) setTheme(e.matches ? 'dark' : 'light', false);
});

// 言語の切り替え: 外を押すか Esc で閉じる
const langMenu = $('.lang');
if (langMenu) {
  document.addEventListener('click', (e) => { if (langMenu.open && !langMenu.contains(e.target)) langMenu.open = false; });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !langMenu.open) return;
    langMenu.open = false;
    $('summary', langMenu).focus();
  });
}

// ナビ: 面はヒーローを過ぎたら
const nav = $('.nav');
// ダウンロードの大きなボタン（ヒーローと終わり）が見えている間は、ナビに同じボタンを重ねない
const ctaSeen = new Map();
const ctaIo = new IntersectionObserver((entries) => {
  entries.forEach((e) => ctaSeen.set(e.target, e.isIntersecting));
  nav.classList.toggle('show-dl', ![...ctaSeen.values()].some(Boolean));
});
$$('.hero .cta, .end .cta').forEach((el) => ctaIo.observe(el));

// スクロールは 1 フレームに 1 回だけ読む
let ticking = false;
function onScroll() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    nav.classList.toggle('is-scrolled', scrollY > 24);
  });
}
addEventListener('scroll', onScroll, { passive: true });
onScroll();

// 紹介の動画。言語とテーマで 4 本から 1 本を選び、画面に近づいたら読み込み、見えている間だけ音を消して流す。
// 動きを減らす設定では流さない（再生のボタンで流せる）。テーマを替えたら、同じ位置から替えた方を流す
const film = $('.film-v');
if (film) {
  const frame = film.closest('.film-frame');
  const playBtn = $('.film-play', frame);
  const soundBtn = $('.film-sound', frame);
  const lang = root.lang.startsWith('en') ? 'en' : 'ja';
  const narrow = matchMedia('(max-width: 720px)');
  const base = () => `${film.dataset.base}${lang}-${isDark() ? 'dark' : 'light'}`;
  let fullSize = false;
  const src = () => `${base()}${narrow.matches && !fullSize ? '-720' : ''}`;
  let loaded = false;
  let inView = false;
  let held = reduce; // 人が止めた（か、動きを減らす設定で初めから止めている）
  film.muted = true;
  film.poster = `${src()}.webp`;
  const press = (btn, on) => btn.setAttribute('aria-pressed', String(on));
  press(playBtn, held);
  const sync = () => {
    if (!loaded) return;
    if (inView && !held) {
      film.play().catch(() => { held = true; press(playBtn, true); });
    } else if (!film.paused) film.pause();
  };
  const load = () => {
    const at = loaded ? film.currentTime : 0;
    film.preload = 'auto';
    film.src = `${src()}.mp4`;
    loaded = true;
    if (at) film.addEventListener('loadedmetadata', () => { film.currentTime = at; }, { once: true });
    sync();
  };
  new IntersectionObserver(([e], obs) => {
    if (!e.isIntersecting) return;
    obs.disconnect();
    if (!loaded && !reduce) load();
  }, { rootMargin: '600px 0px' }).observe(frame);
  new IntersectionObserver(([e]) => { inView = e.isIntersecting; sync(); }, { threshold: 0.35 }).observe(frame);
  playBtn.addEventListener('click', () => {
    held = !held;
    press(playBtn, held);
    if (!loaded) load(); else sync();
  });
  soundBtn.addEventListener('click', () => {
    film.muted = !film.muted;
    press(soundBtn, !film.muted);
  });
  film.addEventListener('error', () => {
    if (!loaded || !narrow.matches || fullSize) return;
    fullSize = true;
    film.poster = `${src()}.webp`;
    load();
  });
  film.addEventListener('ended', () => { held = true; press(playBtn, true); });
  const redraw = () => {
    film.poster = `${src()}.webp`;
    if (loaded) load();
  };
  narrow.addEventListener('change', redraw);
  onTheme(redraw);
}

// 出現。見えたら .in を付け、enter を知らせる（下の図はそれを合図に動き出す）
$$('.tile-copy, .dg, .devs, .night, .end > *').forEach((el) => el.setAttribute('data-reveal', ''));
const io = new IntersectionObserver((entries) => {
  entries.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in');
    io.unobserve(e.target);
    e.target.dispatchEvent(new CustomEvent('enter'));
  });
}, { threshold: 0.3 });
$$('[data-reveal]').forEach((el) => io.observe(el));

// 任せる: 使用量が満ちてから決まる。出現が落ち着いてから棒を伸ばし（1.2s）、伸び切ったら飛ばす・使うを決める
const dg = $('.dg');
if (dg) {
  dg.addEventListener('enter', async () => {
    await wait(reduce ? 0 : 500);
    dg.classList.add('is-fill');
    await wait(reduce ? 0 : 1400);
    dg.classList.add('is-decided');
  }, { once: true });
}

// 外から: 紹介の動画の「どこからでも、続きを」と同じく、1 つの機器が 別の PC → ブラウザー → スマホ と姿を変え、
// 同じ会話と承認のカードが残る。最後にスマホで「許可」を押すと、カードが結果の 1 行に畳まれる。動きを減らす設定では最後の形
const devs = $('.devs');
if (devs) {
  const at = (k) => { devs.dataset.at = k; };
  if (reduce) {
    at('phone');
    devs.classList.add('is-ask', 'is-ok');
  } else {
    devs.addEventListener('enter', async () => {
      await wait(700);
      devs.classList.add('is-ask');
      await wait(1600);
      at('web');
      await wait(1900);
      at('phone');
      await wait(1700);
      const yes = $('.ok-yes', devs);
      yes.classList.add('is-press');
      await wait(220);
      yes.classList.remove('is-press');
      devs.classList.add('is-ok');
    }, { once: true });
  }
}

// bot とルーティン: 時計を 23:00 から 07:00 まで進め、投稿はその時刻（data-at は 23:00 からの分）を過ぎたら出す。
// 動きを減らす設定では、最後の形（07:00・投稿が全部）のまま
const night = $('.night');
if (night && !reduce) {
  const clock = $('.night-time', night);
  const posts = $$('.post', night);
  const SPAN = 480; // 23:00 → 07:00
  const RUN = 6000;
  const show = (min) => {
    const m = (23 * 60 + Math.floor(min)) % (24 * 60);
    clock.textContent = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    posts.forEach((p) => p.classList.toggle('is-on', Number(p.dataset.at) <= min));
  };
  night.classList.add('is-run');
  show(0);
  posts.forEach((p) => p.classList.remove('is-on'));
  night.addEventListener('enter', async () => {
    await wait(400);
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / RUN);
      show(k * SPAN);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, { once: true });
}
