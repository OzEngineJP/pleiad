// このホストの保存先・組織・改名の続きを、同じ保存先の間だけつなぐ。
export async function readPlaceStatus(request) {
  const first = await request({});
  if (first.nextOffset == null) return first;
  const result = { ...first, left: [...first.left], teams: [...first.teams] };
  if (first.move?.renamedBots) result.move = { ...first.move, renamedBots: [...first.move.renamedBots] };
  while (result.nextOffset != null) {
    const offset = result.nextOffset;
    const page = await request({ offset });
    if (page.current.id !== first.current.id || page.move?.status !== first.move?.status ||
        (page.nextOffset != null && page.nextOffset <= offset)) throw new Error('place changed');
    result.left.push(...page.left);
    result.teams.push(...page.teams);
    if (page.move?.renamedBots) result.move.renamedBots.push(...page.move.renamedBots);
    result.nextOffset = page.nextOffset;
  }
  return result;
}
