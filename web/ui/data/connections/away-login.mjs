// 設定の見出しで別のホストを選んでいる間の、ログインの命令の送り方（DOM に触らない。docs/specs/remote-relay.md）。
// - 起動待ちの列に並べない（target.direct）。ログインは終わるまで返らないので、列に並べると後ろの「やめる」が届かない。
// - 済んだと分からないログイン（相手が切れた・画面から離れた）は覚えておき、同じ相手の口を次に開いたときに取り消しを送る。
//   残したままだと、相手はそのアカウントのログインを時間切れまで「進行中」として断る。取り消しは試みの id が一致するものにだけ効くので、
//   ほかの画面が始めたログインは止めない。
const unfinished = new WeakMap(); // target -> Map<attempt, accountId>

/** request（起動待ちの列を持つ普段の口）を、ログインの命令だけ target.direct へ回す口にする */
export function awayLogin({ target, request }) {
  let left = unfinished.get(target);
  if (!left) unfinished.set(target, left = new Map());
  // 止まったクラウドには走っているログインが無い。取り消しのためだけに起こさない
  const cancel = async (command, args) => target.state === 'cloud-stopped' ? {} : target.direct(command, args);
  const cancelAttempt = async args => {
    const reply = await cancel('invoke', { op: 'accounts.cancel', args });
    left.delete(args.attempt);
    return reply;
  };
  for (const [attempt, id] of left) void cancelAttempt({ id, attempt }).catch(() => {});

  return (command, args, options) => {
    if (command === 'claudeLoginStart' || command === 'claudeLoginCode') return target.direct(command, args);
    if (command === 'claudeLoginCancel') return cancel(command, args);
    if (command === 'invoke' && args.op === 'accounts.cancel') return cancelAttempt(args.args);
    if (command === 'invoke' && args.op === 'accounts.login') {
      const { id, attempt } = args.args;
      left.set(attempt, id);
      return target.direct(command, args).then(reply => { left.delete(attempt); return reply; });
    }
    return request(command, args, options);
  };
}
