// 投稿の mentions の印のうち、人への @ の印（第 2 段 A4）。core/channels/mentions.mjs と画面（post.mjs）の両方が使う。
//   'you'            … ホストのオーナー（今までどおり）
//   'person:<uid>'   … オーナー以外の人（組織のメンバー）。bot の id（b…）・'you'・'here'・'everyone' と重ならない
const PERSON_PREFIX = 'person:';
/** uid の人への @ の印 */
export const personMention = (uid) => `${PERSON_PREFIX}${uid}`;
/** 人の印なら uid（でなければ null） */
export const mentionedPerson = (key) => (typeof key === 'string' && key.startsWith(PERSON_PREFIX) && key.length > PERSON_PREFIX.length ? key.slice(PERSON_PREFIX.length) : null);
