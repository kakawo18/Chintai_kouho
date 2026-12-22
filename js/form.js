// 物件の登録・編集フォーム。住所検索と地図ピッカーの行き来もここで面倒を見る。
(function (Chintai) {
  'use strict';

  var M = Chintai.model;
  var handlers = {};
  var current = null;   // 編集中の物件（新規なら null）
  var position = { lat: null, lng: null };
  var addressLevel = '';      // 元のページに住所がどこまで書かれていたか
  var locationFixed = true;   // 位置を人が確かめたか
  var rating = 0;
  var status = 'interested';
  var searchTimer = null;
  var OTHER_LINE = '__other__';
  var OTHER_STRUCTURE = '__other__';

  // 開くたび・閉じるたびに変わる番号。時間のかかる処理（読み取り・住所検索）は
  // 始めたときの番号を覚えておき、返ってきたときに変わっていたら結果を捨てる。
  // これが無いと、閉じて別の物件を開いたところへ前の物件の内容が入ってしまう。
  var formSeq = 0;
  var searchSeq = 0;

  var opened = null;      // 開いた時点の画面の状態。書きかけかどうかの判定に使う
  var baseline = null;    // 開いた時点の保存内容。変えた項目だけを送るために使う
  var draftTimer = null;

  // 数字の欄。label は読めなかったときの案内に使う。
  var NUMBER_FIELDS = [
    { name: 'rent', label: '家賃', yen: true },
    { name: 'adminFee', label: '管理費' },
    { name: 'depositMonths', label: '敷金' },
    { name: 'keyMoneyMonths', label: '礼金' },
    { name: 'areaSqm', label: '面積' },
    { name: 'floor', label: '階', negative: true },
    { name: 'walkMin', label: '駅から徒歩' },
    { name: 'commuteMin', label: '通勤時間' }
  ];
  var TEXT_FIELDS = ['name', 'address', 'layout', 'station', 'commuteNote', 'url', 'memo', 'imageUrls'];

  function $(id) { return document.getElementById(id); }
  function form() { return $('form'); }

  function init(h) {
    handlers = h || {};

    M.LAYOUTS.forEach(function (l) {
      var opt = document.createElement('option');
      opt.value = l;
      $('layout-list').appendChild(opt);
    });

    buildLineSelect();
    // 自分で「その他」を選んだときだけ入力欄へ移動する（編集を開いた瞬間に飛ばさない）
    $('line-select').addEventListener('change', function () {
      syncLineOther();
      if (!$('line-other').hidden) $('line-other').focus();
    });

    buildStructureSelect();
    $('structure-select').addEventListener('change', function () {
      syncStructureOther();
      if (!$('structure-other').hidden) $('structure-other').focus();
    });

    form().buildingAge.addEventListener('input', syncBuiltYearHint);

    var seg = $('status-seg');
    M.STATUSES.forEach(function (s) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.value = s.key;
      b.textContent = s.label;
      b.addEventListener('click', function () {
        status = s.key;
        syncStatus();
      });
      seg.appendChild(b);
    });

    $('form-cancel').addEventListener('click', requestClose);
    $('draft-discard').addEventListener('click', discardDraft);
    $('form-save').addEventListener('click', save);
    $('form-delete').addEventListener('click', remove);
    $('btn-pick-on-map').addEventListener('click', startPicking);

    // 地図で置き直さずとも、出てきた位置でよければその場で確定できるようにする
    $('btn-confirm-location').addEventListener('click', function () {
      locationFixed = true;
      syncPosition();
      Chintai.ui.toast('位置を確定しました');
    });

    // 入力のたびに少し待って書きかけを残す。物件サイトを見に行っている間に
    // アプリが端末に閉じられても、続きから書けるようにするため。
    ['input', 'change', 'click'].forEach(function (type) {
      form().addEventListener(type, function () {
        clearTimeout(draftTimer);
        draftTimer = setTimeout(keepDraft, 400);
      });
    });
    window.addEventListener('pagehide', keepDraft);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') keepDraft();
    });

    $('address-input').addEventListener('input', onAddressInput);
    $('autofill-run').addEventListener('click', runAutofill);

    ['rent', 'adminFee', 'depositMonths', 'keyMoneyMonths'].forEach(function (name) {
      form()[name].addEventListener('input', updateCostPreview);
    });
  }

  // sharedText は他のアプリの「共有」から受け取った URL や文字
  function open(property, sharedText) {
    formSeq++;
    searchSeq++;
    current = property || null;
    var f = form();
    f.reset();
    $('address-results').hidden = true;
    $('geo-status').hidden = true;

    // 自動入力は中継サーバーを設定した人にだけ出す
    $('autofill').hidden = !Chintai.extract.isConfigured();
    $('autofill-input').value = sharedText || '';
    $('autofill-run').disabled = false;
    $('draft-note').hidden = true;
    setAutofillStatus('');

    if (current) {
      $('form-title').textContent = '物件を編集';
      $('form-delete').hidden = false;
      f.name.value = current.name;
      f.address.value = current.address;
      ['rent', 'adminFee', 'depositMonths', 'keyMoneyMonths', 'areaSqm',
       'floor', 'walkMin', 'commuteMin'].forEach(function (k) {
        f[k].value = current[k] === null ? '' : String(current[k]);
      });
      ['layout', 'station', 'commuteNote', 'url', 'memo'].forEach(function (k) {
        f[k].value = current[k];
      });
      var age = M.builtYearToAge(current.builtYear);
      f.buildingAge.value = age === null ? '' : String(age);
      setLine(current.line);
      setStructure(current.structure);
      f.imageUrls.value = current.imageUrls.join('\n');
      position = { lat: current.lat, lng: current.lng };
      addressLevel = current.addressLevel;
      locationFixed = !M.isLocationApprox(current);
      status = current.status;
      rating = M.ratingOf(current, handlers.getUid());
    } else {
      $('form-title').textContent = '物件を追加';
      $('form-delete').hidden = true;
      position = { lat: null, lng: null };
      addressLevel = '';
      locationFixed = true;
      status = 'interested';
      rating = 0;
      setLine('');
      setStructure('');
    }

    syncAll();
    opened = snapshot();
    baseline = current ? collect().data : null;

    var restored = !current && restoreDraft(sharedText);
    Chintai.ui.openPanel('form-panel');
    $('form').scrollTop = 0;

    // 中継サーバーを使わない人には読み取り欄が出ない。共有された URL は URL 欄へ入れる。
    if (sharedText && !restored && !Chintai.extract.isConfigured()) {
      form()[Chintai.extract.isUrl(sharedText) ? 'url' : 'memo'].value = sharedText;
    }
  }

  function syncAll() {
    syncBuiltYearHint();
    syncStatus();
    syncPosition();
    updateCostPreview();
    Chintai.ui.renderRatingInput($('form-rating'), rating, onRatingPick);
  }

  /* ---------- 書きかけ ---------- */

  // 画面に入っているものを、そのままの文字で写し取る
  function snapshot() {
    var f = form();
    var fields = { buildingAge: f.buildingAge.value };
    TEXT_FIELDS.concat(NUMBER_FIELDS.map(function (n) { return n.name; }))
      .forEach(function (k) { fields[k] = f[k].value; });
    return {
      fields: fields,
      line: currentLineValue(),
      structure: currentStructureValue(),
      position: position,
      addressLevel: addressLevel,
      locationFixed: locationFixed,
      status: status,
      rating: rating
    };
  }

  function restore(snap) {
    var f = form();
    Object.keys(snap.fields || {}).forEach(function (k) {
      if (f[k]) f[k].value = snap.fields[k];
    });
    setLine(snap.line || '');
    setStructure(snap.structure || '');
    position = snap.position || { lat: null, lng: null };
    addressLevel = snap.addressLevel || '';
    locationFixed = snap.locationFixed !== false;
    status = snap.status || 'interested';
    rating = snap.rating || 0;
    syncAll();
  }

  function isDirty() {
    return !!opened && JSON.stringify(snapshot()) !== JSON.stringify(opened);
  }

  function isOpen() { return opened !== null; }

  // 残すのは新規登録だけ。編集は元の内容がデータベースにあるため対象にしない。
  function keepDraft() {
    clearTimeout(draftTimer);
    if (!isOpen() || current) return;
    if (isDirty()) handlers.saveDraft(snapshot());
    else handlers.clearDraft();
  }

  function restoreDraft(sharedText) {
    var draft = handlers.loadDraft();
    if (!draft) return false;
    var name = (draft.fields && draft.fields.name) || '名前なし';
    if (sharedText && confirm('書きかけの物件「' + name + '」があります。\n' +
        '破棄して、共有された物件を新しく追加しますか？')) {
      handlers.clearDraft();
      return false;
    }
    restore(draft);
    $('draft-note').hidden = false;
    return true;
  }

  function discardDraft() {
    handlers.clearDraft();
    open(null);
  }

  // 押すたびに再描画して、選び直しと取り消しの両方を反映する
  function onRatingPick(value) {
    rating = value;
    Chintai.ui.renderRatingInput($('form-rating'), rating, onRatingPick);
  }

  function close() {
    clearTimeout(draftTimer);
    formSeq++;
    searchSeq++;
    opened = null;
    baseline = null;
    current = null;
    Chintai.ui.closePanel('form-panel');
  }

  // 「閉じる」や戻る操作で閉じるとき。書いたものを黙って捨てない。
  function requestClose() {
    if (isDirty()) {
      if (current) {
        if (!confirm('変更を保存せずに閉じますか？')) return;
      } else {
        keepDraft();
        Chintai.ui.toast('書きかけを残しました。＋から続きを書けます');
      }
    }
    close();
  }

  // 路線は事業者ごとにまとめた選択式。載っていない路線のために「その他」で自由入力へ逃がす。
  function buildLineSelect() {
    var sel = $('line-select');
    sel.innerHTML = '';

    var blank = document.createElement('option');
    blank.value = '';
    blank.textContent = '（未選択）';
    sel.appendChild(blank);

    M.LINE_GROUPS.forEach(function (group) {
      var og = document.createElement('optgroup');
      og.label = group.company;
      group.lines.forEach(function (line) {
        var opt = document.createElement('option');
        opt.value = line;
        opt.textContent = line;
        og.appendChild(opt);
      });
      sel.appendChild(og);
    });

    var other = document.createElement('option');
    other.value = OTHER_LINE;
    other.textContent = 'その他（自由入力）';
    sel.appendChild(other);
  }

  // 保存済みの路線が一覧にあれば選択、なければ「その他」に入れて元の文字列を残す
  function setLine(value) {
    var sel = $('line-select');
    if (value && M.ALL_LINES.indexOf(value) === -1) {
      sel.value = OTHER_LINE;
      $('line-other').value = value;
    } else {
      sel.value = value || '';
      $('line-other').value = '';
    }
    syncLineOther();
  }

  function syncLineOther() {
    $('line-other').hidden = $('line-select').value !== OTHER_LINE;
  }

  // 構造も路線と同じつくり。よくある5つを選択式にして、
  // ALC造のような珍しいものは「その他」で書けるようにしておく。
  function buildStructureSelect() {
    var sel = $('structure-select');
    sel.innerHTML = '';

    var blank = document.createElement('option');
    blank.value = '';
    blank.textContent = '（未選択）';
    sel.appendChild(blank);

    M.STRUCTURES.forEach(function (s) {
      var opt = document.createElement('option');
      opt.value = s.key;
      opt.textContent = s.key;
      sel.appendChild(opt);
    });

    var other = document.createElement('option');
    other.value = OTHER_STRUCTURE;
    other.textContent = 'その他（自由入力）';
    sel.appendChild(other);
  }

  // 「RC造」のような表記で保存されていても選択肢に合わせて表示する。
  // それでも当てはまらないものは「その他」に入れて元の文字列を残す。
  function setStructure(value) {
    var sel = $('structure-select');
    var known = M.normalizeStructure(value);
    var listed = M.STRUCTURES.some(function (s) { return s.key === known; });
    if (known && !listed) {
      sel.value = OTHER_STRUCTURE;
      $('structure-other').value = known;
    } else {
      sel.value = known;
      $('structure-other').value = '';
    }
    syncStructureOther();
  }

  function syncStructureOther() {
    $('structure-other').hidden = $('structure-select').value !== OTHER_STRUCTURE;
  }

  function currentStructureValue() {
    var sel = $('structure-select');
    return sel.value === OTHER_STRUCTURE ? $('structure-other').value.trim() : sel.value;
  }

  // 入力された築年数が西暦の何年にあたるかをその場に出し、取り違えに気づけるようにする
  function syncBuiltYearHint() {
    var year = M.parseBuiltYear(form().buildingAge.value);
    var hint = $('built-year-hint');
    var known = year !== null && !isNaN(year);
    hint.textContent = known ? year + '年築' : '';
    hint.hidden = !known;
  }

  function syncStatus() {
    Array.prototype.forEach.call($('status-seg').children, function (b) {
      b.classList.toggle('is-on', b.dataset.value === status);
    });
  }

  function syncPosition() {
    var view = $('latlng-view');
    var box = $('location-approx');

    if (position.lat === null || position.lng === null) {
      view.textContent = '未設定';
      box.hidden = true;
      return;
    }

    view.textContent = position.lat.toFixed(5) + ', ' + position.lng.toFixed(5);

    if (locationFixed) {
      box.hidden = true;
      return;
    }

    // 何が足りなくてこの位置なのかを書く。理由が分かれば直しようがある。
    $('location-approx-text').textContent =
      M.approxNote({ addressLevel: addressLevel }) +
      '。このまま保存でき、あとから直せます。';
    box.hidden = false;
  }

  // 敷金・礼金はヶ月で入力してもらい、家賃から円に換算してその場に出す
  function updateCostPreview() {
    var f = form();
    var draft = {};
    ['rent', 'adminFee', 'depositMonths', 'keyMoneyMonths'].forEach(function (k) {
      draft[k] = M.num(M.parseNumber(f[k].value));   // 読めない入力は「—」にしておく
    });
    var total = M.monthlyTotal(draft);
    var initial = M.initialCost(draft);
    $('cost-preview').textContent =
      '実質月額 ' + (total === null ? '—' : M.formatYen(total)) +
      ' ／ 初期費用の目安 ' + (initial === null ? '—' : M.formatYen(initial));
  }

  /* ---------- 自動入力 ---------- */

  // 読み取った値はフォームに入れるだけで保存はしない。必ず目で見て直せるようにする。
  function runAutofill() {
    var input = $('autofill-input').value;
    if (!input.trim()) {
      setAutofillStatus('URL か物件情報を貼ってください');
      return;
    }

    // 同じ物件を二度読み取らない。料金もかかり、登録も重複する。
    var dup = !current && Chintai.extract.isUrl(input) && handlers.findByUrl(input, null);
    if (dup && !confirm('このURLは「' + dup.name + '」として登録済みです。それでも読み取りますか？')) return;

    var button = $('autofill-run');
    var seq = formSeq;
    button.disabled = true;
    setAutofillStatus('読み取っています…');

    Chintai.extract.run(input).then(function (data) {
      if (seq !== formSeq) return;   // 待っている間に閉じたか、別の物件を開いた
      var filled = applyExtracted(data);
      setAutofillStatus(filled.length
        ? filled.length + '項目を入れました（' + filled.join('、') + '）。内容を確認してください'
        : '読み取れる項目がありませんでした');
      keepDraft();
    }).catch(function (err) {
      if (seq === formSeq) setAutofillStatus(err.message);
    }).then(function () {
      if (seq === formSeq) button.disabled = false;
    });
  }

  function setAutofillStatus(text) {
    $('autofill-status').textContent = text;
  }

  var AUTOFILL_LABELS = {
    name: '物件名', address: '住所', rent: '家賃', adminFee: '管理費',
    depositMonths: '敷金', keyMoneyMonths: '礼金', layout: '間取り',
    areaSqm: '面積', structure: '構造', builtYear: '築年数', floor: '階', line: '路線',
    station: '最寄駅', walkMin: '徒歩分', imageUrls: '画像', memo: 'メモ', url: '物件URL'
  };

  // 空欄だけを埋める。手で書いた内容を上書きしない。
  function applyExtracted(data) {
    var f = form();
    var filled = [];

    ['name', 'address', 'layout', 'station', 'url', 'memo'].forEach(function (k) {
      if (data[k] && !f[k].value.trim()) {
        f[k].value = data[k];
        filled.push(AUTOFILL_LABELS[k]);
      }
    });

    ['rent', 'adminFee', 'depositMonths', 'keyMoneyMonths', 'areaSqm', 'floor', 'walkMin']
      .forEach(function (k) {
        if (data[k] !== null && !f[k].value.trim()) {
          f[k].value = String(data[k]);
          filled.push(AUTOFILL_LABELS[k]);
        }
      });

    if (data.builtYear !== null && !f.buildingAge.value.trim()) {
      f.buildingAge.value = String(M.builtYearToAge(data.builtYear));
      filled.push(AUTOFILL_LABELS.builtYear);
    }

    if (data.line && !currentLineValue()) {
      setLine(data.line);
      filled.push(AUTOFILL_LABELS.line);
    }

    if (data.structure && !currentStructureValue()) {
      setStructure(data.structure);
      filled.push(AUTOFILL_LABELS.structure);
    }

    if (data.imageUrls.length && !f.imageUrls.value.trim()) {
      f.imageUrls.value = data.imageUrls.join('\n');
      filled.push(AUTOFILL_LABELS.imageUrls);
    }

    updateCostPreview();
    syncBuiltYearHint();

    // 住所が入ったら地図の位置も自動で取りにいく（失敗しても入力は残る）。
    // 番地まで書かれていなかった場合は、出てきた位置を「おおよそ」として持つ。
    // 検索するのは欄に実際に入っている住所。読み取った住所と違うなら
    // （＝先に自分で書いていたなら）粒度は当てにならないので持たない。
    var addressForSearch = f.address.value.trim();
    if (addressForSearch && position.lat === null) {
      addressLevel = (addressForSearch === data.address) ? data.addressLevel : '';
      runSearch(addressForSearch, { adoptFirst: true });
    }

    return filled;
  }

  function currentLineValue() {
    var sel = $('line-select');
    return sel.value === OTHER_LINE ? $('line-other').value.trim() : sel.value;
  }

  /* ---------- 住所検索 ---------- */

  function onAddressInput() {
    var q = this.value;
    clearTimeout(searchTimer);
    if (q.trim().length < 3) {
      $('address-results').hidden = true;
      return;
    }
    // 入力のたびに投げず、手が止まってから検索する
    searchTimer = setTimeout(function () { runSearch(q); }, 800);
  }

  function setGeoStatus(text) {
    var el = $('geo-status');
    el.textContent = text;
    el.hidden = !text;
  }

  function runSearch(q, options) {
    var opts = options || {};
    var seq = ++searchSeq;
    setGeoStatus('住所を検索しています…');
    Chintai.geo.search(q).then(function (items) {
      if (seq !== searchSeq) return;   // 後から始めた検索や、手で置いた位置を優先する
      var box = $('address-results');
      box.innerHTML = '';
      if (!items.length) {
        box.hidden = true;
        setGeoStatus('候補が見つかりませんでした。「地図で位置を指定」から置いてください。');
        return;
      }

      // 自動入力から来た場合は、候補を選ばせずに採用する。
      // ただし先頭をそのまま採るのは危険。「宮前町」のような町名は全国にあり、
      // 検索結果の1位が目的の市区町村とは限らない。
      // 都道府県と市区町村が一致した候補だけを採り、無ければ採用しない。
      // 読み取った住所の文字は、ページに書かれていたままを残す（検索結果で上書きしない）。
      if (opts.adoptFirst) {
        var hit = Chintai.geo.pickBest(items, q);
        if (hit) {
          box.hidden = true;
          position = { lat: hit.lat, lng: hit.lng };
          locationFixed = (addressLevel === 'banchi' && opts.exact !== false);
          setGeoStatus('');
          syncPosition();
          keepDraft();
          return;
        }

        // 町名まで一致しないときは、市区町村まで戻して探し直す。
        // 違う土地に置くくらいなら、範囲を広げて正しい市区町村に置くほうがよい。
        var coarse = opts.allowCoarse === false ? '' : Chintai.geo.coarser(q);
        if (coarse) {
          setGeoStatus('町名では見つからないため、市区町村までで探しています…');
          addressLevel = 'city';
          runSearch(coarse, { adoptFirst: true, allowCoarse: false, exact: false });
          return;
        }

        // どこにも当てられなかった。勝手に決めず、候補を出して選んでもらう。
        setGeoStatus('住所に合う場所が見つかりませんでした。' +
          '下の候補から選ぶか、「地図で位置を指定」から置いてください。');
        showCandidates(box, items);
        return;
      }

      setGeoStatus('');
      showCandidates(box, items);
    }).catch(function () {
      if (seq !== searchSeq) return;
      $('address-results').hidden = true;
      setGeoStatus('住所検索に接続できませんでした。「地図で位置を指定」から置いてください。');
    });
  }

  // 候補の一覧。押した時点で本人が確かめたことになるので、位置は確定として扱う。
  function showCandidates(box, items) {
    box.innerHTML = '';
    items.forEach(function (it) {
      var li = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = Chintai.geo.toJapanese(it.label);
      button.addEventListener('click', function () {
        searchSeq++;
        position = { lat: it.lat, lng: it.lng };
        locationFixed = true;
        // 市区町村から書いてあれば、書いた住所を残す。候補の表記には番地が無いことが多く、
        // 上書きすると入力した番地が消えてしまう。
        var address = form().address;
        if (!Chintai.geo.addressParts(address.value).city) {
          address.value = Chintai.geo.toJapanese(it.label);
        }
        box.hidden = true;
        setGeoStatus('');
        syncPosition();
      });
      li.appendChild(button);
      box.appendChild(li);
    });
    box.hidden = false;
  }

  /* ---------- 地図ピッカー ---------- */

  function startPicking() {
    Chintai.ui.closePanel('form-panel');
    Chintai.ui.startLocationPicker(position).then(function (picked) {
      Chintai.ui.openPanel('form-panel');
      if (!picked) return;

      var seq = ++searchSeq;
      position = picked;
      // 自分で置いた位置なので確定として扱う
      locationFixed = true;
      syncPosition();
      setGeoStatus('');
      keepDraft();

      // 住所が空のときだけ逆引きで埋める（入力済みの住所を勝手に上書きしない）
      if (!form().address.value.trim()) {
        setGeoStatus('住所を取得しています…');
        Chintai.geo.reverse(position.lat, position.lng).then(function (address) {
          if (seq !== searchSeq) return;
          if (address && !form().address.value.trim()) {
            form().address.value = Chintai.geo.toJapanese(address);
          }
          setGeoStatus('');
          keepDraft();
        }).catch(function () {
          if (seq !== searchSeq) return;
          setGeoStatus('住所は取得できませんでしたが、位置は設定されています。');
        });
      }
    });
  }

  /* ---------- 保存・削除 ---------- */

  // 画面の内容を保存する形にする。数として読めない欄があれば problem に入れて返す。
  function collect() {
    var f = form();
    var problem = null;

    var data = {
      name: f.name.value.trim(),
      address: f.address.value.trim(),
      addressLevel: addressLevel,
      locationFixed: locationFixed,
      lat: position.lat,
      lng: position.lng,
      layout: f.layout.value.trim(),
      structure: M.normalizeStructure(currentStructureValue()),
      line: currentLineValue(),
      station: f.station.value.trim(),
      commuteNote: f.commuteNote.value.trim(),
      imageUrls: f.imageUrls.value.split('\n').map(function (s) { return s.trim(); })
        .filter(function (s) { return !!s; }),
      url: f.url.value.trim(),
      memo: f.memo.value.trim(),
      status: status
    };

    NUMBER_FIELDS.forEach(function (n) {
      var value = M.parseNumber(f[n.name].value);
      var bad = value !== null && (isNaN(value) || (value < 0 && !n.negative));
      if (bad && !problem) {
        problem = { field: n.name, text: n.label + 'を数字として読めませんでした。書き方を確認してください' };
      }
      // 「8.5」は 8.5万円のつもりで書かれている。8円の物件として保存しない。
      if (n.yen && value > 0 && value < 1000 && !problem) {
        problem = { field: n.name, text: n.label + 'は円で入れてください（例：85000 または 8.5万）' };
      }
      data[n.name] = bad ? null : value;
    });

    var year = M.parseBuiltYear(f.buildingAge.value);
    if (year !== null && isNaN(year)) {
      problem = problem || { field: 'buildingAge', text: '築年数は「12」か、西暦で「2008」のように入れてください' };
      year = null;
    }
    data.builtYear = year;

    // 保存ボタンは type="button" なので <input type="url"> の検証は走らない。ここで見る。
    if (data.url && !M.isHttpUrl(data.url)) {
      problem = problem || { field: 'url', text: '物件ページのURLは http:// か https:// で始めてください' };
    }
    if (!data.imageUrls.every(M.isHttpUrl)) {
      problem = problem || { field: 'imageUrls', text: '画像のURLは http:// か https:// で始めてください' };
    }

    return { data: data, problem: problem };
  }

  // 開いたときから変わった項目だけを取り出す。
  // 全部を送ると、編集している間に相手が変えた別の項目まで元に戻してしまう。
  function changedOnly(data) {
    var patch = {};
    Object.keys(data).forEach(function (k) {
      if (JSON.stringify(data[k]) !== JSON.stringify(baseline[k])) patch[k] = data[k];
    });
    // 位置に関わる4つは組で意味を持つので、ひとつでも変わればまとめて送る
    var place = ['lat', 'lng', 'locationFixed', 'addressLevel'];
    if (place.some(function (k) { return k in patch; })) {
      place.forEach(function (k) { patch[k] = data[k]; });
    }
    return patch;
  }

  function save() {
    var result = collect();
    var data = result.data;
    if (!data.name) {
      Chintai.ui.toast('物件名を入力してください');
      form().name.focus();
      return;
    }
    // 長さは変えた項目だけを見る。上限を決める前からある長いメモのせいで、
    // 家賃を直すこともできなくなるのを避ける。
    var patch = current ? changedOnly(data) : data;
    var problem = result.problem || M.findTooLong(patch);
    if (problem) {
      Chintai.ui.toast(problem.text);
      form()[problem.field].focus();
      return;
    }
    if (data.lat === null || data.lng === null) {
      Chintai.ui.toast('住所を選ぶか、地図で位置を指定してください');
      return;
    }

    if (!current) {
      var dup = handlers.findByUrl(data.url, null);
      if (dup && !confirm('同じURLの物件「' + dup.name + '」が登録済みです。それでも追加しますか？')) return;
      handlers.onSave(null, data, rating, snapshot());
    } else {
      var newRating = rating === opened.rating ? undefined : rating;
      if (Object.keys(patch).length || newRating !== undefined) {
        handlers.onSave(current.id, patch, newRating, snapshot());
      }
    }
    close();
  }

  function remove() {
    if (!current) return;
    if (!confirm('「' + current.name + '」を削除します。' +
                 '共有している場合は相手のリストからも消えます。よろしいですか？')) return;
    handlers.onDelete(current.id);
    close();
  }

  Chintai.form = { init: init, open: open, close: close, requestClose: requestClose };
})(window.Chintai = window.Chintai || {});
