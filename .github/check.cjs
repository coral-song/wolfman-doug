// 게임을 가짜 순위표로 돌려 보는 검사: node .github/check.cjs (playwright 필요)
const { chromium } = require('playwright'), fs = require('fs'), path = require('path'), assert = require('assert');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');

async function open(browser, { pre = '', net = { on: true }, ...opt } = {}) {
  const page = await (await browser.newContext({ viewport: { width: 960, height: 540 }, ...opt })).newPage();
  const errors = [], calls = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/*', (r) => {
    const url = r.request().url(), json = (body, status = 200) => r.fulfill({ status, json: body, headers: { 'access-control-allow-origin': '*' } });
    if (url === 'http://game.test/') return r.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    if (url.startsWith('data:')) return r.continue();
    if (!url.includes('googleapis.com') || !net.on) return r.abort();
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    calls.push({ url, body: r.request().postDataJSON() });
    if (url.includes('signUp')) return json({ localId: 'me', refreshToken: 'r', idToken: 't', expiresIn: '3600' });
    const doc = ([id, score, combo]) => ({ name: 'x/scores/' + id, fields: { nick: { stringValue: id }, score: { integerValue: String(score) }, combo: { integerValue: String(combo) }, at: { timestampValue: '2027-01-01T00:00:00Z' } } }), rows = net.rows || [];   // rows: 높은 것부터 [uid, 점수, 콤보]. 안 주면 빈 순위표
    if (url.includes('/scores/')) { const mine = rows.find((r) => url.endsWith('/' + r[0])); return mine ? json(doc(mine)) : json({}, 404); }
    return json(url.includes('runQuery') ? (rows.length ? rows.map((r) => ({ document: doc(r) })) : [{}]) : {});
  });
  await page.clock.install({ time: new Date('2027-01-01T00:00:00Z') });
  // 난수를 고정해 KO가 하나도 안 나오는 판 때문에 가끔 실패하지 않게
  await page.addInitScript("localStorage.setItem('wolfman_doug_guide_seen', '1');" + 'let seed = 1; Math.random = () => (seed = seed * 48271 % 2147483647) / 2147483647;' + pre);
  await page.goto('http://game.test/');
  await page.waitForFunction(() => document.fonts.status === 'loaded');
  const run = async (ms) => { for (let t = 0; t < ms; t += 500) await page.clock.runFor(500); };
  const until = async (sel, ms = 90000) => { for (let t = 0; t < ms; t += 500) { if (await page.locator(sel).count()) return; await page.clock.runFor(500); } throw new Error('안 나옴: ' + sel); };
  const click = (sel) => page.evaluate((q) => document.querySelector(q).click(), sel);
  const start = async () => { await run(500); await page.keyboard.press('ArrowRight'); await run(500); await page.keyboard.press('ArrowRight'); await run(2500); };
  const over = () => until('#gameOverOverlay.ready:not(.hidden)');
  const score = async () => Number((await page.locator('#goCards').getAttribute('aria-label')).match(/최종 점수 (\d+)/)[1]);
  return { page, errors, calls, net, run, until, click, start, over, score };
}
const SPAM = (page, run) => (async () => { for (let i = 0; i < 24; i++) { await page.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight'); await run(500); } })();
const rankButton = '#btnRank:not([hidden])';

const TESTS = {
  async '둥근 칸 기능이 없는 옛 브라우저에서도 끝까지 돌아감'(b) {
    const g = await open(b, { pre: 'delete CanvasRenderingContext2D.prototype.roundRect;' });
    await g.start(); await g.over();
    assert.deepStrictEqual(g.errors, []);
  },
  async '오토모드를 켰던 판은 등록할 수 없음'(b) {
    const g = await open(b);
    await g.start(); await g.page.keyboard.press('Shift+T'); await g.run(10000); await g.page.keyboard.press('Shift+T'); await g.over(); await g.run(1000);
    assert(await g.score() > 0); assert.strictEqual(await g.page.locator(rankButton).count(), 0);
    assert.strictEqual(await g.page.evaluate(() => localStorage.getItem('wolfman_doug_best_v2')), null);
    assert.deepStrictEqual(g.errors, []);
  },
  async '인터넷이 끊긴 채 낸 기록을 다음 판 뒤에 등록할 수 있음'(b) {
    const g = await open(b, { net: { on: false } });
    await g.start(); await SPAM(g.page, g.run); await g.over();
    const best = await g.score(); assert(best > 0); assert.strictEqual(await g.page.locator(rankButton).count(), 0);
    g.net.on = true; await g.click('#btnRestart'); await g.run(500); await g.over(); await g.until(rankButton, 5000);
    assert.strictEqual(await g.score(), 0);
    await g.click('#btnRank'); await g.page.fill('#nickInput', '검사'); await g.click('#nickSheet button[type=submit]');
    for (let i = 0; i < 20 && !g.calls.some((c) => c.url.includes(':commit')); i++) await g.run(500);
    const sent = g.calls.find((c) => c.url.includes(':commit')).body.writes[0].update.fields;
    assert.strictEqual(Number(sent.score.integerValue), best);
    await g.run(1000); assert.strictEqual(await g.page.evaluate(() => localStorage.getItem('wolfman_doug_unsent_v1')), '{}');
    assert.deepStrictEqual(g.errors, []);
  },
  async '결과 장면에서 소리를 끄면 나던 소리도 멈춤'(b) {
    const g = await open(b, { pre: 'window.__stops = 0; const st = AudioBufferSourceNode.prototype.stop; AudioBufferSourceNode.prototype.stop = function (...a) { window.__stops++; return st.apply(this, a); };' });
    await g.start(); await g.until('#gameOverOverlay:not(.hidden)'); await g.run(500);
    const n = await g.page.evaluate(() => window.__stops);
    await g.page.locator('#goSound').click({ force: true, noWaitAfter: true });
    assert(await g.page.evaluate(() => window.__stops) > n); assert.strictEqual(await g.page.locator('#goSound.off').count(), 1);
    assert.deepStrictEqual(g.errors, []);
  },
  async '이어서 하는 판은 순위를 다시 읽지 않음'(b) {
    const g = await open(b), reads = () => g.calls.filter((c) => c.url.includes('runQuery')).length;
    await g.start(); await g.over(); assert.strictEqual(reads(), 2);
    await g.click('#btnRestart'); await g.run(500); await g.over(); assert.strictEqual(reads(), 2);
    assert.deepStrictEqual(g.errors, []);
  },
  async '업적이 기기에 남고, 시작 화면과 결과 화면에서 열림'(b) {
    const g = await open(b, { net: { on: false }, pre: "localStorage.setItem('wolfman_doug_best_combo_v2', '60'); localStorage.getItem('wolfman_doug_badges_v1') || localStorage.setItem('wolfman_doug_badges_v1', JSON.stringify({ clean: 0, boss: 10, dodge: '3' }));" });
    const saved = () => g.page.evaluate(() => JSON.parse(localStorage.getItem('wolfman_doug_badges_v1'))), text = (sel) => g.page.locator(sel).getAttribute('aria-label');
    await g.run(6000); await g.click('#btnBadges'); await g.until('#rankSheet:not([hidden])', 3000);
    assert.match(await text('#rankCanvas'), /한 판 최고 콤보 60, 은\. 철벽, 안 맞고 KO 0, 아직\. 고철 수거, 보스 KO 10, 은\. 종이 한 장, 한 판 회피 3, 동/); assert.strictEqual(await g.page.locator('#rankSheet .rank-tabs:not([hidden])').count(), 0);
    await g.page.keyboard.press('Escape'); assert.strictEqual(await g.page.locator('#rankSheet:not([hidden])').count(), 0);
    await g.start(); await SPAM(g.page, g.run); await g.over(); await g.run(1000);
    const s = await saved(); assert(s.clean > 0); assert.strictEqual(s.boss, 10);
    assert.match(await text('#goBadges'), /4개 중 3개 달성/); await g.click('#goBadges');
    assert.strictEqual(await g.page.locator('#goTabs [data-by=badge][aria-pressed=true]').count(), 1);
    await g.page.reload(); assert.deepStrictEqual(await saved(), s);
    assert.deepStrictEqual(g.errors, []);
  },
  async '순위표 1위 표시는 뺏기면 카드에서 사라짐'(b) {
    const g = await open(b, { net: { on: true, rows: [['me', 900000, 900], ['other', 100, 2]] }, pre: `localStorage.setItem('wolfman_doug_player_v2', '{"uid":"me","refresh":"r"}');` });
    const card = () => g.page.locator('#goCards').getAttribute('aria-label');
    await g.start(); await g.over(); assert.match(await card(), /통합 1위/);
    g.net.rows = [['other', 950000, 950], ['me', 900000, 900]];
    await g.page.clock.fastForward(301000); await g.click('#btnRestart'); await g.run(500); await g.over(); await g.run(1000);
    assert.doesNotMatch(await card(), /1위/);
    assert.deepStrictEqual(g.errors, []);
  },
  async '오토모드 판은 업적에 치지 않음'(b) {
    const g = await open(b);
    await g.start(); await g.page.keyboard.press('Shift+T'); await g.run(20000);
    assert.strictEqual(await g.page.evaluate(() => localStorage.getItem('wolfman_doug_badges_v1')), null);
    assert.deepStrictEqual(g.errors, []);
  }
};
(async () => {
  const b = await chromium.launch(process.env.CI ? { channel: 'chrome' } : {});
  let bad = 0;
  await Promise.all(Object.entries(TESTS).map(async ([name, f]) => { try { await f(b); console.log('통과', name); } catch (e) { bad++; console.log('실패', name, '\n', e.message); } }));
  await b.close(); process.exit(bad ? 1 : 0);
})();
