// Absolute start and duration per request. Never pass URLs or resource names to the log.
export function reportReturn(timing, clock, operations, state) {
  const entries = [];
  const add = (step, start, end) => entries.push({
    kind:'client-rtt', command:'panel.' + timing.id + '.' + step,
    at:new Date(start).toISOString(), ms:Math.max(0, Math.round(end - start)),
    outcome:state === 'ready' ? 'ok' : 'error',
  });
  const start = performance.timeOrigin + timing.start;
  add('pageOpen', start, performance.timeOrigin + timing.opened);
  let cached = 0, fetched = 0;
  for (const item of [...clock.getEntriesByType('navigation'), ...clock.getEntriesByType('resource')]) {
    const path = new URL(item.name).pathname;
    if (/^\/_pleiad\/(assets|vendor)\//.test(path)) {
      if (item.transferSize === 0 && item.decodedBodySize > 0) cached++; else fetched++;
      continue;
    }
    const step = item.entryType === 'navigation' ? 'file' : /\/api\/(env|preview|raw)$/.exec(path)?.[1];
    if (step && item.responseEnd) add(step, clock.timeOrigin + item.startTime, clock.timeOrigin + item.responseEnd);
  }
  add('draw.cached' + cached + '.fetched' + fetched, start, performance.timeOrigin + performance.now());
  operations.reportReturn?.({ entries }).catch(() => {});
}
