// ボトムシート、一覧、詳細カード、絞り込み、メニュー。DOM の描画はすべてここに集約する。
(function (Chintai) {
  'use strict';

  var M = Chintai.model;
  var handlers = {};
  var els = {};
  var snap = 'peek';
  var SNAPS = ['peek', 'half', 'full'];
  var detailUnsub = null;
  var detailId = null;
  var detailCtx = null;
  var comments = null;      // 開いている物件のコメント。描き直しても読み込み直さない
  var listScroll = 0;       // 詳細から戻ったときに、一覧を見ていた位置へ戻すため

  function $(id) { return document.getElementById(id); }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function relTime(ms) {
    if (!ms) return '';
    var diff = Date.now() - ms;
    if (diff < 60000) return 'たった今';
    if (diff < 3600000) return Math.floor(diff / 60000) + '分前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + '時間前';
    if (diff < 604800000) return Math.floor(diff / 86400000) + '日前';
    return new Date(ms).toLocaleDateString('ja-JP');
  }

  function init(h) {
    handlers = h || {};
    els = {
      sheet: $('sheet'),
      handle: $('sheet-handle'),
      scroll: $('sheet-scroll'),
      listView: $('list-view'),
      list: $('list'),
      listEmpty: $('list-empty'),
      listCount: $('list-count'),
      sortSelect: $('sort-select'),
      detailView: $('detail-view'),
      toast: $('status-toast'),
      filterBadge: $('filter-badge'),
      approxFilter: $('approx-filter')
    };

    els.approxFilter.addEventListener('click', function () {
      handlers.onToggleApproxOnly();
    });

    M.SORTS.forEach(function (s) {
      var opt = document.createElement('option');
      opt.value = s.key;
      opt.textContent = s.label;
      els.sortSelect.appendChild(opt);
    });
    els.sortSelect.addEventListener('change', function () {
      handlers.onSortChange(els.sortSelect.value);
    });

    initSheetGestures();
    initFilterPanel();
    initPicker();
    setSnap('peek');
    window.addEventListener('resize', function () { setSnap(snap); });
    return els;
  }

  /* ---------- ボトムシート ---------- */

  function peekPx() {
    var v = getComputedStyle(document.documentElement).getPropertyValue('--peek');
    return parseInt(v, 10) || 92;
  }

  // シートの高さ＝画面に見えている量。段階ごとの目標高さを返す。
  function snapHeight(name) {
    if (name === 'full') return window.innerHeight * 0.88;
    if (name === 'half') return window.innerHeight * 0.5;
    return peekPx();
  }

  function setVisible(px) {
    document.documentElement.style.setProperty('--sheet-visible', px + 'px');
  }

  function setSnap(name) {
    snap = name;
    els.sheet.style.height = '';
    els.sheet.classList.remove('sheet--peek', 'sheet--half', 'sheet--full');
    els.sheet.classList.add('sheet--' + name);
    setVisible(snapHeight(name));
    // 折りたたむときは中身のスクロール位置も戻す（次に開いたとき途中から始まらないように）
    if (name === 'peek') els.scroll.scrollTop = 0;
  }

  function currentSnap() { return snap; }

  // ハンドルはドラッグでもタップでも動かせるようにする。
  // 移動量が小さいときはタップとみなして次の段階へ送る。
  function initSheetGestures() {
    var startY = 0, startHeight = 0, dragging = false, moved = 0;

    els.handle.addEventListener('pointerdown', function (e) {
      if (window.matchMedia('(min-width: 860px)').matches) return;
      dragging = true;
      moved = 0;
      startY = e.clientY;
      startHeight = els.sheet.offsetHeight;
      els.sheet.classList.add('is-dragging');
      els.handle.setPointerCapture(e.pointerId);
    });

    els.handle.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var dy = startY - e.clientY;   // 上に引くほど高くする
      moved = Math.max(moved, Math.abs(dy));
      var next = Math.min(Math.max(startHeight + dy, peekPx()), snapHeight('full'));
      els.sheet.style.height = next + 'px';
      setVisible(next);
    });

    function end() {
      if (!dragging) return;
      dragging = false;
      els.sheet.classList.remove('is-dragging');

      if (moved < 6) {
        var i = SNAPS.indexOf(snap);
        setSnap(SNAPS[(i + 1) % SNAPS.length]);
        return;
      }

      var current = els.sheet.offsetHeight;
      var best = SNAPS[0], bestDist = Infinity;
      SNAPS.forEach(function (name) {
        var d = Math.abs(snapHeight(name) - current);
        if (d < bestDist) { bestDist = d; best = name; }
      });
      setSnap(best);
    }

    els.handle.addEventListener('pointerup', end);
    els.handle.addEventListener('pointercancel', end);
  }

  /* ---------- 位置ピッカー ---------- */

  // フォームからも、詳細の「位置を確定する」からも同じものを使う。
  // 決めた位置を Promise で返し、やめた場合は null を返す。
  var pickerResolve = null;
  var DEFAULT_PICKER_TEXT = '地図を動かして、中央の十字を物件の位置に合わせてください';

  function initPicker() {
    $('picker-cancel').addEventListener('click', function () { endPicker(null); });
    $('picker-confirm').addEventListener('click', function () {
      endPicker(Chintai.map.pickedPosition());
    });
  }

  function startLocationPicker(initial, options) {
    var opts = options || {};
    $('picker-text').textContent = opts.text || DEFAULT_PICKER_TEXT;
    $('crosshair').hidden = false;
    $('picker-bar').hidden = false;
    Chintai.map.startPicker(initial);
    Chintai.nav.sync();
    return new Promise(function (resolve) {
      // 前回の呼び出しが残っていたら、やめた扱いで閉じてから始める
      if (pickerResolve) pickerResolve(null);
      pickerResolve = resolve;
    });
  }

  function endPicker(position) {
    $('crosshair').hidden = true;
    $('picker-bar').hidden = true;
    Chintai.map.stopPicker();
    Chintai.nav.sync();
    var resolve = pickerResolve;
    pickerResolve = null;
    if (resolve) resolve(position);
  }

  /* ---------- 一覧 ---------- */

  function nameOf(uid, ctx) {
    if (!uid) return '不明';
    var m = ctx.members[uid];
    if (m && m.nickname) return m.nickname;
    return uid === ctx.uid ? 'あなた' : '相手';
  }

  function starsHtml(value) {
    var out = '';
    for (var i = 1; i <= 5; i++) {
      out += '<span class="star' + (i <= value ? ' is-on' : '') + '">★</span>';
    }
    return '<span class="stars">' + out + '</span>';
  }

  // ★は人ごとに持つので、評価がある人ぶんだけ並べる（自分を先頭にする）
  function ratingRowsHtml(p, ctx) {
    var uids = Object.keys(p.ratings).filter(function (u) { return p.ratings[u] > 0; });
    uids.sort(function (a, b) { return a === ctx.uid ? -1 : b === ctx.uid ? 1 : 0; });
    if (!uids.length) return '';
    return '<span class="stars-row">' + uids.map(function (u) {
      return '<span><span class="stars__who">' + escapeHtml(nameOf(u, ctx)) + '</span>' +
        starsHtml(p.ratings[u]) + '</span>';
    }).join('') + '</span>';
  }

  function metaLine(p) {
    var parts = [];
    if (p.layout) parts.push(p.layout);
    if (p.areaSqm !== null) parts.push(p.areaSqm + '㎡');
    // 1行に収めたいので短い言い方（RC / SRC など）を使う
    if (p.structure) parts.push(M.structureShort(p.structure));
    if (p.station) parts.push(p.station + '駅' + (p.walkMin !== null ? ' 徒歩' + p.walkMin + '分' : ''));
    if (p.address && !parts.length) parts.push(p.address);
    return parts.join(' ・ ');
  }

  function renderList(properties, ctx) {
    els.listCount.textContent = properties.length + '件';
    els.sortSelect.value = ctx.sortKey;
    els.list.innerHTML = '';

    // 未確定が1件も無ければ出さない。片付いたら消えるほうが、残件が意味を持つ。
    els.approxFilter.hidden = ctx.approxCount === 0;
    els.approxFilter.textContent = '位置 要確認 ' + ctx.approxCount + '件';
    els.approxFilter.classList.toggle('is-on', !!ctx.approxOnly);

    if (!properties.length) {
      els.listEmpty.hidden = false;
      els.listEmpty.textContent = ctx.total === 0
        ? 'まだ物件がありません。右下の＋から追加してください。'
        : ctx.approxOnly
          ? '位置が未確定の物件はありません。'
          : '条件に合う物件がありません。絞り込みを見直してください。';
      return;
    }
    els.listEmpty.hidden = true;

    var frag = document.createDocumentFragment();
    properties.forEach(function (p) {
      var total = M.monthlyTotal(p);
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'card' + (p.id === ctx.selectedId ? ' is-selected' : '');
      card.innerHTML =
        '<span class="card__top">' +
          '<span class="card__name">' + escapeHtml(p.name) + '</span>' +
          '<span class="card__price">' + (total === null ? '—' : M.formatMan(total) + '円') + '</span>' +
        '</span>' +
        '<span class="card__meta">' + escapeHtml(metaLine(p)) + '</span>' +
        '<span class="card__foot">' +
          '<span class="tag" style="background:' + M.statusColor(p.status) + '">' +
            escapeHtml(M.statusLabel(p.status)) + '</span>' +
          (M.isLocationApprox(p) ? '<span class="tag tag--unsure">位置 要確認</span>' : '') +
          ratingRowsHtml(p, ctx) +
          '<span class="card__updated">' +
            (p.updatedAt ? escapeHtml(nameOf(p.updatedBy, ctx)) + ' ' + relTime(p.updatedAt) : '') +
          '</span>' +
        '</span>';
      card.addEventListener('click', function () { handlers.onSelect(p.id); });
      frag.appendChild(card);
    });
    els.list.appendChild(frag);
  }

  /* ---------- 詳細 ---------- */

  function specRow(label, value) {
    if (value === null || value === undefined || value === '' || value === '—') return '';
    return '<tr><th>' + escapeHtml(label) + '</th><td>' + value + '</td></tr>';
  }

  function showDetail(p, ctx) {
    // 同じ物件の描き直しか、別の物件を開いたのか。相手が★を付けただけで描き直しは
    // 起きるので、書きかけのコメントと見ていた位置を引き継がないと途中で消える。
    var same = isDetailOpen() && detailId === p.id;
    var typing = same ? $('comment-input') : null;
    var kept = typing && {
      text: typing.value, focused: document.activeElement === typing,
      start: typing.selectionStart, end: typing.selectionEnd
    };
    var scroll = same ? els.scroll.scrollTop : 0;
    if (!isDetailOpen()) listScroll = els.scroll.scrollTop;
    detailId = p.id;
    detailCtx = ctx;

    var total = M.monthlyTotal(p);
    var initial = M.initialCost(p);
    var age = M.buildingAge(p);

    // 出せなかったときの差し替えは、描画したあとに付ける（wireImageFallbacks）。
    // onerror を属性に書くと CSP でインラインを許すことになり、CSP を入れる意味が薄れる。
    var images = p.imageUrls.length
      ? '<div class="detail__images">' + p.imageUrls.map(function (u) {
          return '<img src="' + escapeHtml(u) + '" alt="" loading="lazy">';
        }).join('') + '</div>'
      : '';

    var deposit = [];
    if (p.depositMonths !== null) deposit.push('敷金 ' + p.depositMonths + 'ヶ月');
    if (p.keyMoneyMonths !== null) deposit.push('礼金 ' + p.keyMoneyMonths + 'ヶ月');

    // 未確定のまま置いておけるが、直す入口は常に見えているようにする
    var approxBox = M.isLocationApprox(p)
      ? '<div class="approx-box">' +
          '<p class="approx-box__text">' + escapeHtml(M.approxNote(p)) + '。' +
            '地図の円のどこかにあります。</p>' +
          '<button class="btn btn--primary btn--sm" type="button" id="detail-fix-location">' +
            '地図で位置を確定する</button>' +
        '</div>'
      : '';

    els.detailView.innerHTML =
      '<div class="detail__head">' +
        '<h2 class="detail__title">' + escapeHtml(p.name) + '</h2>' +
      '</div>' +
      '<p class="detail__price">' + (total === null ? '—' : M.formatYen(total) + ' / 月') + '</p>' +
      '<div class="seg detail__status" id="detail-status" role="group" aria-label="検討ステータス">' +
        M.STATUSES.map(function (s) {
          return '<button type="button" data-value="' + s.key + '" aria-pressed="' + (s.key === p.status) +
            '"' + (s.key === p.status ? ' class="is-on"' : '') + '>' + escapeHtml(s.label) + '</button>';
        }).join('') +
      '</div>' +
      '<p class="detail__sub">' +
        (p.createdBy ? '追加：' + escapeHtml(nameOf(p.createdBy, ctx)) : '') +
        (p.updatedAt ? '　最終更新：' + escapeHtml(nameOf(p.updatedBy, ctx)) + ' ' + relTime(p.updatedAt) : '') +
      '</p>' +
      approxBox +
      images +
      '<div class="field"><span class="field__label">あなたの評価</span>' +
        '<div class="stars stars--input" id="detail-rating"></div></div>' +
      (Object.keys(p.ratings).filter(function (u) { return u !== ctx.uid && p.ratings[u] > 0; }).length
        ? '<p class="hint">' + ratingRowsHtml(p, ctx) + '</p>' : '') +
      '<table class="spec">' +
        specRow('家賃', M.formatYen(p.rent)) +
        specRow('管理費', M.formatYen(p.adminFee)) +
        specRow('敷金・礼金', deposit.length ? escapeHtml(deposit.join(' / ')) : '') +
        specRow('初期費用の目安', initial === null ? '' : M.formatYen(initial)) +
        specRow('間取り', escapeHtml(p.layout)) +
        specRow('面積', p.areaSqm === null ? '' : p.areaSqm + '㎡') +
        specRow('構造', escapeHtml(p.structure)) +
        specRow('築年数', age === null ? '' : age + '年（' + p.builtYear + '年築）') +
        specRow('階', p.floor === null ? '' : p.floor + '階') +
        specRow('最寄駅', escapeHtml([p.line, p.station].filter(Boolean).join(' ')) +
          (p.walkMin !== null ? ' 徒歩' + p.walkMin + '分' : '')) +
        specRow('通勤時間', p.commuteMin === null ? '' : p.commuteMin + '分' +
          (p.commuteNote ? '（' + escapeHtml(p.commuteNote) + '）' : '')) +
        specRow('住所', escapeHtml(p.address) +
          (M.isLocationApprox(p) && M.addressLevelLabel(p.addressLevel)
            ? '<br><span class="hint">位置は' +
              escapeHtml(M.addressLevelLabel(p.addressLevel)) + 'までの精度です</span>'
            : '') +
          // 位置が確かなときだけ。おおよその位置へ道案内すると、違う場所に着いてしまう。
          (!M.isLocationApprox(p) && p.lat !== null && p.lng !== null
            ? '<br><a href="https://www.google.com/maps/search/?api=1&amp;query=' + p.lat + '%2C' + p.lng +
              '" target="_blank" rel="noopener">地図アプリで開く</a>'
            : '')) +
        // http(s) 以外はリンクにしない。javascript: を href に入れさせないため。
        // 値は隠さず、そのままの文字として出す（消えたように見えるほうが困る）。
        specRow('物件ページ', p.url
          ? (M.isHttpUrl(p.url)
              ? '<a href="' + escapeHtml(p.url) + '" target="_blank" rel="noopener">開く</a>'
              : '<span class="hint">' + escapeHtml(p.url) + '</span>')
          : '') +
        specRow('メモ', p.memo ? escapeHtml(p.memo).replace(/\n/g, '<br>') : '') +
      '</table>' +
      '<div class="detail__actions">' +
        '<button class="btn btn--ghost" type="button" id="detail-back">一覧へ</button>' +
        '<button class="btn btn--primary" type="button" id="detail-edit">編集</button>' +
      '</div>' +
      '<div class="comments">' +
        '<p class="menu-block__title">コメント</p>' +
        '<div id="comment-list"></div>' +
        '<div class="comment-form">' +
          '<input id="comment-input" type="text" placeholder="一言メモを残す" maxlength="200">' +
          '<button class="btn btn--primary btn--sm" type="button" id="comment-send">送信</button>' +
        '</div>' +
      '</div>';

    wireImageFallbacks();

    renderRatingInput($('detail-rating'), M.ratingOf(p, ctx.uid), function (v) {
      handlers.onRate(p.id, v);
    });

    Array.prototype.forEach.call($('detail-status').children, function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.value !== p.status) handlers.onStatus(p.id, b.dataset.value);
      });
    });

    $('detail-back').addEventListener('click', showList);
    $('detail-edit').addEventListener('click', function () { handlers.onEdit(p.id); });
    if ($('detail-fix-location')) {
      $('detail-fix-location').addEventListener('click', function () {
        handlers.onFixLocation(p.id);
      });
    }
    $('comment-send').addEventListener('click', sendComment);
    $('comment-input').addEventListener('keydown', function (e) {
      // 日本語入力の確定の Enter では送らない
      if (e.key === 'Enter' && !e.isComposing) sendComment();
    });

    function sendComment() {
      var input = $('comment-input');
      var text = input.value.trim();
      if (!text) return;
      input.value = '';
      handlers.onAddComment(p.id, text);
    }

    els.listView.hidden = true;
    els.detailView.hidden = false;
    if (snap === 'peek') setSnap('half');

    els.scroll.scrollTop = scroll;
    if (kept) {
      $('comment-input').value = kept.text;
      if (kept.focused) {
        $('comment-input').focus({ preventScroll: true });
        $('comment-input').setSelectionRange(kept.start, kept.end);
      }
    }

    if (same) {
      renderComments();
    } else {
      stopComments();
      detailUnsub = handlers.onWatchComments(p.id, function (list) {
        comments = list;
        renderComments();
      });
    }
    Chintai.nav.sync();
  }

  function stopComments() {
    if (detailUnsub) detailUnsub();
    detailUnsub = null;
    comments = null;
  }

  // 物件サイトの画像は、直リンクを拒む設定になっていることがある。
  // 壊れた画像のまま置くと理由が分からないので、その場で文言に差し替える。
  function wireImageFallbacks() {
    var imgs = els.detailView.querySelectorAll('.detail__images img');
    Array.prototype.forEach.call(imgs, function (img) {
      img.addEventListener('error', function () {
        var box = document.createElement('div');
        box.className = 'img-fallback';
        box.textContent = '画像を表示できません';
        if (img.parentNode) img.parentNode.replaceChild(box, img);
      });
    });
  }

  function renderComments() {
    var box = $('comment-list');
    var ctx = detailCtx;
    if (!box || !comments) return;
    if (!comments.length) {
      box.innerHTML = '<p class="hint">まだコメントはありません。</p>';
      return;
    }
    box.innerHTML = comments.map(function (c) {
      return '<div class="comment">' +
        '<div class="comment__meta">' + escapeHtml(nameOf(c.uid, ctx)) + ' ' + relTime(c.createdAt) + '</div>' +
        escapeHtml(c.text) +
        '</div>';
    }).join('');
  }

  function renderRatingInput(container, value, onChange) {
    container.innerHTML = '';
    for (var i = 1; i <= 5; i++) {
      (function (n) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'star' + (n <= value ? ' is-on' : '');
        b.textContent = '★';
        b.setAttribute('aria-label', n + 'つ星');
        b.addEventListener('click', function () {
          // 同じ星をもう一度押したら評価を取り消す
          var next = (n === value) ? 0 : n;
          onChange(next);
        });
        container.appendChild(b);
      })(i);
    }
  }

  function showList() {
    if (!isDetailOpen()) return;
    stopComments();
    detailId = null;
    els.detailView.hidden = true;
    els.listView.hidden = false;
    els.scroll.scrollTop = listScroll;
    Chintai.nav.sync();
  }

  function isDetailOpen() {
    return !els.detailView.hidden;
  }

  /* ---------- 絞り込み ---------- */

  function initFilterPanel() {
    var layouts = $('f-layouts');
    M.LAYOUTS.forEach(function (l) {
      layouts.appendChild(makeChip(l, l, 'layouts'));
    });

    var structures = $('f-structures');
    M.STRUCTURES.forEach(function (s) {
      structures.appendChild(makeChip(s.short, s.key, 'structures'));
    });

    var statuses = $('f-statuses');
    M.STATUSES.forEach(function (s) {
      statuses.appendChild(makeChip(s.label, s.key, 'statuses'));
    });

    var rating = $('f-rating');
    [0, 1, 2, 3, 4, 5].forEach(function (n) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.dataset.value = String(n);
      chip.textContent = n === 0 ? '指定なし' : '★' + n + '以上';
      chip.addEventListener('click', function () {
        handlers.onFilterPatch({ minRating: n });
      });
      rating.appendChild(chip);
    });

    var who = $('f-rating-who');
    [['any', 'どちらかが'], ['mine', '自分が'], ['theirs', '相手が']].forEach(function (pair) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.dataset.value = pair[0];
      chip.textContent = pair[1];
      chip.addEventListener('click', function () {
        handlers.onFilterPatch({ ratingWho: pair[0] });
      });
      who.appendChild(chip);
    });

    $('f-max-rent').addEventListener('input', function () {
      // 「8.5万」と打っている途中の「8」や「8.5」で全件が消えないよう、
      // 家賃としてありえない小さな値はまだ条件にしない
      var max = M.parseNumber(this.value);
      handlers.onFilterPatch({ maxRent: max >= 1000 ? max : null });
    });
  }

  function makeChip(label, value, key) {
    var chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.value = value;
    chip.textContent = label;
    chip.addEventListener('click', function () {
      handlers.onFilterToggle(key, value);
    });
    return chip;
  }

  function syncFilterPanel(f) {
    // 入力している最中は書き換えない（打った文字が消えるため）
    if (document.activeElement !== $('f-max-rent')) {
      $('f-max-rent').value = f.maxRent === null ? '' : String(f.maxRent);
    }
    markChips($('f-layouts'), f.layouts);
    markChips($('f-structures'), f.structures);
    markChips($('f-statuses'), f.statuses);
    markChips($('f-rating'), [String(f.minRating)]);
    markChips($('f-rating-who'), [f.ratingWho]);

    // 既定と違う条件がいくつ効いているかをバッジで示す
    var d = M.DEFAULT_FILTER;
    var count = 0;
    if (f.maxRent !== null) count++;
    if (f.layouts.length) count++;
    if (f.structures.length) count++;
    if (f.minRating > 0) count++;
    if (f.statuses.join(',') !== d.statuses.join(',')) count++;
    els.filterBadge.hidden = count === 0;
    els.filterBadge.textContent = String(count);
  }

  function markChips(container, values) {
    Array.prototype.forEach.call(container.children, function (chip) {
      chip.classList.toggle('is-on', values.indexOf(chip.dataset.value) !== -1);
    });
  }

  /* ---------- その他 ---------- */

  var toastTimer = null;
  // action は { label, onClick }。付けると押せるボタンが出て、長めに表示される。
  function toast(message, action) {
    els.toast.textContent = message;
    if (action) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = action.label;
      b.addEventListener('click', function () { els.toast.hidden = true; action.onClick(); });
      els.toast.appendChild(b);
    }
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    // 長い文は読み終わるまで残す
    toastTimer = setTimeout(function () { els.toast.hidden = true; },
      action ? 10000 : Math.max(2600, message.length * 120));
  }

  // 圏外と送信待ちの表示。どちらも無ければ何も出さない。
  function renderSync(offline, pending) {
    var text = offline ? '圏外です。端末に残っている内容を表示しています' : '';
    if (pending) text = (offline ? '圏外です。' : '') + '未送信 ' + pending + '件（通信が戻ると自動で送ります）';
    var pill = $('sync-pill');
    pill.textContent = text;
    pill.hidden = !text;
  }

  function openPanel(id) { $(id).hidden = false; Chintai.nav.sync(); }
  function closePanel(id) { $(id).hidden = true; Chintai.nav.sync(); }
  function isPanelOpen(id) { return !$(id).hidden; }

  Chintai.ui = {
    init: init,
    setSnap: setSnap,
    currentSnap: currentSnap,
    renderList: renderList,
    startLocationPicker: startLocationPicker,
    showDetail: showDetail,
    showList: showList,
    isDetailOpen: isDetailOpen,
    renderRatingInput: renderRatingInput,
    syncFilterPanel: syncFilterPanel,
    toast: toast,
    renderSync: renderSync,
    isPanelOpen: isPanelOpen,
    isPicking: function () { return !$('picker-bar').hidden; },
    cancelPicker: function () { endPicker(null); },
    openPanel: openPanel,
    closePanel: closePanel,
    escapeHtml: escapeHtml,
    relTime: relTime
  };
})(window.Chintai = window.Chintai || {});
