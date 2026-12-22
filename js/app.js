// 起動と結線。状態（物件・メンバー・絞り込み・選択）はここが持つ。
(function (Chintai) {
  'use strict';

  var M = Chintai.model;
  var ui = Chintai.ui;

  var properties = [];
  var members = {};
  var filter = null;
  var sortKey = 'newest';
  var selectedId = null;
  var uid = null;
  var roomId = null;
  var didInitialFit = false;
  var detailSignature = '';
  var loaded = false;         // 物件を一度でも受け取ったか
  var searchTimer = null;
  var sync = { fromCache: false, pending: 0 };
  var syncTimer = null;

  function $(id) { return document.getElementById(id); }

  function ctx() {
    return {
      uid: uid,
      members: members,
      selectedId: selectedId,
      sortKey: sortKey,
      total: properties.length,
      // 件数は絞り込み前の全体で数える。絞った結果0件でも残件は残件として見せたい。
      approxCount: properties.filter(M.isLocationApprox).length,
      approxOnly: filter.approxOnly
    };
  }

  function findProperty(id) {
    for (var i = 0; i < properties.length; i++) {
      if (properties[i].id === id) return properties[i];
    }
    return null;
  }

  // 絞り込みと並べ替えの結果を、一覧と地図の両方に同じ配列で渡す。
  // ここを一本にしておくことで、リストに出ている物件と地図のピンが食い違わない。
  function render() {
    var visible = M.sort(M.filter(properties, filter, uid), sortKey);
    ui.renderList(visible, ctx());
    Chintai.map.render(visible, selectedId);
    ui.syncFilterPanel(filter);

    if (!didInitialFit && visible.length) {
      didInitialFit = Chintai.map.fitAll(visible);
    }

    if (ui.isDetailOpen() && selectedId) {
      var p = findProperty(selectedId);
      if (!p) {
        // 同居人が削除した場合は一覧に戻す
        selectedId = null;
        ui.showList();
      } else {
        var sig = signatureOf(p);
        if (sig !== detailSignature) {
          detailSignature = sig;
          ui.showDetail(p, ctx());
        }
      }
    }
  }

  // 詳細に出ている内容の目印。これが変わったときだけ描き直す。
  // 表示名も含める。相手の名前はあとから届くことがあり、含めないと「相手」のまま残る。
  function signatureOf(p) {
    return JSON.stringify([p, Object.keys(members).sort().map(function (id) {
      return [id, members[id].nickname];
    })]);
  }

  function selectProperty(id) {
    selectedId = id;
    var p = findProperty(id);
    if (!p) return;
    detailSignature = signatureOf(p);
    ui.showDetail(p, ctx());
    Chintai.map.focus(p);   // 詳細が出たあとの、隠れていない範囲に合わせる
    render();
  }

  function patchFilter(patch) {
    Object.keys(patch).forEach(function (k) { filter[k] = patch[k]; });
    saveView();
    render();
  }

  function toggleFilterValue(key, value) {
    var list = filter[key].slice();
    var i = list.indexOf(value);
    if (i === -1) list.push(value); else list.splice(i, 1);
    filter[key] = list;
    saveView();
    render();
  }

  function saveView() {
    var state = Chintai.session.loadViewState();
    state.filter = filter;
    state.sortKey = sortKey;
    Chintai.session.saveViewState(state);
  }

  /* ---------- 保存系 ---------- */

  // 書き込みの結果を知らせる。
  // 圏外では、端末に保存した時点で画面には反映されるが、送信が済むまで完了は返らない。
  // 待っていると「押しても何も起きない」ように見えるので、少し待って返らなければ
  // 端末に残したことを先に伝える。
  function report(promise, okText, failText, id, onFail) {
    var settled = false;
    promise.then(function (value) {
      if (settled) return;
      settled = true;
      if (okText) ui.toast(typeof okText === 'function' ? okText(value) : okText);
    }, function (err) {
      settled = true;
      if (onFail) onFail();
      ui.toast(failText + '（' + reason(err, id) + '）');
    });
    setTimeout(function () {
      if (settled) return;
      settled = true;
      if (okText) ui.toast('端末に保存しました。通信が戻ると自動で送ります');
    }, navigator.onLine === false ? 0 : 2500);
  }

  // id は書き換えようとした物件。もう手元に無ければ、相手が消したことが原因とみなす
  // （エラーの種類は Firestore のルール次第で変わるので、それだけでは決めない）。
  function reason(err, id) {
    var code = err && err.code;
    if (code === 'not-found' || (id && !findProperty(id))) return 'ほかの人が削除した物件です';
    if (code === 'permission-denied') return '保存先に拒否されました。Firestore のルールを確認してください';
    if (code === 'resource-exhausted') return '今日の無料枠を使い切りました。明日また試してください';
    return (err && err.message) || String(err);
  }

  function onSave(id, data, rating, snapshot) {
    var promise, note = '';
    if (id) {
      promise = Chintai.db.updateProperty(id, data, rating);
    } else {
      var payload = Object.assign({}, data, { ratings: {} });
      if (rating > 0) payload.ratings[uid] = rating;
      Chintai.session.clearDraft();

      // 追加した物件を地図で見せる。絞り込みで隠れるときは、消えたと思われないよう知らせる。
      var newId = Chintai.db.newPropertyId();
      var added = M.normalize(newId, payload);
      selectedId = newId;
      promise = Chintai.db.addProperty(payload, newId);
      Chintai.map.focus(added);
      if (!M.filter([added], filter, uid).length) note = '（今の絞り込みでは一覧に出ません）';
    }
    report(promise, id ? '保存しました' : '物件を追加しました' + note, '保存できませんでした', id, function () {
      // 入力し直しにならないよう、書いた内容を「＋」から取り戻せるようにする
      Chintai.session.saveDraft(roomId, snapshot);
    });
  }

  function onDelete(id) {
    if (selectedId === id) {
      selectedId = null;
      ui.showList();
    }
    report(Chintai.db.deleteProperty(id), '削除しました', '削除できませんでした');
  }

  function onStatus(id, status) {
    var hidden = filter.statuses.length && filter.statuses.indexOf(status) === -1;
    report(Chintai.db.updateProperty(id, { status: status }),
      '「' + M.statusLabel(status) + '」にしました' + (hidden ? '。一覧と地図からは隠れます' : ''),
      '変更できませんでした', id);
  }

  // 詳細から直接、位置だけを直す。編集フォームを開かずに済ませる。
  // 「あとで直せる」が本当に軽くないと、未確定のまま貯まっていくだけになるため。
  function fixLocation(id) {
    var p = findProperty(id);
    if (!p) return;

    Chintai.ui.startLocationPicker({ lat: p.lat, lng: p.lng }, {
      text: '「' + p.name + '」の位置に、中央の十字を合わせてください'
    }).then(function (picked) {
      if (!picked) return;
      report(Chintai.db.updateProperty(id, {
        lat: picked.lat,
        lng: picked.lng,
        locationFixed: true
      }), '位置を確定しました', '保存できませんでした', id);
    });
  }

  /* ---------- バックアップ ---------- */

  function exportJson() {
    var data = M.toExport(properties);
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var d = new Date();
    var stamp = d.getFullYear() +
      ('0' + (d.getMonth() + 1)).slice(-2) +
      ('0' + d.getDate()).slice(-2);
    a.href = url;
    a.download = 'bukken-memo-' + stamp + '.json';
    a.click();
    // すぐに破棄すると、保存が始まる前に中身が消えるブラウザがある
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    ui.toast(properties.length + '件を書き出しました');
  }

  function importJson(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var list;
      try {
        list = M.parseImport(String(reader.result));
      } catch (e) {
        ui.toast('読み込めませんでした: ' + e.message);
        return;
      }

      importing = list;
      $('import-title').textContent = list.length + '件を読み込み';
      ui.openPanel('import-panel');
    };
    reader.readAsText(file);
  }

  var importing = null;

  function runImport(mode) {
    var list = importing;
    ui.closePanel('import-panel');
    ui.closePanel('menu-panel');
    if (mode === 'replace' && properties.length) exportJson();
    report(Chintai.db.bulkWrite(list, mode), function (n) {
      var parts = [];
      if (n.added) parts.push('追加 ' + n.added + '件');
      if (n.updated) parts.push('更新 ' + n.updated + '件');
      if (n.removed) parts.push('削除 ' + n.removed + '件');
      if (n.skipped) parts.push('今のほうが新しいためそのまま ' + n.skipped + '件');
      return '読み込みました（' + (parts.join('、') || '変更なし') + '）';
    }, '読み込みに失敗しました');
  }

  /* ---------- 画面の結線 ---------- */

  function wireChrome() {
    $('btn-add').addEventListener('click', function () {
      Chintai.form.open(null);
    });

    $('q').addEventListener('input', function () {
      filter.keyword = this.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        // 詳細を開いたまま検索しても結果が見えないので、一覧に戻す
        if (filter.keyword) {
          ui.showList();
          if (ui.currentSnap() === 'peek') ui.setSnap('half');
        }
        render();
      }, 150);
    });

    $('btn-filter').addEventListener('click', function () {
      ui.syncFilterPanel(filter);
      ui.openPanel('filter-panel');
    });
    $('filter-close').addEventListener('click', function () { ui.closePanel('filter-panel'); });
    $('filter-reset').addEventListener('click', function () {
      filter = JSON.parse(JSON.stringify(M.DEFAULT_FILTER));
      filter.keyword = $('q').value;
      saveView();
      render();
    });

    $('btn-menu').addEventListener('click', function () {
      $('share-url').value = Chintai.session.shareUrl(roomId);
      $('nickname-input').value = Chintai.session.getNickname();
      renderMembers();
      renderExtractState();
      renderRooms();
      ui.openPanel('menu-panel');
    });
    $('menu-close').addEventListener('click', function () { ui.closePanel('menu-panel'); });

    $('btn-copy').addEventListener('click', function () {
      var url = Chintai.session.shareUrl(roomId);
      var done = function () { ui.toast('URLをコピーしました'); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
      function fallbackCopy() {
        var input = $('share-url');
        input.select();
        try { document.execCommand('copy'); done(); }
        catch (e) { ui.toast('コピーできませんでした。URLを長押しして選択してください'); }
      }
    });

    if (navigator.share) {
      var shareBtn = $('btn-share');
      shareBtn.hidden = false;
      shareBtn.addEventListener('click', function () {
        navigator.share({
          title: '物件メモ',
          text: '物件メモのリストを共有します',
          url: Chintai.session.shareUrl(roomId)
        }).catch(function () { /* ユーザーが閉じただけなので何もしない */ });
      });
    }

    $('btn-save-nickname').addEventListener('click', function () {
      var name = $('nickname-input').value.trim();
      Chintai.session.setNickname(name);
      report(Chintai.db.setNickname(name), '表示名を保存しました', '保存できませんでした');
    });

    $('btn-save-extract').addEventListener('click', function () {
      Chintai.session.setExtractConfig({
        endpoint: $('extract-endpoint').value.trim(),
        passphrase: $('extract-passphrase').value
      });
      renderExtractState();
      ui.toast('自動入力の設定を保存しました');
    });

    // 端末に古い版が残っているかを、利用者自身が判断できるようにするための目印
    $('app-version').textContent = self.CHINTAI_VERSION + '（' + self.CHINTAI_VERSION_NOTE + '）';

    // 保存済みのキャッシュと Service Worker を捨てて取り直す。
    // 物件データは Firestore にあるので、この操作で失われるものはない。
    $('btn-refresh-app').addEventListener('click', function () {
      ui.toast('最新版を取り直しています…');
      var jobs = [];
      if (window.caches && caches.keys) {
        jobs.push(caches.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) { return caches.delete(k); }));
        }));
      }
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        jobs.push(navigator.serviceWorker.getRegistrations().then(function (regs) {
          return Promise.all(regs.map(function (r) { return r.unregister(); }));
        }));
      }
      Promise.all(jobs).catch(function () { /* 消せなくても読み込み直しは試す */ })
        .then(function () { location.reload(); });
    });

    $('import-cancel').addEventListener('click', function () { ui.closePanel('import-panel'); });
    $('import-merge').addEventListener('click', function () { runImport('merge'); });
    $('import-replace').addEventListener('click', function () { runImport('replace'); });
    $('btn-export').addEventListener('click', exportJson);
    $('btn-import').addEventListener('click', function () { $('import-file').click(); });
    $('import-file').addEventListener('change', function () {
      if (this.files && this.files[0]) importJson(this.files[0]);
      this.value = '';
    });
  }

  // 合言葉そのものは画面に出さず、設定済みかどうかだけ示す
  function renderExtractState() {
    var conf = Chintai.session.getExtractConfig();
    $('extract-endpoint').value = conf.endpoint || '';
    $('extract-passphrase').value = conf.passphrase || '';
    $('extract-state').textContent = !(conf.endpoint && conf.passphrase)
      ? '未設定（手入力のみ）'
      : conf.passphrase.length < 12
        ? '設定済み。ただし合言葉が短く、当てられるおそれがあります。12文字以上に変えるのがおすすめです'
        : '設定済み。物件の追加画面で使えます';
  }

  function renderRooms() {
    var others = Chintai.session.listRooms().filter(function (r) {
      return r.id !== roomId && r.count !== 0;   // 空のまま離れたリストは出さない
    });
    $('rooms-block').hidden = !others.length;
    $('rooms-list').innerHTML = '';
    others.forEach(function (r) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn--ghost';
      b.textContent = r.label ? '「' + r.label + '」など ' + r.count + '件' : '以前のリスト';
      var when = document.createElement('small');
      when.textContent = new Date(r.openedAt).toLocaleDateString('ja-JP') + ' に使用';
      b.appendChild(when);
      b.addEventListener('click', function () { location.hash = 'room=' + encodeURIComponent(r.id); });
      $('rooms-list').appendChild(b);
    });
  }

  // 圏外かどうか。起動直後は必ず控えから表示されるので、少し続いたときだけ圏外とみなす。
  function updateSync(next) {
    if (next) sync = next;
    clearTimeout(syncTimer);
    if (navigator.onLine === false) return ui.renderSync(true, sync.pending);
    if (!sync.fromCache && !sync.pending) return ui.renderSync(false, 0);
    syncTimer = setTimeout(function () { ui.renderSync(sync.fromCache, sync.pending); }, 5000);
  }

  // ほかのアプリの「共有」から開かれたとき、渡された URL か文字を取り出す
  function takeShared() {
    var q = new URLSearchParams(location.search);
    var text = [q.get('share_url'), q.get('share_text'), q.get('share_title')]
      .filter(Boolean).join('\n');
    if (!text) return '';
    ['share_url', 'share_text', 'share_title'].forEach(function (k) { q.delete(k); });
    var rest = q.toString();
    // 読み込み直したときに、もう一度フォームが開かないようにする
    history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
    // 共有の文には「物件名 https://...」と混ざって入ることが多い。URL があればそれを使う。
    var url = text.match(/https?:\/\/[^\s"'<>]+/);
    return url ? url[0] : text;
  }

  function renderMembers() {
    var names = Object.keys(members).map(function (u) {
      var n = members[u].nickname;
      return (n || (u === uid ? 'あなた' : '名前未設定')) + (u === uid ? '（あなた）' : '');
    });
    $('members-view').textContent = names.length
      ? 'このリストの参加者：' + names.join('、')
      : '';
  }

  /* ---------- 起動 ---------- */

  function start() {
    var room = Chintai.session.resolveRoomId();
    roomId = room.id;
    Chintai.session.syncHash(roomId);
    var shared = takeShared();

    // 開いたままの画面で別のリストの URL に移ったとき。# の変化だけでは読み込み直されない。
    window.addEventListener('hashchange', function () {
      var next = Chintai.session.roomFromHash();
      if (next && next !== roomId) location.reload();
    });
    window.addEventListener('online', function () { updateSync(); });
    window.addEventListener('offline', function () { updateSync(); });

    var view = Chintai.session.loadViewState();
    filter = Object.assign(JSON.parse(JSON.stringify(M.DEFAULT_FILTER)), view.filter || {});
    filter.keyword = '';
    // 「未確定だけを見る」は作業中の一時的な状態。開き直したら全件に戻す。
    filter.approxOnly = false;
    sortKey = view.sortKey || 'newest';

    Chintai.map.init('map', { onSelect: selectProperty });

    function panel(id, close) {
      return {
        isOpen: function () { return ui.isPanelOpen(id); },
        close: close || function () { ui.closePanel(id); }
      };
    }
    Chintai.nav.init([
      { isOpen: ui.isPicking, close: ui.cancelPicker },
      panel('import-panel'),
      panel('form-panel', function () { Chintai.form.requestClose(); }),
      panel('filter-panel'),
      panel('menu-panel'),
      { isOpen: ui.isDetailOpen, close: ui.showList }
    ]);

    ui.init({
      onSelect: selectProperty,
      onStatus: onStatus,
      onEdit: function (id) { Chintai.form.open(findProperty(id)); },
      onRate: function (id, value) {
        report(Chintai.db.setRating(id, value), '', '評価を保存できませんでした', id);
      },
      onAddComment: function (id, text) {
        report(Chintai.db.addComment(id, text), '', 'コメントを送れませんでした', id);
      },
      onWatchComments: function (id, cb) {
        return Chintai.db.subscribeComments(id, cb, function () { /* 権限エラー等は握りつぶす */ });
      },
      onSortChange: function (key) { sortKey = key; saveView(); render(); },
      onFilterPatch: patchFilter,
      onFilterToggle: toggleFilterValue,
      onFixLocation: fixLocation,
      onToggleApproxOnly: function () {
        patchFilter({ approxOnly: !filter.approxOnly });
      }
    });

    Chintai.form.init({
      onSave: onSave,
      onDelete: onDelete,
      getUid: function () { return uid; },
      findByUrl: function (url, exceptId) { return M.findByUrl(properties, url, exceptId); },
      loadDraft: function () { return Chintai.session.loadDraft(roomId); },
      saveDraft: function (snapshot) { Chintai.session.saveDraft(roomId, snapshot); },
      clearDraft: Chintai.session.clearDraft
    });

    wireChrome();
    ui.syncFilterPanel(filter);

    Chintai.db.init(roomId).then(function (myUid) {
      uid = myUid;

      // 参加の記録と名前の入力を待たずに、物件の表示を始める。
      // 参加の記録は書き込みなので圏外では完了が返らず、待つと何も表示されない。
      var ask = !Chintai.session.wasWelcomed();
      if (ask) askNickname(room);
      else join();

      Chintai.db.subscribeProperties(function (list) {
        loaded = true;
        properties = list;
        Chintai.session.rememberRoom(roomId, {
          count: list.length,
          label: list.length ? list[0].name : ''
        });
        render();
      }, function (err) {
        ui.toast('データを読み込めませんでした（' + reason(err) + '）');
      }, updateSync);

      Chintai.db.subscribeMembers(function (map) {
        members = map;
        renderMembers();
        if (loaded) render();
      }, function () { /* メンバー情報は無くても本体は使える */ });

      if (shared && !ask) Chintai.form.open(null, shared);
    }).catch(function (err) {
      $('boot-error-msg').textContent =
        'Firebase に接続できませんでした。通信状況を確認して開き直してください。（' +
        (err && err.code ? err.code : err) + '）';
      ui.openPanel('boot-error');
    });
  }

  function join() {
    Chintai.db.joinRoom(Chintai.session.getNickname())
      .catch(function () { /* 名前が出ないだけで、物件は使える */ });
  }

  // 初回のみ名前を尋ねる。共有URLから来た場合は、参加した旨を伝える。
  function askNickname(room) {
    if (room.joined) {
      $('welcome-desc').textContent = '共有リストに参加します。表示名を決めてください。';
    }
    ui.openPanel('welcome-panel');
    $('welcome-nickname').focus();

    function done() {
      Chintai.session.setNickname($('welcome-nickname').value.trim());
      Chintai.session.setWelcomed();
      ui.closePanel('welcome-panel');
      join();
    }

    $('welcome-start').addEventListener('click', done);
    $('welcome-nickname').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) done();
    });
  }

  window.addEventListener('DOMContentLoaded', start);

  // Service Worker はエミュレータでの動作確認中は登録しない（古い資産を掴むのを避ける）
  if ('serviceWorker' in navigator && !/[?&]emulator=1/.test(location.search)) {
    window.addEventListener('load', function () {
      var hadOne = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        // 初めて入ったときは更新ではないので知らせない
        if (!hadOne) { hadOne = true; return; }
        // 読み込んだ時点で新しい版だった場合も入れ替わりは起きる。画面が古いときだけ知らせる。
        fetch('js/version.js', { cache: 'no-store' }).then(function (res) { return res.text(); })
          .then(function (text) {
            if (text.indexOf("'" + self.CHINTAI_VERSION + "'") !== -1) return;
            ui.toast('新しい版があります', { label: '更新', onClick: function () { location.reload(); } });
          }).catch(function () { /* 次に開いたときに新しくなる */ });
      });

      // updateViaCache: 版の番号（js/version.js）を古いキャッシュから読ませない
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
        // ホーム画面から使うと何日も開いたままになる。戻ってきたときに更新を確かめる。
        var checkedAt = Date.now();
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState !== 'visible' || Date.now() - checkedAt < 3600000) return;
          checkedAt = Date.now();
          reg.update().catch(function () { /* 圏外なら次の機会に */ });
        });
      }).catch(function () { /* 失敗しても本体は動く */ });
    });
  }
})(window.Chintai = window.Chintai || {});
