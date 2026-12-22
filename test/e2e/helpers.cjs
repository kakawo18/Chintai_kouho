// 画面を実際に動かすテストの共通部品。
// Firestore と認証は本物のエミュレータ、外部サービス（地図タイル・住所検索・中継サーバー）は代替に差し替える。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = process.env.APP_ROOT || path.resolve(__dirname, '../..');
const WORKER = 'https://fake-worker.example.workers.dev/extract';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json'
};
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');

// 公開する CSP はエミュレータへの接続を許していない。テストの間だけ接続先に足し、
// ほかの制限は公開時と同じまま動かす。
function allowEmulator(html) {
  return html.replace("connect-src 'self'", "connect-src 'self' http://127.0.0.1:9099 http://127.0.0.1:8080");
}

function handler(req, res) {
  const name = decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html');
  const file = path.join(ROOT, name);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  if (name.endsWith('/index.html')) { res.end(allowEmulator(fs.readFileSync(file, 'utf8'))); return; }
  fs.createReadStream(file).pipe(res);
}

function serve() {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

const YOKOHAMA = [{ display_name: '北幸, 西区, 横浜市, 神奈川県, 220-0004, 日本', lat: '35.4658', lon: '139.6222' }];

// 一つのテストファイルの実行環境。check が一件でも落ちたら終了コード 1 にする。
async function run(name, body) {
  const { server, base } = await serve();
  const browser = await chromium.launch();
  const results = [];
  const errors = [];
  const blocked = [];
  const pages = [];

  const t = {
    base, browser, WORKER, blocked,
    room: name + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6),
    check(label, ok, extra) {
      results.push(!!ok);
      console.log((ok ? 'PASS  ' : 'FAIL  ') + label + (ok || extra === undefined ? '' : '  -> ' + extra));
    },
    // ひとつの確認が途中で止まっても、残りの確認は続ける
    async step(label, fn) {
      try { await fn(); } catch (e) {
        const at = String(e.stack).match(/e2e\/(?!helpers)[\w.]+:\d+/);
        t.check(label + '（途中で停止）', false, String(e.message).split('\n')[0] + (at ? ' ' + at[0] : ''));
        for (const page of pages) console.log('      画面: ' + await describe(page));
      }
    },
    url(room, query) { return `${base}/index.html?emulator=1${query || ''}#room=${room || t.room}`; },
    async user(nickname, opts) {
      const o = Object.assign({ extract: true, viewport: { width: 390, height: 844 } }, opts);
      const ctx = await browser.newContext({ viewport: o.viewport, acceptDownloads: true });
      await ctx.addInitScript(([nick, conf]) => {
        if (nick !== null && !localStorage.getItem('chintai_nickname')) localStorage.setItem('chintai_nickname', nick);
        if (conf && !localStorage.getItem('chintai_extract_config')) {
          localStorage.setItem('chintai_extract_config', JSON.stringify(conf));
        }
      }, [nickname, o.extract ? { endpoint: WORKER, passphrase: 'x' } : null]);
      const u = { ctx, geo: YOKOHAMA, geoDelay: 0, property: {}, workerDelay: 0, workerCalls: 0 };
      await ctx.route('**/tile.openstreetmap.org/**', r => r.fulfill({ body: PIXEL, contentType: 'image/png' }));
      await ctx.route('**/nominatim.openstreetmap.org/**', async r => {
        const items = typeof u.geo === 'function' ? u.geo(new URL(r.request().url())) : u.geo;
        await sleep(u.geoDelay);
        r.fulfill({ json: items }).catch(() => {});
      });
      await ctx.route(WORKER, async r => {
        u.workerCalls++;
        const property = Object.assign({}, u.property);
        await sleep(u.workerDelay);
        r.fulfill({ json: { property } }).catch(() => {});
      });
      u.open = async (room, query) => {
        const page = await ctx.newPage();
        page.setDefaultTimeout(7000);
        pages.push(page);
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => { if (/Content Security Policy/.test(m.text())) blocked.push(m.text()); });
        await page.goto(t.url(room, query));
        return page;
      };
      return u;
    }
  };

  try { await body(t); } catch (e) { t.check('テストが途中で止まった', false, e.stack); }
  t.check('画面でエラーが起きていない', errors.length === 0, errors.join(' / '));
  t.check('CSP が必要な通信や表示を止めていない', blocked.length === 0, blocked[0]);
  await browser.close();
  server.close();
  const bad = results.filter(r => !r).length;
  console.log(`\n${name}: ${results.length - bad}/${results.length} passed`);
  process.exit(bad ? 1 : 0);
}

// 止まったときに、画面が何を出していたかを残す。手元で再現しない失敗を調べるため。
function describe(page) {
  if (page.isClosed()) return '閉じている';
  return Promise.race([sleep(2000).then(() => '応答なし'), page.evaluate(() => {
    const text = q => { const e = document.querySelector(q); return e ? e.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) : null; };
    const value = q => { const e = document.querySelector(q); return e ? e.value : null; };
    return JSON.stringify({
      cards: Array.from(document.querySelectorAll('.card__title, .card')).slice(0, 5).map(c => c.textContent.trim().slice(0, 12)),
      detail: text('.detail__title'), stars: text('.stars-row'), comments: text('#comment-list'),
      typing: value('#comment-input'), toast: text('#status-toast'), sync: text('#sync-pill')
    });
  }).catch(e => String(e.message).split('\n')[0])]);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 物件を直接データベースへ入れる（フォームを経由しない下準備用）
function seed(page, props) {
  return page.evaluate(async list => {
    const ids = [];
    for (const p of list) {
      const data = Object.assign({ name: 'x', lat: 35.46, lng: 139.62, status: 'interested', ratings: {} }, p);
      ids.push((await window.Chintai.db.addProperty(data)).id);
    }
    return ids;
  }, props);
}

// 保存されている生の値を読む
function stored(page, room, id) {
  return page.evaluate(([r, i]) => firebase.firestore().collection('lists').doc(r)
    .collection('properties').doc(i).get().then(d => (d.exists ? d.data() : null)), [room, id]);
}

const ready = page => page.waitForFunction(() => {
  const c = window.Chintai;
  return c && c.db.currentUid() && /^\d+件/.test(document.getElementById('list-count').textContent);
});

// 全員の画面に全員の名前が出るまで待つ。
// エミュレータは、ほぼ同時の「購読」と「書き込み」が重なると変更の通知を落とすことがある
// （アプリを使わず SDK だけでも起きることを確認済み）。次の変更があれば届くので、
// 出ない名前があれば、その人の参加記録を書き直して促す。
async function met(users) {
  const seen = (page, name) => page.waitForFunction(
    n => document.getElementById('members-view').textContent.includes(n), name, { timeout: 1500 }).then(() => true, () => false);
  for (let i = 0; i < 6; i++) {
    const all = await Promise.all(users.flatMap(([page]) => users.map(([, name]) => seen(page, name))));
    if (all.every(Boolean)) return;
    for (const [page, name] of users) await page.evaluate(n => { Chintai.db.setNickname(n); }, name);
  }
  throw new Error('参加者の名前がそろわない');
}

const cards = (page, n) => page.waitForFunction(k => document.querySelectorAll('.card').length === k, n);

module.exports = { run, seed, stored, ready, met, cards, sleep, serve, handler, PIXEL, ROOT, WORKER };
