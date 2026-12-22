// Service Worker：見た地図が残ること、電波が弱くても起動できること。
// ここだけは本物の Service Worker を動かすため、通信の差し替えを使わず、
// 地図タイル宛ての通信を手元のサーバーに向ける。
const https = require('https');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const { handler, PIXEL, sleep } = require('./helpers.cjs');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tile-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=tile.openstreetmap.org',
    '-keyout', path.join(dir, 'k'), '-out', path.join(dir, 'c')], { stdio: 'ignore' });
  let tileHits = 0, cors = true, stalled = false;
  const tiles = https.createServer({ key: fs.readFileSync(path.join(dir, 'k')), cert: fs.readFileSync(path.join(dir, 'c')) }, (req, res) => {
    tileHits++;
    const head = { 'Content-Type': 'image/png', Expires: new Date(Date.now() + 6e8).toUTCString() };
    if (cors) head['Access-Control-Allow-Origin'] = '*';
    res.writeHead(200, head);
    res.end(PIXEL);
  });
  const app = http.createServer((req, res) => { if (!stalled) handler(req, res); /* stalled の間は返事をしない */ });
  await Promise.all([tiles, app].map(s => new Promise(r => s.listen(0, '127.0.0.1', r))));

  // 地図タイル宛てだけを手元のサーバーへ繋ぎ、ほかの宛先はすべて断る中継
  const proxy = http.createServer((req, res) => { res.writeHead(502); res.end(); });
  proxy.on('connect', (req, client) => {
    client.on('error', () => {});
    if (req.url !== 'tile.openstreetmap.org:443') { client.end('HTTP/1.1 502 Blocked\r\n\r\n'); return; }
    const up = net.connect(tiles.address().port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 OK\r\n\r\n');
      up.pipe(client).pipe(up);
    });
    up.on('error', () => client.destroy());
  });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r));

  const browser = await chromium.launch({
    args: ['--ignore-certificate-errors'],
    proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: '127.0.0.1' }
  });
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem('chintai_nickname', 'x'));
  let bad = 0, n = 0;
  const check = (label, ok, extra) => { n++; if (!ok) bad++; console.log((ok ? 'PASS  ' : 'FAIL  ') + label + (ok ? '' : '  -> ' + extra)); };
  const url = `http://127.0.0.1:${app.address().port}/#room=sw`;
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const shown = () => page.waitForFunction(() => document.querySelectorAll('.leaflet-tile-loaded').length > 3);

  try {
    await page.goto(url);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.reload();
    await shown();
    await sleep(500);
    const kept = await page.evaluate(() => caches.open('chintai-tiles-v1').then(c => c.keys()).then(k => k.length));
    check('見た地図が端末に残る', kept > 3, kept);
    const before = tileHits;
    await page.reload();
    await shown();
    check('期限内のタイルは取り直さない', tileHits === before, tileHits - before);

    stalled = true;
    const t0 = Date.now();
    await page.goto('about:blank');
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 });
    await page.waitForFunction(() => window.Chintai && window.Chintai.form, null, { timeout: 5000 });
    check('サーバーが返事をしなくても数秒で起動する', Date.now() - t0 < 8000, Date.now() - t0);
    stalled = false;

    cors = false;
    await page.evaluate(() => caches.delete('chintai-tiles-v1'));
    await page.goto('about:blank');
    await page.goto(url);
    await shown();
    check('タイルの配信元が cors を許さなくても、地図は表示される', true);
  } catch (e) { check('途中で停止', false, String(e.message).split('\n')[0]); }

  await browser.close();
  [tiles, app, proxy].forEach(s => { s.closeAllConnections(); s.close(); });
  fs.rmSync(dir, { recursive: true });
  console.log(`\nsw: ${n - bad}/${n} passed`);
  process.exit(bad ? 1 : 0);
})();
