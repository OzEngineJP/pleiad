import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';

export async function startPerfTrace(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Tracing.start', {
    categories: [
      'toplevel', 'devtools.timeline', 'blink.user_timing', 'loading', 'v8',
      'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-devtools.timeline',
    ].join(','),
    transferMode: 'ReturnAsStream',
    streamCompression: 'gzip',
  });
  return async destination => {
    const completed = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end');
    const { stream, dataLossOccurred } = await completed;
    assert(stream, 'Chromium trace stream missing');
    const file = await open(destination, 'w');
    try {
      for (;;) {
        const chunk = await cdp.send('IO.read', { handle: stream, size: 1024 * 1024 });
        await file.writeFile(Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8'));
        if (chunk.eof) break;
      }
    } finally {
      await file.close();
      await cdp.send('IO.close', { handle: stream });
      await cdp.detach();
    }
    assert(!dataLossOccurred, 'Chromium trace buffer overflowed');
  };
}
