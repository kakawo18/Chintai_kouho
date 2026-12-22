// アプリ本体をキャッシュしてオフラインでも起動できるようにする。
// 地図タイルは「一度見たエリア」だけを残す。OSM の利用規約に反する一括取得はしない。
//
// 更新の扱いについて:
//   以前はキャッシュ優先で配信していたため、更新後に「新しい HTML と古い JS」が
//   混ざり、画面にボタンはあるのに何も起きない状態が起こり得た。
//   そこでアプリ本体は通信優先にし、通信できないときだけキャッシュを使う。
//
//   ただし電波が弱い場所では、通信が「失敗」せず長く待たされる。そのため入口の
//   HTML が一定時間で返らなければキャッシュで起動し、その画面が読む JS や CSS も
//   すべてキャッシュから返す。途中で混ぜないので、版は必ず揃う。
importScripts('js/version.js');

var SHELL_CACHE = 'chintai-shell-' + self.CHINTAI_VERSION;
var TILE_CACHE = 'chintai-tiles-v1';
var TILE_LIMIT = 400;
var SLOW_MS = 4000;

var SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/style.css',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png',
  './vendor/leaflet/images/marker-shadow.png',
  './vendor/leaflet/images/layers.png',
  './vendor/leaflet/images/layers-2x.png',
  './vendor/firebase/firebase-app-compat.js',
  './vendor/firebase/firebase-auth-compat.js',
  './vendor/firebase/firebase-firestore-compat.js',
  './js/version.js',
  './js/firebase-config.js',
  './js/model.js',
  './js/session.js',
  './js/db.js',
  './js/geo.js',
  './js/extract.js',
  './js/nav.js',
  './js/map.js',
  './js/ui.js',
  './js/form.js',
  './js/app.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      // cache: 'reload' を付けないとブラウザのHTTPキャッシュから古い版を拾い、
      // 新しいキャッシュに古い中身が入ってしまう。
      return cache.addAll(SHELL.map(function (url) {
        return new Request(url, { cache: 'reload' });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== SHELL_CACHE && key !== TILE_CACHE) return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

/* ---------- 地図タイル ---------- */

// 古いタイルから捨てて、キャッシュが際限なく膨らまないようにする。
// 1枚ごとに全件を数えると地図を動かすたびに重くなるので、まとめて行う。
var tilePuts = 0;
function trimTiles(cache) {
  if (++tilePuts % 25 !== 0) return Promise.resolve();
  return cache.keys().then(function (keys) {
    return Promise.all(keys.slice(0, Math.max(0, keys.length - TILE_LIMIT)).map(function (k) {
      return cache.delete(k);
    }));
  });
}

// <img> が出すタイルの要求は中身を確かめられない形（opaque）で返り、そのままでは
// 成否が分からないためキャッシュできない。cors で取り直して、成功したものだけを残す。
// cors で取れなければ、残すのは諦めて元の要求のまま表示だけする。
function fetchTile(req, cache) {
  return fetch(req.url, { mode: 'cors', credentials: 'omit' }).then(function (res) {
    if (!res.ok) return res;
    return cache.put(req.url, res.clone())
      .then(function () { return trimTiles(cache); })
      .catch(function () { /* 保存できなくても表示はできる */ })
      .then(function () { return res; });
  }, function () { return fetch(req); });
}

// 配信元が示した期限の内側なら、手元のタイルをそのまま使って取りに行かない
function isFresh(res) {
  var expires = Date.parse(res.headers.get('expires') || '');
  return !isNaN(expires) && expires > Date.now();
}

function respondTile(event) {
  event.respondWith(caches.open(TILE_CACHE).then(function (cache) {
    return cache.match(event.request.url).then(function (cached) {
      if (cached && isFresh(cached)) return cached;
      var network = fetchTile(event.request, cache);
      if (!cached) return network;
      event.waitUntil(network.catch(function () { /* 圏外なら手元のものを使い続ける */ }));
      return cached;
    });
  }));
}

/* ---------- アプリ本体 ---------- */

// キャッシュで起動した画面。ここに入っている画面には、以降もキャッシュから返す。
var cachedClients = new Set();

function store(key, res) {
  if (!res || res.status !== 200) return;
  var copy = res.clone();
  caches.open(SHELL_CACHE).then(function (cache) { return cache.put(key, copy); })
    .catch(function () { /* 保存できなくても表示はできる */ });
}

function respondPage(event, url) {
  // 共有で開いたときの ?url=... は、ページの中身には関係しない
  var key = url.origin + url.pathname;

  function fromCache() {
    return caches.match(key).then(function (hit) {
      // 直接開いた URL がキャッシュに無い場合でも、入口だけは返して起動させる
      return hit || caches.match('./index.html');
    }).then(function (res) {
      if (res && event.resultingClientId) cachedClients.add(event.resultingClientId);
      return res;
    });
  }

  event.respondWith(new Promise(function (resolve) {
    var settled = false;
    function settle(res) {
      if (settled || !res) return false;
      settled = true;
      resolve(res);
      return true;
    }

    var timer = setTimeout(function () { fromCache().then(settle); }, SLOW_MS);
    fetch(event.request).then(function (res) {
      clearTimeout(timer);
      // 先にキャッシュで起動していたら、遅れて届いた新しい HTML だけを保存しない
      if (!settled) { store(key, res); settle(res); }
    }, function () {
      clearTimeout(timer);
      fromCache().then(function (res) { settle(res || Response.error()); });
    });
  }));
}

function respondAsset(event, url) {
  // vendor の中身は同じ版のあいだ変わらない。合わせて 700KB あるので毎回は確かめない。
  var cacheFirst = cachedClients.has(event.clientId) || url.pathname.indexOf('/vendor/') !== -1;

  function network() {
    return fetch(event.request).then(function (res) { store(event.request, res); return res; });
  }

  event.respondWith(cacheFirst
    ? caches.match(event.request).then(function (hit) { return hit || network(); })
    : network().catch(function () {
        return caches.match(event.request).then(function (hit) { return hit || Response.error(); });
      }));
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);

  if (url.hostname === 'tile.openstreetmap.org') return respondTile(event);
  // Firestore / 認証 / 住所検索 / 物件の画像などは、ネットワークに任せる
  if (url.origin !== location.origin) return;
  if (req.mode === 'navigate') return respondPage(event, url);
  respondAsset(event, url);
});
