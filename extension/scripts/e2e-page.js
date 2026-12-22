// Bilingual page translation in a real browser (shell in lib/e2e-shell.js),
// on a feed-like page served here and marked translate="no". The native
// context menu cannot be clicked over DevTools, so its event is fired in the
// worker; the clicks in the page are real ones.
//
//   (a) one click: what is on screen gets its translation, in same-origin
//       frames too; menus, buttons, code, screen-reader copies and frames of
//       other sites are left alone
//   (b) scrolling, posts loaded later and a post that is rewritten
//   (c) a second click: the page is exactly as it was
//   (d) the app gone: the bar offers the browser's translator; with
//       --browser-engine it is used (Chrome fetches its language pack into
//       the throwaway profile)
//   (e) the app back: used again
//   (f) a site nobody allowed: out of reach until the user acts on the tab
//       (the toolbar button here), then the menu works (activeTab)
//
//   npx electron extension/scripts/e2e-page.js [--browser <exe>] [--out <screenshots dir>] [--headed] [--lang zh-CN] [--browser-engine]
//
// The sandbox is left in place for the recycle bin.

const http = require('http');
const { has, sleep, checklist, run } = require('../../scripts/lib/electron-smoke');
const { startShell, until } = require('./lib/e2e-shell');

const { step, summary } = checklist();
const TAG = 'tc-translation';

const DICT = {
  'Latest updates from people you follow': '你关注的人的最新动态',
  'Product lead at a small robotics company': '一家小型机器人公司的产品负责人',
  'I am thrilled to share that our team shipped its first warehouse robot today.': '很高兴告诉大家，我们团队今天交付了第一台仓储机器人。',
  'It took fourteen months, three redesigns and a lot of cold coffee.': '花了十四个月，改了三版设计，喝了很多凉咖啡。',
  'Here is what I learned along the way:': '这一路我学到了这些：',
  'Talk to the people who will use it before you draw anything.': '动手画图之前，先和真正会用它的人聊聊。',
  'We are hiring!': '我们在招人！',
  'Senior Software Engineer, Platform': '高级软件工程师，平台方向',
  'You will own the services that thousands of machines report to, from design to on-call.': '你将负责数千台机器上报数据的服务，从设计一直到值班。',
  'Five years of backend experience': '五年后端经验',
  'Run npm test before you open a pull request.': '提交合并请求之前，先运行 npm test。',
};
const translateText = async (text) => {
  await sleep(40);
  return DICT[text] || `［译］${text}`;
};

const post = (i) => `<article class="card"><p>Post number ${i} talks about work and learning.</p></article>`;
const PAGE = (port) => `<!doctype html><html lang="en" translate="no"><head><meta charset="utf-8"><title>Feed</title><style>
body{margin:0;background:#f4f2ee;font:14px/1.5 "Segoe UI",sans-serif;color:#222}
nav{background:#fff;padding:12px 24px;display:flex;gap:24px;border-bottom:1px solid #ddd}
main{width:560px;margin:16px auto}
.card{background:#fff;border:1px solid #ddd;border-radius:8px;padding:16px;margin-bottom:12px}
.who{display:flex;gap:10px;align-items:center;margin-bottom:8px}.who i{width:40px;height:40px;border-radius:50%;background:#c9d3e0;flex:none}
.sub{color:#666;font-size:12px}.sr{position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden}
.clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.acts{display:flex;gap:20px;margin-top:10px;color:#666}button{border:0;background:none;color:#666;font:inherit}
h1{font-size:18px}h2{font-size:16px;margin:0 0 6px}h2 a{color:#0a66c2;text-decoration:none}iframe{border:0;width:100%;height:60px}
</style></head><body>
<nav><a>Home page</a><a>My network of people</a><a>Jobs for you today</a></nav>
<main id="feed"><h1>Latest updates from people you follow</h1>
<article class="card"><div class="who"><i></i><div><div>Jordan Lee</div><div class="sub"><span aria-hidden="true">Product lead at a small robotics company</span><span class="sr">Product lead at a small robotics company</span></div></div></div>
<div class="clamp" id="post"><span dir="ltr">I am thrilled to share that our team shipped its first warehouse robot today.<br><br>It took fourteen months, three redesigns and a lot of cold coffee.<br><br>Here is what I learned along the way:<br>Talk to the people who will use it before you draw anything.<br><br><a href="#">#robotics</a> <a href="#">#startup</a></span></div>
<div class="acts"><button>Like this post now</button><button>Comment</button><span>128 comments</span></div></article>
<article class="card" id="job"><h2><a href="#">Senior Software Engineer, Platform</a></h2><p>You will own the services that thousands of machines report to, <b>from design to on-call</b>.</p><ul><li>Five years of backend experience</li></ul><p>Run <code>npm test</code> before you open a pull request.</p><pre>const answer = the meaning of life</pre></article>
<iframe id="same" src="/frame"></iframe><iframe id="other" src="http://other.localhost:${port}/frame"></iframe>
<div style="height:2200px"></div><section id="more">${[1, 2, 3].map(post).join('')}</section><div style="height:900px"></div></main>
</body></html>`;

async function main() {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(req.url === '/frame' ? '<body style="margin:0;font:14px sans-serif"><p>This text lives in a frame.</p></body>' : PAGE(server.address().port));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://localhost:${server.address().port}/`;

  const shell = await startShell({ name: 'tt-caption-page', step, version: 'e2e', shotPrefix: 'page', extraHosts: ['http://localhost/*'], needsPacks: false, translateText });
  if (!shell) return 2;
  const { evaluate, cdp } = shell;
  try {
    await shell.setPrefs({ targetLang: 'zh' });
    const { sessionId: page } = await shell.open(url);
    shell.pages.add(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false }, page);
    await cdp.send('Page.bringToFront', {}, page);
    await sleep(600);
    const tabId = await shell.tabIdOf(url);
    const menu = () => evaluate(shell.sw, `chrome.tabs.get(${tabId}).then((tab) => { chrome.contextMenus.onClicked.dispatch({ menuItemId: 'translate-page' }, tab); return true; })`);
    const shown = (scope = 'document') => evaluate(page, `[...${scope}.querySelectorAll('${TAG}')].map((el) => el.textContent)`);
    const bar = () => evaluate(page, `(() => { const r = document.querySelector('.tc-pg-host')?.shadowRoot; if (!r) return null; const b = r.querySelector('.tc-pg-btn'); const box = b.getBoundingClientRect(); return { text: r.querySelector('.tc-pg-text').textContent, button: b.hidden ? '' : b.textContent, x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    const settled = (min) => until(async () => { const a = await shown(); await sleep(400); const b = await shown(); return b.length >= min && a.length === b.length ? b : null; }, 15000);
    const click = async ({ x, y }) => {
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, page);
    };
    const original = await evaluate(page, 'document.body.innerHTML');
    const menus = await evaluate(shell.sw, `new Promise((r) => chrome.contextMenus.update('translate-page', {}, () => r(!chrome.runtime.lastError)))`);
    step('the context menu has the entry', menus === true);
    await shell.shoot(page, 'a-original');

    // (a)
    await menu();
    const first = (await settled(9)) || (await shown());
    const want = Object.keys(DICT).filter((k) => k !== 'We are hiring!').map((k) => DICT[k]);
    step('(a) everything on screen is translated once', want.every((x) => first.filter((y) => y.trim() === x).length === 1), `${first.length} translations; missing: ${want.filter((x) => !first.some((y) => y.trim() === x)).join(' / ') || 'none'}`);
    step('(a) menus, buttons and code are left alone', !(await evaluate(page, `!!document.querySelector('nav ${TAG}, button ${TAG}, pre ${TAG}, .sr ${TAG}')`)) && first.length === want.length, `${first.length} of ${want.length}`);
    step('(a) nothing far below is asked for yet', (await shown(`document.getElementById('more')`)).length === 0);
    const clamp = await evaluate(page, `(() => { const el = document.getElementById('post'); return el.scrollHeight - el.clientHeight; })()`);
    step('(a) the folded post shows all of it', clamp <= 1, `${clamp}px hidden`);
    const frames = await evaluate(shell.sw, `chrome.scripting.executeScript({ target: { tabId: ${tabId}, allFrames: true }, func: () => [location.host, document.querySelector('${TAG}')?.textContent ?? null] }).then((r) => r.map((x) => x.result))`);
    step('(a) the same site’s frame is translated, another site’s is not reached', frames.length === 2 && frames.some(([, x]) => x === '［译］This text lives in a frame.'), JSON.stringify(frames));
    step('(a) the bar is gone when done', (await bar()) === null);
    await shell.shoot(page, 'b-bilingual');

    // (b)
    await evaluate(page, `document.getElementById('more').scrollIntoView()`);
    const later = await until(async () => { const x = await shown(`document.getElementById('more')`); return x.length === 3 ? x : null; }, 8000);
    step('(b) scrolled to: translated', !!later, JSON.stringify(later));
    await evaluate(page, `document.getElementById('more').insertAdjacentHTML('beforeend', ${JSON.stringify(post(4))})`);
    const appended = await until(async () => { const x = await shown(`document.getElementById('more')`); return x.length === 4 ? x : null; }, 8000);
    step('(b) a post loaded later: translated', !!appended);
    await evaluate(page, `document.querySelector('#more p').textContent = 'This post was edited by its author.'`);
    const edited = await until(async () => (await shown(`document.querySelector('#more article')`)).join() === '［译］This post was edited by its author.', 8000);
    step('(b) a post rewritten: its translation follows', edited === true);
    await evaluate(page, `document.querySelector('#more p').textContent = 'Post number 1 talks about work and learning.'; document.querySelector('#more').lastElementChild.remove()`);

    // (c)
    await menu();
    const restored = await until(async () => (await evaluate(page, 'document.body.innerHTML')) === original, 5000);
    step('(c) a second click leaves the page as it was', restored === true);

    // (d) reloaded, so nothing is remembered
    await shell.companion.stop();
    await evaluate(page, `history.scrollRestoration = 'manual'; scrollTo(0, 0)`);
    await cdp.send('Page.reload', {}, page);
    await sleep(1000);
    await menu();
    const offer = await until(async () => { const b = await bar(); return b?.button && b; }, 20000);
    step('(d) the app gone: the bar offers the browser’s translator', !!offer, JSON.stringify(offer));
    await shell.shoot(page, 'c-app-gone');
    if (has('--browser-engine') && offer) {
      await click(offer);
      const byBrowser = await until(async () => { const x = await shown(); return x.length >= first.length - 1 && x; }, 30000);
      step('(d) the browser translates', !!byBrowser && byBrowser.some((x) => /[\u4e00-\u9fff]/.test(x) && !x.startsWith('［译］')), JSON.stringify((byBrowser || (await bar()))));
      await shell.shoot(page, 'd-browser-engine');
    }
    await menu();

    // (e)
    const again = shell.openCompanion();
    await again.ready();
    await menu();
    await evaluate(page, `document.querySelector('h1').insertAdjacentHTML('afterend', '<p id="fresh">Back at work again today.</p>')`);
    const back = await until(async () => (await shown(`document.getElementById('fresh')`)).join() === '［译］Back at work again today.', 10000);
    step('(e) the app back: used again', back === true, JSON.stringify(await bar()));

    // (f)
    const elsewhere = `http://feed.localhost:${server.address().port}/`;
    const { sessionId: page2 } = await shell.open(elsewhere);
    await sleep(600);
    const tab2 = await shell.tabIdOf(elsewhere);
    const menu2 = () => evaluate(shell.sw, `chrome.tabs.get(${tab2}).then((tab) => { chrome.contextMenus.onClicked.dispatch({ menuItemId: 'translate-page' }, tab); return true; })`);
    const count2 = () => evaluate(page2, `document.querySelectorAll('${TAG}').length`);
    await menu2();
    await sleep(800);
    const before = await count2();
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    await cdp.send('Extensions.triggerAction', { id: shell.extId, targetId: targetInfos.find((x) => x.url === elsewhere).targetId });
    await sleep(500);
    await menu2();
    const after = await until(count2, 8000);
    step('(f) a site never allowed: only after the user’s own click', before === 0 && after > 0, `${before} → ${after}`);
    await again.stop();
    const seen = [...shell.extProblems, ...shell.pageExceptions.ours];
    step('no errors in the extension', seen.length === 0, seen.join(' | ').slice(0, 400));
  } finally {
    await shell.close();
    server.close();
  }
  return summary();
}

run(main);
