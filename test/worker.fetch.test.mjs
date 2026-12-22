// 中継サーバーが「どこへ取りに行くか」のテスト。
//
//   node test/worker.fetch.test.mjs（準備は要りません）
//
// Workers からプライベートIPには基本的に届かないが、それに寄りかからずに
// 自分で塞げているかを確かめる。リダイレクトで内側へ入られる経路も見る。
import { readFileSync } from 'node:fs';

// 中の関数は、テストのためだけに末尾へ export を足して読む。
// worker.js 自体に余計な export があると、Workers が入口と取り違えるおそれがある。
const source = readFileSync(new URL('../worker/worker.js', import.meta.url), 'utf8') +
  '\nexport { allowedTarget, fetchPageText };';
const { default: worker, allowedTarget, fetchPageText } =
  await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

let failed = 0;
function check(label, ok) {
  if (ok) { console.log('  ✅ ' + label); }
  else { failed++; console.log('  ❌ ' + label); }
}
const group = (t) => console.log('\n' + t);

group('取りに行ってよい宛先');
[
  'https://suumo.jp/chintai/jnc_000012345/',
  'https://www.homes.co.jp/chintai/b-1234/',
  'https://example.co.jp:8443/page'
].forEach((u) => check('通す: ' + u, allowedTarget(u) !== null));

group('取りに行かない宛先');
[
  ['http（暗号化なし）', 'http://suumo.jp/x'],
  ['file スキーム', 'file:///etc/passwd'],
  ['ftp スキーム', 'ftp://example.com/x'],
  ['localhost', 'https://localhost/x'],
  ['ループバック v4', 'https://127.0.0.1/x'],
  ['ループバック v6', 'https://[::1]/x'],
  ['クラウドのメタデータ', 'https://169.254.169.254/latest/meta-data/'],
  ['プライベート 10/8', 'https://10.0.0.5/x'],
  ['プライベート 172.16/12', 'https://172.16.0.1/x'],
  ['プライベート 192.168/16', 'https://192.168.1.1/x'],
  ['キャリアグレードNAT', 'https://100.64.0.1/x'],
  ['ユニークローカル v6', 'https://[fd00::1]/x'],
  ['リンクローカル v6', 'https://[fe80::1]/x'],
  ['0.0.0.0', 'https://0.0.0.0/x'],
  ['*.internal', 'https://metadata.internal/x'],
  ['*.local', 'https://printer.local/x'],
  ['URLとして壊れている', 'https://['],
  ['v4 を埋め込んだ v6', 'https://[::ffff:127.0.0.1]/x'],
  ['16進で書いた 127.0.0.1', 'https://0x7f.1/x'],
  ['10進で書いた 127.0.0.1', 'https://2130706433/x'],
  ['末尾に点を付けた localhost', 'https://localhost./x'],
  ['公開アドレスでも番号での指定', 'https://203.0.113.5/x']
].forEach(([name, u]) => check('弾く: ' + name, allowedTarget(u) === null));

group('境界（塞ぎ過ぎていないこと）');
[
  ['数字で始まる名前', 'https://123.example.com/x'],
  ['数字だけに見えて違う名前', 'https://10.0.0.5.example.com/x'],
  ['localhost.example.com は別物', 'https://localhost.example.com/x']
].forEach(([name, u]) => check('通す: ' + name, allowedTarget(u) !== null));

/* ---------- リダイレクトの追従 ---------- */

// HTMLRewriter は Workers の機能なので、ここでは素通しのものを置く。
// 見たいのは「どのURLを取りに行ったか」だけ。
globalThis.HTMLRewriter = class {
  on() { return this; }
  transform() { return { arrayBuffer: async () => new ArrayBuffer(0) }; }
};

function stubFetch(routes) {
  const visited = [];
  globalThis.fetch = async (url) => {
    visited.push(url);
    const next = routes[url];
    if (next) {
      return new Response(null, { status: 302, headers: { Location: next } });
    }
    return new Response('本文', { status: 200 });
  };
  return visited;
}

group('リダイレクト');

{
  const visited = stubFetch({ 'https://a.example/1': 'https://b.example/2' });
  const res = await fetchPageText('https://a.example/1');
  check('公開ホストどうしの転送は追う', res.ok === true && visited.length === 2);
}

{
  // 転送先が内側を指す、いちばん危ない形
  const visited = stubFetch({ 'https://a.example/1': 'http://169.254.169.254/latest/meta-data/' });
  const res = await fetchPageText('https://a.example/1');
  check('転送先がメタデータなら追わない',
    res.ok === false && res.reason === 'blocked' && visited.length === 1);
}

{
  const visited = stubFetch({ 'https://a.example/1': 'https://127.0.0.1/x' });
  const res = await fetchPageText('https://a.example/1');
  check('転送先がループバックなら追わない',
    res.ok === false && res.reason === 'blocked' && visited.length === 1);
}

{
  const visited = stubFetch({ 'https://a.example/1': 'http://a.example/2' });
  const res = await fetchPageText('https://a.example/1');
  check('転送先が http なら追わない',
    res.ok === false && res.reason === 'blocked' && visited.length === 1);
}

{
  // 相対パスでの転送も、組み立て直してから判定する
  const visited = stubFetch({ 'https://a.example/1': '/2' });
  const res = await fetchPageText('https://a.example/1');
  check('相対パスの転送も追える', res.ok === true && visited[1] === 'https://a.example/2');
}

{
  const routes = {};
  for (let i = 0; i < 10; i++) routes['https://a.example/' + i] = 'https://a.example/' + (i + 1);
  const visited = stubFetch(routes);
  const res = await fetchPageText('https://a.example/0');
  check('たらい回しは途中で打ち切る',
    res.ok === false && res.reason === 'too_many_redirects' && visited.length <= 5);
}

group('大きすぎるページ');

{
  // 本文を延々と流してくるページ。全部ためてから切り詰めると、
  // 切り詰める前にメモリが尽きる。積む時点で止まっていることを見る。
  let handler = null;
  globalThis.HTMLRewriter = class {
    on(selector, h) { if (selector === '*' && h.text) handler = h; return this; }
    transform() {
      return { arrayBuffer: async () => {
        // 1000字 × 5000回 = 500万字を流し込む
        for (let i = 0; i < 5000; i++) handler.text({ text: 'あ'.repeat(1000) });
        return new ArrayBuffer(0);
      } };
    }
  };
  stubFetch({});
  const res = await fetchPageText('https://a.example/big');
  check('取り込む文字数に上限が効いている', res.ok === true && res.text.length <= 60000);
}

group('合言葉と回数制限');

const env = { KIMI_API_KEY: 'k', APP_PASSPHRASE: 'とても長い合言葉-0123456789' };
const ask = (ip, body, method) => worker.fetch(new Request('https://w.example/', {
  method: method || 'POST', headers: { 'CF-Connecting-IP': ip },
  body: method ? undefined : JSON.stringify(body)
}), env).then((r) => r.status);

check('合言葉が違えば断る', await ask('198.51.100.1', { passphrase: 'x' }) === 401);
check('合言葉が無ければ断る', await ask('198.51.100.1', {}) === 401);
check('中身が null でも落ちずに断る', await ask('198.51.100.1', null) === 401);
check('合言葉が合えば中身の検査へ進む', await ask('198.51.100.1', { passphrase: env.APP_PASSPHRASE }) === 400);
check('内側の宛先は合言葉が合っていても断る',
  await ask('198.51.100.1', { passphrase: env.APP_PASSPHRASE, url: 'https://127.0.0.1/' }) === 400);

{
  const seen = [];
  for (let i = 0; i < 17; i++) seen.push(await ask('198.51.100.2', { passphrase: 'x' + i }));
  check('15回までは答え、16回目から止める',
    seen.slice(0, 15).every((c) => c === 401) && seen[15] === 429 && seen[16] === 429);
  check('止めている間は、正しい合言葉でも通さない',
    await ask('198.51.100.2', { passphrase: env.APP_PASSPHRASE }) === 429);
  check('ほかの相手は巻き込まない', await ask('198.51.100.3', { passphrase: 'x' }) === 401);

  const now = Date.now;
  Date.now = () => now() + 61000;
  check('1分たてば元に戻る', await ask('198.51.100.2', { passphrase: 'x' }) === 401);
  Date.now = now;

  let last;
  for (let i = 0; i < 16; i++) last = await ask('2001:db8:1:2::' + (i + 1), { passphrase: 'x' });
  check('IPv6 は末尾を変えても同じ相手と数える', last === 429);
}

{
  env.RATE_LIMITER = { limit: async () => ({ success: false }) };
  check('RATE_LIMITER があれば、その判定にも従う', await ask('198.51.100.9', { passphrase: 'x' }) === 429);
  delete env.RATE_LIMITER;
}

console.log('\n' + (failed === 0
  ? '全項目が期待どおりでした。'
  : failed + ' 件が期待と違います。'));
process.exit(failed === 0 ? 0 : 1);
