// 操作の途中で邪魔されない・戻れる・少ない手数で済むこと
const h = require('./helpers.cjs');

h.run('ux', async t => {
  const a = await t.user('たろう');
  const page = await a.open();
  await h.ready(page);
  const ids = await h.seed(page, Array.from({ length: 14 }, (_, i) =>
    ({ name: '物件' + i, rent: 70000 + i * 1000, lat: 35.44 + i * 0.004, lng: 139.62, structure: i % 2 ? '木造' : '鉄筋コンクリート造' })));
  await h.cards(page, 14);
  const id = ids[3];
  const card = page.locator('.card', { hasText: '物件3' }).first();
  const back = async () => { await page.goBack().catch(() => {}); await h.sleep(250); };

  await t.step('詳細', async () => {
    await page.evaluate(() => Chintai.ui.setSnap('full'));
    await page.evaluate(() => { document.getElementById('sheet-scroll').scrollTop = 500; });
    const top = await page.evaluate(() => document.getElementById('sheet-scroll').scrollTop);
    await card.evaluate(e => e.click());
    t.check('詳細は先頭から表示される', await page.evaluate(() => document.getElementById('sheet-scroll').scrollTop) === 0);

    await page.click('#detail-status [data-value=scheduled]');
    await page.waitForSelector('#detail-status [data-value=scheduled].is-on');
    t.check('詳細からひと押しでステータスを変えられる', (await h.stored(page, t.room, id)).status === 'scheduled');

    await page.fill('#comment-input', '書きかけ');
    await page.evaluate(() => { window.__first = document.getElementById('comment-input'); });
    await page.evaluate(i => Chintai.db.setRating(i, 4), id);
    await page.waitForFunction(() => document.getElementById('comment-input') !== window.__first);
    t.check('描き直しても書きかけのコメントとカーソルが残る', await page.inputValue('#comment-input') === '書きかけ' &&
      await page.evaluate(() => document.activeElement.id === 'comment-input'));
    await page.click('#comment-send');
    await page.waitForFunction(() => /書きかけ/.test(document.getElementById('comment-list').textContent));
    await page.click('#detail-back');
    t.check('一覧に戻ると見ていた位置に戻る', Math.abs(await page.evaluate(() => document.getElementById('sheet-scroll').scrollTop) - top) < 3);
  });

  await t.step('ピンの位置', async () => {
    await page.evaluate(() => Chintai.ui.setSnap('peek'));
    await card.evaluate(e => e.click());
    await h.sleep(900);
    const pin = await page.locator('.pin--selected').boundingBox();
    const sheet = await page.locator('#sheet').boundingBox();
    t.check('選んだピンが詳細や検索欄に隠れない', pin.y > 60 && pin.y + pin.height < sheet.y - 10, JSON.stringify([pin.y, sheet.y]));
  });

  await t.step('戻る操作', async () => {
    await page.click('#detail-edit');
    await h.sleep(100);
    await back();
    t.check('戻るで編集だけが閉じる', !(await page.isVisible('#form-panel')) && await page.isVisible('#detail-view'));
    await back();
    t.check('もう一度戻ると一覧になる', await page.isVisible('#list-view') && page.url().includes(t.room));
    await page.click('#btn-menu');
    await page.click('#menu-close');
    await h.sleep(300);
    t.check('ボタンで閉じたら履歴の目印も片付く', await page.evaluate(() => !(history.state && history.state.layer)));
    await page.click('#btn-filter');
    await page.keyboard.press('Escape');
    t.check('Esc でも閉じる', !(await page.isVisible('#filter-panel')));
    await h.sleep(200);
  });

  await t.step('地図の描き直し', async () => {
    await page.evaluate(() => document.querySelectorAll('.pin-wrap').forEach(e => { e.dataset.old = '1'; }));
    await page.evaluate(i => Chintai.db.updateProperty(i, { rent: 99000 }), ids[5]);
    await page.waitForFunction(() => document.querySelectorAll('.pin-wrap:not([data-old])').length > 0);
    const n = await page.locator('.pin-wrap:not([data-old])').count();
    t.check('変わったピンだけを作り直す', n === 1, n);
  });

  await t.step('検索と絞り込み', async () => {
    await card.evaluate(e => e.click());
    await page.fill('#q', '物件7');
    await h.cards(page, 1);
    t.check('詳細を開いたまま検索すると結果の一覧に切り替わる', await page.isVisible('.card'));
    await page.fill('#q', '');
    await h.cards(page, 14);
    await page.click('#btn-filter');
    await page.click('#f-structures .chip:text-is("木造")');
    await h.cards(page, 7);
    t.check('構造で絞れる', await page.textContent('#filter-badge') === '1');
    await page.click('#filter-reset');
    await page.locator('#f-max-rent').pressSequentially('7.5万');
    await h.cards(page, 5);   // 7万〜7.5万の6件のうち、1件は上で 9.9万に変えてある
    t.check('家賃の上限を「7.5万」で入れられる', await page.inputValue('#f-max-rent') === '7.5万');
    await page.click('#filter-reset');
    await page.click('#filter-close');
    await h.sleep(200);
  });

  await t.step('書きかけ', async () => {
    await page.click('#btn-add');
    await page.fill('[name=name]', '途中の物件');
    await page.selectOption('#structure-select', '木造');
    await h.sleep(600);
    await page.reload();
    await h.ready(page);
    await page.click('#btn-add');
    t.check('アプリが閉じられても書きかけが残る', await page.inputValue('[name=name]') === '途中の物件' &&
      await page.inputValue('#structure-select') === '木造' && await page.isVisible('#draft-note'));
    await page.click('#draft-discard');
    t.check('消して最初から書ける', await page.inputValue('[name=name]') === '' && !(await page.isVisible('#draft-note')));
    await page.click('#form-cancel');
    await card.evaluate(e => e.click());
    await page.click('#detail-edit');
    await page.fill('[name=memo]', '未保存');
    let asked = 0;
    page.once('dialog', d => { asked++; d.dismiss(); });
    await page.click('#form-cancel');
    t.check('編集の変更は確認なしに捨てない', asked === 1 && await page.isVisible('#form-panel'));
    page.once('dialog', d => d.accept());
    await page.click('#form-cancel');
  });

  await t.step('共有から追加', async () => {
    const p = await a.open(null, '&share_text=' + encodeURIComponent('すてきな物件 https://example.com/room/1'));
    await p.waitForSelector('#form-panel:not([hidden])');
    t.check('ほかのアプリから共有した URL が入った状態で開く', await p.inputValue('#autofill-input') === 'https://example.com/room/1');
    t.check('読み込み直しても二度は開かない', !p.url().includes('share_text'));
  });
});
