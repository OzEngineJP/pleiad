// ログインの値は URL または端末で打つコマンド。ブラウザーで開くのは http(s) だけ。
export const isLoginUrl = value => /^https?:\/\//i.test(value);
