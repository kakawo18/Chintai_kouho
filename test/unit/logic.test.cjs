// 画面を必要としない計算の確認。依存なしで動く（node --test test/unit）。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load() {
  const window = {};
  const ctx = vm.createContext({ window, URL, console, setTimeout, clearTimeout });
  ['js/model.js', 'js/geo.js', 'js/extract.js'].forEach(f => vm.runInContext(read(f), ctx, { filename: f }));
  return window.Chintai;
}
const { model: M, geo } = load();

test('数字の欄は、よくある書き方をそのまま受け取る', () => {
  [['85000', 85000], ['85,000', 85000], ['８５，０００円', 85000], ['¥85,000', 85000],
   ['8.5万', 85000], ['8.5万円', 85000], ['8万5000円', 85000], ['1.5ヶ月', 1.5], ['1か月', 1],
   ['42.5㎡', 42.5], ['12年', 12], ['築12年', 12], ['徒歩8分', 8], ['3階', 3], ['-1', -1],
   ['なし', 0], ['0', 0], ['', null], [null, null]
  ].forEach(([text, want]) => assert.strictEqual(M.parseNumber(text), want, String(text)));
});

test('読めない書き方は「未入力」にせず NaN で知らせる', () => {
  ['相談', '8-9万', '85.000.0', '約8万', '1ヶ月分'].forEach(t => assert.ok(Number.isNaN(M.parseNumber(t)), t));
});

test('築年数の欄は、年数でも西暦でも同じ築年になる', () => {
  const now = new Date().getFullYear();
  assert.strictEqual(M.parseBuiltYear('12'), now - 12);
  assert.strictEqual(M.parseBuiltYear('2008'), 2008);
  assert.strictEqual(M.parseBuiltYear('0'), now);
  assert.strictEqual(M.parseBuiltYear(''), null);
  ['2999', '500', '12.5', 'ふるい'].forEach(t => assert.ok(Number.isNaN(M.parseBuiltYear(t)), t));
  // 完成前の物件（来年築）を開いて保存し直せること
  assert.strictEqual(M.parseBuiltYear(String(M.builtYearToAge(now + 1))), now + 1);
});

test('同じ物件ページの URL を見分ける', () => {
  const list = [M.normalize('a', { name: 'A', url: 'https://www.suumo.jp/chintai/jnc_1/?bc=10&utm_source=x' })];
  assert.strictEqual(M.findByUrl(list, 'http://suumo.jp/chintai/jnc_1?bc=10#top').id, 'a');
  assert.strictEqual(M.findByUrl(list, 'https://suumo.jp/chintai/jnc_1/?bc=11'), null);
  assert.strictEqual(M.findByUrl(list, 'https://www.suumo.jp/chintai/jnc_1/?bc=10', 'a'), null);
  assert.strictEqual(M.findByUrl([M.normalize('b', { name: 'B' })], ''), null);
});

test('構造の表記ゆれを揃え、当てはまらないものは残す', () => {
  [['RC造', '鉄筋コンクリート造'], ['ＲＣ', '鉄筋コンクリート造'], ['鉄筋コン', '鉄筋コンクリート造'],
   ['SRC造', '鉄骨鉄筋コンクリート造'], ['鉄骨鉄筋コンクリート', '鉄骨鉄筋コンクリート造'],
   ['軽量鉄骨', '軽量鉄骨造'], ['軽量S造', '軽量鉄骨造'], ['重量鉄骨造', '鉄骨造'], ['S造', '鉄骨造'],
   ['木造モルタル', '木造'], ['ALC造', 'ALC造'], ['', '']
  ].forEach(([a, b]) => assert.strictEqual(M.normalizeStructure(a), b, a));
});

test('絞り込み：構造と、項目を持たない古い物件', () => {
  const list = [M.normalize('a', { name: 'A', structure: 'RC造' }), M.normalize('b', { name: 'B' })];
  const f = Object.assign({}, M.DEFAULT_FILTER);
  assert.strictEqual(M.filter(list, f, 'me').length, 2);
  f.structures = ['鉄筋コンクリート造'];
  assert.deepStrictEqual(Array.from(M.filter(list, f, 'me'), p => p.id), ['a']);
  assert.strictEqual(M.isLocationApprox(list[1]), false);
});

test('書き出して読み込むと元に戻る。パスに使えない ID は捨てる', () => {
  const p = M.normalize('abc', { name: 'A', lat: 1, lng: 2, rent: 80000, structure: 'RC造', addressLevel: 'chome', locationFixed: false });
  assert.deepStrictEqual(M.parseImport(JSON.stringify(M.toExport([p])))[0], p);
  assert.strictEqual(M.parseImport('{"properties":[{"id":"a/b","name":"x"}]}')[0].id, null);
  assert.throws(() => M.parseImport('{}'));
});

test('住所の区切り：市区町村を取り違えない', () => {
  const parts = a => { const p = geo.addressParts(a); return [p.pref, p.city, p.ward]; };
  assert.deepStrictEqual(parts('神奈川県川崎市川崎区宮前町'), ['神奈川県', '川崎市', '川崎区']);
  assert.deepStrictEqual(parts('東京都新宿区市谷田町1'), ['東京都', '新宿区', '']);
  assert.deepStrictEqual(parts('東京都町田市原町田'), ['東京都', '町田市', '']);
  assert.deepStrictEqual(parts('千葉県市川市八幡'), ['千葉県', '市川市', '']);
  assert.strictEqual(geo.coarser('東京都新宿区市谷田町1'), '東京都新宿区');
});

test('同名の町が別の県にあっても採用しない', () => {
  const items = [
    { label: '宮前町, 会津若松市, 福島県, 日本', lat: 1, lng: 1 },
    { label: '宮前町, 川崎区, 川崎市, 神奈川県, 日本', lat: 2, lng: 2 }
  ];
  assert.strictEqual(geo.pickBest(items, '神奈川県川崎市川崎区宮前町').lat, 2);
  assert.strictEqual(geo.pickBest(items.slice(0, 1), '神奈川県川崎市川崎区宮前町'), null);
  assert.strictEqual(geo.toJapanese('北幸, 西区, 横浜市, 神奈川県, 220-0004, 日本'), '神奈川県横浜市西区北幸');
});

test('圏外で起動するためのファイル一覧に漏れがない', () => {
  const shell = [...read('sw.js').match(/var SHELL = \[([\s\S]*?)\]/)[1].matchAll(/'\.\/([^']*)'/g)].map(m => m[1]);
  const used = [...read('index.html').matchAll(/(?:src|href)="((?:js|vendor|assets)\/[^"]+)"/g)].map(m => m[1]);
  used.forEach(f => assert.ok(shell.includes(f), f + ' が sw.js の SHELL に無い'));
  shell.filter(Boolean).forEach(f => assert.ok(fs.existsSync(path.join(ROOT, f)), f + ' が存在しない'));
});

test('保存する項目と、書き出し・自動入力の項目が食い違わない', () => {
  const src = read('worker/worker.js').match(/const PROPERTY_SCHEMA = (\{[\s\S]*?\n\});/)[1];
  const schema = vm.runInNewContext('(' + src + ')');
  const known = Object.keys(M.normalize('x', {}));
  Object.keys(schema.properties).forEach(k => {
    assert.ok(schema.required.includes(k), k + ' が required に無い（strict 検証で弾かれる）');
    assert.ok(known.includes(k), k + ' を model.normalize が捨てている');
  });
});
