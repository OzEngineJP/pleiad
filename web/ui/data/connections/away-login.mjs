// 設定の見出しで別の PC を選んでいる間の、ログインの後始末（DOM に触らない。docs/specs/remote-relay.md）。
// 済んだと分からないログイン（相手が切れた・画面から離れた）は覚えておき、同じ相手の口を次に開いたときに取り消しを送る。
// 残したままだと、相手はそのアカウントのログインを時間切れまで「進行中」として断る。取り消しは試みの id が一致するものにだけ効くので、
// ほかの画面が始めたログインは止めない。
const unfinished = new WeakMap(); // target -> Map<attempt, accountId>

/** request を、済んだと分からないログインを覚えて後で取り消す口にする */
export function awayLogin({ target, request }) {
  let left = unfinished.get(target);
  if (!left) unfinished.set(target, left = new Map());
  const cancelAttempt = async args => {
    const reply = await request('invoke', { op: 'accounts.cancel', args });
    left.delete(args.attempt);
    return reply;
  };
  for (const [attempt, id] of left) void cancelAttempt({ id, attempt }).catch(() => {});

  return (command, args, options) => {
    if (command === 'invoke' && args.op === 'accounts.cancel') return cancelAttempt(args.args);
    if (command === 'invoke' && args.op === 'accounts.login') {
      const { id, attempt } = args.args;
      left.set(attempt, id);
      return request(command, args, options).then(reply => { left.delete(attempt); return reply; });
    }
    return request(command, args, options);
  };
}
