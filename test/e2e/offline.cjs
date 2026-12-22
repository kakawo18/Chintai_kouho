// 圏外・リストの切り替え・初回起動
const h = require('./helpers.cjs');
const BACKEND = /127\.0\.0\.1:(8080|9099)/;

h.run('offline', async t => {
  const a = await t.user('たろう');
  let page = await a.open();
  await h.ready(page);

  await t.step('圏外で起動', async () => {
    await h.seed(page, [{ name: '圏外でも見たい' }]);
    await h.sleep(600);
    await page.close();
    await a.ctx.route(BACKEND, r => r.abort());
    page = await a.open();
    await h.cards(page, 1);
    t.check('圏外で開いても一覧が出る', true);
  });

  await t.step('圏外で追加', async () => {
    await page.click('#btn-add');
    await page.fill('[name=name]', '圏外で追加');
    await page.click('#btn-pick-on-map');
    await page.click('#picker-confirm');
    await page.click('#form-save');
    await h.cards(page, 2);
    t.check('追加した物件が先頭に出る', /圏外で追加/.test(await page.locator('.card').first().textContent()));
    await page.waitForFunction(() => /端末に保存しました/.test(document.getElementById('status-toast').textContent));
    t.check('端末に残っていることを知らせる', true);
    await page.waitForFunction(() => /未送信 1件/.test(document.getElementById('sync-pill').textContent));
    t.check('未送信の件数が出る', true);
    await a.ctx.unroute(BACKEND);
    const b = await t.user('はなこ');
    const pb = await b.open();
    await pb.waitForFunction(() => document.querySelectorAll('.card').length === 2, null, { timeout: 25000 });
    t.check('通信が戻ると相手に届く', true);
    await page.waitForFunction(() => document.getElementById('sync-pill').hidden, null, { timeout: 15000 });
    t.check('送り終えると表示が消える', true);
  });

  await t.step('リストの切り替え', async () => {
    const own = 'own-' + t.room;
    const c = await t.user('じろう');
    const p = await c.open(own);
    await h.ready(p);
    await h.seed(p, [{ name: '自分の物件' }]);
    await h.cards(p, 1);
    await p.evaluate(u => { location.href = u; }, t.url());
    await h.cards(p, 2);
    t.check('開いたまま共有 URL に移れる', true);
    await p.click('#btn-menu');
    t.check('元のリストがメニューに残る', /自分の物件/.test(await p.textContent('#rooms-list')));
    await p.click('#rooms-list button');
    await p.waitForFunction(() => /自分の物件/.test(document.getElementById('list').textContent));
    t.check('元のリストに戻れる', p.url().includes(own));
  });

  await t.step('初回起動', async () => {
    const d = await t.user(null);
    const p = await d.open();
    await p.waitForSelector('#welcome-panel:not([hidden])');
    await p.waitForFunction(() => document.querySelectorAll('.card').length === 2);
    t.check('名前を聞いている間に一覧を読み込んでおく', true);
    await p.click('#welcome-start');
    await h.sleep(300);
    await p.reload();
    await h.ready(p);
    t.check('名前なしで始めた人に毎回は聞かない', !(await p.isVisible('#welcome-panel')));
  });
});
