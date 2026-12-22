// 基本の流れ：登録・共有・自動入力・位置が未確定の物件
const h = require('./helpers.cjs');

const base = { rent: 92000, adminFee: 5000, depositMonths: 1, keyMoneyMonths: 0, layout: '1LDK', areaSqm: 42.5,
  structure: 'RC造', builtYear: 2008, floor: 3, line: '東横線', station: '横浜駅', walkMin: 6, imageUrls: [], memo: null };

h.run('core', async t => {
  const a = await t.user('たろう'), b = await t.user('はなこ');
  const [pa, pb] = await Promise.all([a.open(), b.open()]);
  await Promise.all([h.ready(pa), h.ready(pb)]);
  await h.met([[pa, 'たろう'], [pb, 'はなこ']]);

  const autofill = async property => {
    a.property = Object.assign({}, base, property);
    await pa.click('#btn-add');
    await pa.fill('#autofill-input', 'https://example.com/' + encodeURIComponent(property.name));
    await pa.click('#autofill-run');
    await pa.waitForFunction(() => /項目を入れました/.test(document.getElementById('autofill-status').textContent));
  };
  const located = () => pa.waitForFunction(() => document.getElementById('latlng-view').textContent !== '未設定');

  await t.step('自動入力（番地まで）', async () => {
    await autofill({ name: '番地まで', address: '神奈川県横浜市西区北幸2-1-5', addressLevel: 'banchi' });
    await located();
    t.check('読み取った値がフォームに入る', await pa.inputValue('[name=rent]') === '92000' &&
      await pa.inputValue('#structure-select') === '鉄筋コンクリート造' &&
      await pa.inputValue('#line-select') === '東急東横線' && await pa.inputValue('[name=station]') === '横浜');
    t.check('番地まであれば確定として扱う', !(await pa.isVisible('#location-approx')));
    await pa.click('#form-save');
    await h.cards(pb, 1);
    t.check('相手の画面にすぐ出る', /RC/.test(await pb.textContent('.card')));
    await pa.waitForFunction(() => /物件を追加しました/.test(document.getElementById('status-toast').textContent));
    t.check('追加した物件のピンが選ばれている', await pa.locator('.pin--selected').count() === 1);
  });

  await t.step('自動入力（丁目まで）', async () => {
    await autofill({ name: '丁目まで', address: '神奈川県横浜市西区北幸2丁目', addressLevel: 'chome' });
    await located();
    t.check('丁目までなら「おおよそ」と出る', await pa.isVisible('#location-approx'));
    await pa.click('#form-save');
    await h.cards(pa, 2);
    t.check('円と印と件数が出る', await pa.locator('path.leaflet-interactive').count() === 1 &&
      await pa.locator('.pin__flag').count() === 1 && /1件/.test(await pa.textContent('#approx-filter')));
    await pa.evaluate(() => document.querySelector('.card').click());
    t.check('おおよその位置には道案内を出さない', !/地図アプリで開く/.test(await pa.textContent('#detail-view')));
    await pa.click('#detail-fix-location');
    await pa.click('#picker-confirm');
    await pa.waitForFunction(() => !document.querySelector('.pin__flag'));
    t.check('確定すると円も消える', await pa.locator('path.leaflet-interactive').count() === 0);
    t.check('確定した位置は地図アプリで開ける', /地図アプリで開く/.test(await pa.textContent('#detail-view')));
    await pa.click('#detail-back');
  });

  await t.step('同名の町', async () => {
    a.geo = url => /宮前町/.test(url.searchParams.get('q'))
      ? [{ display_name: '宮前町, 会津若松市, 福島県, 日本', lat: '37.4', lon: '139.9' }]
      : [{ display_name: '川崎区, 川崎市, 神奈川県, 日本', lat: '35.53', lon: '139.70' }];
    await autofill({ name: '宮前町', address: '神奈川県川崎市川崎区宮前町', addressLevel: 'town' });
    await located();
    t.check('別の県を採用せず、市区町村に置く', /^35\.53/.test(await pa.textContent('#latlng-view')) &&
      /市区町村/.test(await pa.textContent('#location-approx-text')));
    await pa.click('#form-save');
    await h.cards(pa, 3);
  });

  await t.step('手入力', async () => {
    a.geo = undefined;
    a.geo = [{ display_name: '北幸, 西区, 横浜市, 神奈川県, 220-0004, 日本', lat: '35.4658', lon: '139.6222' }];
    await pa.click('#btn-add');
    await pa.fill('[name=name]', '手入力');
    await pa.fill('#address-input', '神奈川県横浜市西区北幸2-9-9');
    await pa.click('#address-results button');
    t.check('候補を選んでも、入力した番地が消えない', await pa.inputValue('#address-input') === '神奈川県横浜市西区北幸2-9-9');
    await pa.fill('#address-input', '北幸');
    await pa.fill('#address-input', '横浜駅');
    await pa.waitForSelector('#address-results button');
    await pa.click('#address-results button');
    t.check('市区町村から書いていなければ、日本の書き方で補う', await pa.inputValue('#address-input') === '神奈川県横浜市西区北幸');
    await pa.click('#form-rating .star:nth-child(3)');
    await pa.click('#form-save');
    await h.cards(pb, 4);
  });

  await t.step('評価とコメントの共有', async () => {
    for (const p of [pa, pb]) await p.evaluate(() => document.querySelector('.card').click());
    // コメントの購読が始まってから書き込む（理由は helpers.cjs の met と同じ）
    for (const p of [pa, pb]) await p.waitForFunction(() => /まだコメント/.test(document.getElementById('comment-list').textContent));
    await pb.click('#detail-rating .star:nth-child(5)');
    await pb.fill('#comment-input', '日当たりが良い');
    await pb.press('#comment-input', 'Enter');
    await pa.waitForFunction(() => /日当たりが良い/.test(document.getElementById('comment-list').textContent));
    await pa.waitForFunction(() => /はなこ/.test(document.querySelector('.stars-row').textContent));
    t.check('★とコメントが相手に届き、名前が付く', /はなこ/.test(await pa.textContent('#comment-list')));
    pa.once('dialog', d => d.accept());
    await pa.click('#detail-edit');
    await pa.click('#form-delete');
    await h.cards(pb, 3);
    t.check('相手が削除すると一覧に戻る', await pb.isVisible('#list-view'));
  });
});
