// Leaflet の地図、物件ピン、位置ピッカー。
(function (Chintai) {
  'use strict';

  var TOKYO = [35.681236, 139.767125];
  var UNSURE_COLOR = '#b56a12';   // style.css の --unsure と揃える
  var map = null;
  var shown = {};         // id -> { signature, group }
  var selectedId = null;
  var onSelect = function () {};
  var picking = false;

  function init(elementId, options) {
    onSelect = (options && options.onSelect) || onSelect;

    var saved = Chintai.session.loadViewState().map;
    map = L.map(elementId, { zoomControl: false, attributionControl: true })
      .setView(saved ? [saved.lat, saved.lng] : TOKYO, saved ? saved.zoom : 12);

    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    map.on('moveend', function () {
      var c = map.getCenter();
      var state = Chintai.session.loadViewState();
      state.map = { lat: c.lat, lng: c.lng, zoom: map.getZoom() };
      Chintai.session.saveViewState(state);
    });

    return map;
  }

  // ピンは divIcon で自作する。ステータスで色を変え、中に実質月額を出すことで、
  // 地図を眺めるだけでエリアごとの相場が掴めるようにしている。
  function buildIcon(p, isSelected) {
    var total = Chintai.model.monthlyTotal(p);
    var label = total === null ? '—' : Chintai.model.formatMan(total);
    var color = Chintai.model.statusColor(p.status);
    var approx = Chintai.model.isLocationApprox(p);
    var cls = 'pin' + (isSelected ? ' pin--selected' : '');
    var html = '<div class="' + cls + '" style="--pin-color:' + color + '">' +
      '<span class="pin__label">' + escapeHtml(label) + '</span>' +
      (approx ? '<span class="pin__flag" title="位置が未確定です">?</span>' : '') +
      '<span class="pin__tail"></span>' +
      '</div>';
    return L.divIcon({
      className: 'pin-wrap',
      html: html,
      iconSize: [56, 34],
      iconAnchor: [28, 34]
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 表示対象は絞り込み後の配列がそのまま渡ってくるので、一覧と地図が食い違うことはない。
  // 見た目が変わったピンだけを作り直す。毎回すべて作り直すと、件数が増えたときに
  // 検索の一文字ごと、相手の編集のたびに地図全体がちらつく。
  function render(properties, currentSelectedId) {
    selectedId = currentSelectedId || null;
    var seen = {};

    properties.forEach(function (p) {
      if (p.lat === null || p.lng === null) return;
      seen[p.id] = true;

      var M = Chintai.model;
      var isSelected = p.id === selectedId;
      var approx = M.isLocationApprox(p);
      var signature = [p.lat, p.lng, M.monthlyTotal(p), p.status, isSelected,
                       approx && M.approxRadius(p)].join('|');
      var now = shown[p.id];
      if (now && now.signature === signature) return;
      if (now) now.group.remove();

      shown[p.id] = { signature: signature, group: buildPin(p, isSelected, approx).addTo(map) };
    });

    Object.keys(shown).forEach(function (id) {
      if (seen[id]) return;
      shown[id].group.remove();
      delete shown[id];
    });
  }

  function buildPin(p, isSelected, approx) {
    var select = function () { onSelect(p.id); };
    var group = L.layerGroup();

    // 位置が未確定なら、点ではなく範囲で描く。
    // 番地の分からない住所を1点で示すと、確かめた位置と見分けがつかなくなる。
    // 「このあたり」と正直に出しておけば、直すべきものが一目で分かる。
    if (approx) {
      L.circle([p.lat, p.lng], {
        radius: Chintai.model.approxRadius(p),
        color: UNSURE_COLOR,
        weight: 2,
        dashArray: '6 5',
        fillColor: UNSURE_COLOR,
        fillOpacity: isSelected ? 0.20 : 0.10
      }).on('click', select).addTo(group);
    }

    L.marker([p.lat, p.lng], {
      icon: buildIcon(p, isSelected),
      zIndexOffset: isSelected ? 1000 : 0,
      alt: p.name
    }).on('click', select).addTo(group);
    return group;
  }

  // 上の検索欄と、下から出る一覧（広い画面では左の一覧）に隠れていない範囲。
  // 地図の中央に合わせるだけだと、選んだ物件が一覧の縁に隠れてしまう。
  function insets() {
    if (window.matchMedia('(min-width: 860px)').matches) return { top: 56, left: 400, bottom: 0 };
    var sheet = parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue('--sheet-visible')) || 92;
    return { top: 56, left: 0, bottom: Math.min(sheet, window.innerHeight * 0.5) };
  }

  function focus(p) {
    if (!p || p.lat === null || p.lng === null) return;
    // 市区町村までしか分からない物件は、範囲の円が入りきる縮尺で見せる
    var wide = Chintai.model.isLocationApprox(p) && Chintai.model.approxRadius(p) >= 2000;
    var zoom = wide ? 12 : Math.max(map.getZoom(), 15);
    var gap = insets();
    var center = map.project([p.lat, p.lng], zoom)
      .subtract([gap.left / 2, (gap.top - gap.bottom) / 2]);
    map.setView(map.unproject(center, zoom), zoom, { animate: true });
  }

  // 一覧が空でないときだけ全体表示にする（0件で世界地図まで引くのを防ぐ）
  function fitAll(properties) {
    var placed = properties.filter(function (p) { return p.lat !== null && p.lng !== null; });
    if (!placed.length) return false;
    if (placed.length === 1) {
      focus(placed[0]);
    } else {
      var gap = insets();
      map.fitBounds(L.latLngBounds(placed.map(function (p) { return [p.lat, p.lng]; })), {
        paddingTopLeft: [gap.left + 48, gap.top + 48],
        paddingBottomRight: [48, gap.bottom + 24],
        maxZoom: 16
      });
    }
    return true;
  }

  // 位置ピッカー。スマホでは一点タップより地図を動かすほうが確実なので、
  // 画面中央の十字に合わせてもらう方式にしている。
  function startPicker(initial) {
    picking = true;
    document.body.classList.add('is-picking');
    if (initial && initial.lat !== null && initial.lng !== null) {
      map.setView([initial.lat, initial.lng], Math.max(map.getZoom(), 16));
    }
    map.invalidateSize();
  }

  function stopPicker() {
    picking = false;
    document.body.classList.remove('is-picking');
  }

  function pickedPosition() {
    var c = map.getCenter();
    return { lat: c.lat, lng: c.lng };
  }

  function isPicking() {
    return picking;
  }

  function invalidate() {
    if (map) map.invalidateSize();
  }

  Chintai.map = {
    init: init,
    render: render,
    focus: focus,
    fitAll: fitAll,
    startPicker: startPicker,
    stopPicker: stopPicker,
    pickedPosition: pickedPosition,
    isPicking: isPicking,
    invalidate: invalidate
  };
})(window.Chintai = window.Chintai || {});
