const {join} = require('node:path');
const {writeFile} = require('node:fs/promises');
const {setTimeout: sleep} = require('node:timers/promises');

// Use the panel's real onReceive listener, page server and Markdown renderer.
module.exports = async function({browser,check,origin,setRoute}) {
  const {createFixture} = await import('../unit/pages-routes.mjs');
  const f = await createFixture('0123456789ab');
  const page = await browser.newPage();
  try {
    f.sessions.one = f.sessions.alpha;
    const file = join(f.cwd,'actual.md').replaceAll('\\','/');
    await writeFile(file,'# Returned\n\n</script><script>void 0</script>');
    let delay = 0, requests = [];
    setRoute(async (req,res,url) => {
      if (url.pathname.startsWith('/_pleiad/s/')) requests.push(url.pathname.split('/').pop());
      if (delay) await sleep(delay);
      await f.routes.handle(req,res,{url,via:'main'});
    });
    await page.addInitScript(() => {
      if (window !== top) return;
      if (!location.search) window.pleiadRemote = {};
      window.pleiadDesktop = {previewWindows:{panelStrip(){},onReceive(fn){window.receiveReturn=fn}}};
    });
    const bench = process.env.PANEL_BENCH === '1';
    const runs = bench ? [0,100,250,500,500,500,0,0,0] : [0,0,0];
    for (const [index,ms] of runs.entries()) {
      const local = bench && index >= 6;
      await page.goto(origin+'/fixture'+(local?'?local':''));
      await page.waitForFunction(()=>window.ready);
      if (bench) await page.evaluate(()=>{
        appState.messages = Array.from({length:5000},()=>({text:'a'.repeat(500)}));
        for (const msg of appState.messages) {
          const row = document.createElement('div');
          row.textContent = msg.text;
          document.querySelector('#conversation').append(row);
        }
        return document.body.offsetWidth;
      });
      if (!bench && index === 2) {
        await page.evaluate(()=>ui.openEntry('one'));
        await page.waitForFunction(()=>document.querySelector('.bu-local-page')?.contentWindow.location.pathname.endsWith('/new'));
      }
      delay = ms; requests = [];
      const result = await page.evaluate(async ({file,ms})=>{
        const calls = [];
        window.waitReturn = async name => { calls.push(name); if(ms) await new Promise(r=>setTimeout(r,ms)); };
        const start = performance.now();
        receiveReturn({sessionId:'one',url:location.origin+'/_pleiad/s/one/file?'+new URLSearchParams({path:file})});
        for (;;) {
          await new Promise(requestAnimationFrame);
          const frame = document.querySelector('.bu-local-page');
          if (frame?.contentDocument?.querySelector('h1')?.textContent.includes('Returned') && frame.offsetWidth) break;
          if (performance.now()-start>10000) throw Error('return did not render');
        }
        await new Promise(requestAnimationFrame);
        return {calls,ms:Math.round(performance.now()-start)};
      },{file,ms});
      if (bench) console.log('return',local,ms,result.ms,result.calls,requests.length);
      if (index===1) {
        await page.waitForFunction(()=>sent.some(x=>x.args?.op==='app.reportSlow'),null,{timeout:3000});
        const entries = await page.evaluate(()=>sent.find(x=>x.args?.op==='app.reportSlow').args.args.entries);
        const prefix = entries[0].command.split('.').slice(0,2).join('.');
        check('return timings share a number and include only bounded counters and phase names',
          /^panel\.[a-f0-9]{16}$/.test(prefix) && entries.every(e=>e.command.startsWith(prefix+'.')) &&
          entries.map(e=>e.command.slice(prefix.length+1)).join().match(/^pageOpen,file,draw\.cached[1-9]\d*\.fetched\d+$/) &&
          !JSON.stringify(entries).includes('actual.md'));
      }
      if (index===1 || (!bench && index===2)) check('remote return needs only pageOpen and the document on a warm cache',
        result.calls.join() === 'pageOpen' && requests.join() === 'file',JSON.stringify([result.calls,requests.length]));
    }
  } finally { setRoute(null); await page.close(); await f.close(); }
};
