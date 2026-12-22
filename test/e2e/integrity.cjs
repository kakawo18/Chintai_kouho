// データが消えない・混ざらない・巻き戻らないこと
const h = require('./helpers.cjs');

h.run('integrity', async t => {
  const a = await t.user('たろう'), b = await t.user('はなこ');
  const [pa, pb] = await Promise.all([a.open(), b.open()]);
  await Promise.all([h.ready(pa), h.ready(pb)]);
  await h.met([[pa, 'たろう'], [pb, 'はなこ']]);
  const [id] = await h.seed(pa, [{ name: '共有A', rent: 80000, url: 'https://suumo.jp/chintai/jnc_1/' }]);
  await Promise.all([h.cards(pa, 1), h.cards(pb, 1)]);
  const openEdit = async p => { await p.evaluate(() => document.querySelector('.card').click()); await p.click('#detail-edit'); };
  const get = () => h.stored(pb, t.room, id);

  await t.step('同時編集', async () => {
    await openEdit(pa);
    await pb.evaluate(i => Chintai.db.updateProperty(i, { memo: '相手のメモ' }, 4), id);
    await h.sleep(400);
    await pa.fill('[name=rent]', '85,000');
    await pa.click('#form-save');
    await h.sleep(600);
    const d = await get();
    t.check('編集中に相手が変えた別の項目が残る', d.memo === '相手のメモ', d.memo);
    t.check('「85,000」が 85000 で保存される', d.rent === 85000, d.rent);
    t.check('相手の★が残り、自分の空の★で汚さない', JSON.stringify(Object.values(d.ratings)) === '[4]', JSON.stringify(d.ratings));
  });

  await t.step('変更なしの保存', async () => {
    const before = (await get()).updatedAt.seconds + (await get()).updatedAt.nanoseconds;
    await pa.click('#detail-edit');
    await pa.click('#form-save');
    await h.sleep(500);
    const d = await get();
    t.check('何も変えずに保存しても更新扱いにならない', d.updatedAt.seconds + d.updatedAt.nanoseconds === before);
  });

  await t.step('読めない数字', async () => {
    await pa.click('#detail-edit');
    await pa.fill('[name=rent]', '相談');
    await pa.click('#form-save');
    t.check('読めない家賃は保存せずに知らせる', await pa.isVisible('#form-panel') && /家賃/.test(await pa.textContent('#status-toast')));
    await pa.fill('[name=rent]', '8.5');
    await pa.click('#form-save');
    t.check('「8.5」は円ではないと知らせる', await pa.isVisible('#form-panel') && /円で/.test(await pa.textContent('#status-toast')));
    await pa.fill('[name=rent]', '8.6万');
    await pa.fill('[name=buildingAge]', '2008');
    await pa.click('#form-save');
    await h.sleep(500);
    const d = await get();
    t.check('「8.6万」と西暦の築年が正しく入る', d.rent === 86000 && d.builtYear === 2008, JSON.stringify([d.rent, d.builtYear]));
  });

  await t.step('遅れて届いた読み取り結果', async () => {
    a.workerDelay = 1200;
    a.property = { name: '別物件', memo: '別物件のメモ', commuteNote: 'x', layout: '3LDK', address: '神奈川県横浜市西区北幸', addressLevel: 'town' };
    await pa.click('#detail-back');
    await pa.click('#btn-add');
    await pa.fill('#autofill-input', 'https://example.com/x');
    await pa.click('#autofill-run');
    await pa.click('#form-cancel');
    await openEdit(pa);
    t.check('別のフォームでは読み取るボタンが使える', await pa.isEnabled('#autofill-run'));
    await h.sleep(1800);
    t.check('閉じたあとに届いた結果が別の物件に入らない', await pa.inputValue('[name=layout]') === '', await pa.inputValue('[name=layout]'));
    await pa.click('#form-cancel');
    a.workerDelay = 0;
  });

  await t.step('遅れて届いた住所検索', async () => {
    a.geoDelay = 1200;
    await pa.click('#detail-back');
    await pa.click('#btn-add');
    await pa.fill('#autofill-input', 'https://example.com/x');
    await pa.click('#autofill-run');
    await pa.waitForFunction(() => /項目を入れました/.test(document.getElementById('autofill-status').textContent));
    await pa.click('#btn-pick-on-map');
    await pa.click('#picker-confirm');
    const picked = await pa.textContent('#latlng-view');
    await h.sleep(3000);
    t.check('手で置いた位置を、後から届いた検索結果が動かさない', await pa.textContent('#latlng-view') === picked, picked);
    t.check('手で置いた位置は確定のまま', !(await pa.isVisible('#location-approx')));
    a.geoDelay = 0;
    await pa.click('#form-cancel');
    await pa.evaluate(() => Chintai.session.clearDraft());
  });

  await t.step('重複', async () => {
    const calls = a.workerCalls;
    const asked = [];
    pa.on('dialog', d => { asked.push(d.message()); d.dismiss(); });
    await pa.click('#btn-add');
    await pa.fill('#autofill-input', 'https://www.suumo.jp/chintai/jnc_1?utm_source=line');
    await pa.click('#autofill-run');
    await h.sleep(300);
    t.check('登録済みの URL は読み取る前に知らせる', asked.length === 1 && /共有A/.test(asked[0]) && a.workerCalls === calls, asked.join());
    await pa.click('#form-cancel');
    pa.removeAllListeners('dialog');
  });

  await t.step('読み込み：追加', async () => {
    const n = await pa.evaluate(i => {
      const m = Chintai.model;
      return Chintai.db.bulkWrite([
        m.normalize(i, { name: '古い名前', lat: 1, lng: 1, updatedAt: 1000 }),
        m.normalize('restored', { name: '消えていた物件', lat: 35, lng: 139, createdAt: 5000, updatedAt: 6000 })
      ], 'merge');
    }, id);
    t.check('古いファイルを足しても新しい編集は巻き戻らない', (await get()).name === '共有A');
    t.check('無かった物件だけが足される', n.added === 1 && n.skipped === 1, JSON.stringify(n));
  });

  await t.step('読み込み：置き換え', async () => {
    const file = JSON.stringify({ properties: [{ id, name: '置き換え後', lat: 35, lng: 139, rent: 1000 }, { name: '新規', lat: 35, lng: 139 }] });
    await pa.click('#btn-menu');
    await pa.setInputFiles('#import-file', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(file) });
    await pa.waitForSelector('#import-panel:not([hidden])');
    const saved = pa.waitForEvent('download');
    await pa.click('#import-replace');
    const dl = await saved;
    t.check('置き換える前に今のリストが書き出される', /^bukken-memo-\d{8}\.json$/.test(dl.suggestedFilename()));
    await pb.waitForFunction(() => /置き換え後/.test(document.getElementById('list').textContent) &&
      !/消えていた物件/.test(document.getElementById('list').textContent));
    const d = await get();
    t.check('ファイルの内容に揃い、余りは消える', d.rent === 1000 && await pb.locator('.card').count() === 2);
    t.check('残った物件の相手の★と追加者は変わらない', Object.values(d.ratings).includes(4) && !!d.createdBy);
  });

  await t.step('削除', async () => {
    await pa.evaluate(i => Chintai.db.addComment(i, 'c'), id);
    await pa.evaluate(i => Chintai.db.deleteProperty(i), id);
    const n = await pb.evaluate(([r, i]) => firebase.firestore().collection('lists').doc(r).collection('properties').doc(i)
      .collection('comments').get({ source: 'server' }).then(s => s.size), [t.room, id]);
    t.check('物件を消すと配下のコメントも消える', n === 0, n);
  });

  await t.step('編集中に相手が削除', async () => {
    await pa.evaluate(() => Chintai.ui.showList());
    await openEdit(pa);
    await pa.fill('[name=memo]', '長いメモ');
    await pb.evaluate(r => firebase.firestore().collection('lists').doc(r).collection('properties').get()
      .then(s => Promise.all(s.docs.map(d => d.ref.delete()))), t.room);
    await h.sleep(500);
    await pa.click('#form-save');
    await pa.waitForFunction(() => /削除した物件/.test(document.getElementById('status-toast').textContent));
    await pa.click('#btn-add');
    t.check('保存できなかった内容を＋から取り戻せる', await pa.inputValue('[name=memo]') === '長いメモ');
  });

  await t.step('続けて追加したときの並び', async () => {
    const u = await t.user('たろう');
    const page = await u.open(t.room + '-order');
    await h.ready(page);
    // 送信が終わる前の一瞬も含めて、描画に使われた並びをすべて記録する
    await page.evaluate(() => {
      const M = Chintai.model, sort = M.sort;
      window.orders = [];
      M.sort = (list, key) => { const r = sort(list, key); window.orders.push(r.map(p => Number(p.name))); return r; };
    });
    for (let n = 1; n <= 12; n++) {
      await page.evaluate(i => { Chintai.db.addProperty({ name: String(i), lat: 35, lng: 139, status: 'interested', ratings: {} }); }, n);
      await h.cards(page, n);
      await h.sleep(80);
    }
    const wrong = await page.evaluate(() => orders.filter(o => o.some((n, i) => i && n > o[i - 1])));
    t.check('追加したばかりの物件が、送信中もずっと先頭に出る', wrong.length === 0, JSON.stringify(wrong[0]));
  });

  await t.step('詳細を開いたあとに名前が変わる', async () => {
    const room = t.room + '-name';
    const pages = [];
    for (const name of ['たろう', 'はなこ']) pages.push(await (await t.user(name)).open(room));
    const [mine, theirs] = pages;
    for (const p of pages) await h.ready(p);
    await h.met([[mine, 'たろう'], [theirs, 'はなこ']]);
    await h.seed(theirs, [{ name: '名前の確認' }]);
    await h.cards(mine, 1);
    await mine.click('.card');
    await mine.fill('#comment-input', '書きかけ');
    await theirs.evaluate(() => Chintai.db.setNickname('花子'));
    await mine.waitForFunction(() => /花子/.test(document.getElementById('detail-view').textContent));
    t.check('開いている詳細の名前も変わり、書きかけのコメントは残る',
      await mine.inputValue('#comment-input') === '書きかけ');
  });
});
