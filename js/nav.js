// 端末の「戻る」操作（Android の戻るボタン、iPhone の端からのスワイプ）と Esc キーで、
// アプリを終わらせずに、いちばん手前に開いているものを閉じる。
//
// 何か開いている間だけ、履歴に目印をひとつ積んでおく。戻る操作はその目印を消費する。
(function (Chintai) {
  'use strict';

  var layers = [];        // 手前にあるものから順に { isOpen, close }
  var marked = false;     // 目印を積んでいるか
  var unmarking = false;  // 自分で目印を外している最中か
  var scheduled = false;

  function topLayer() {
    return layers.filter(function (l) { return l.isOpen(); })[0] || null;
  }

  // 開閉のたびに呼ぶ。画面を切り替える途中（閉じてすぐ別のものを開く）で
  // 積み降ろしを繰り返さないよう、落ち着いてから一度だけ合わせる。
  function sync() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(function () {
      scheduled = false;
      if (unmarking) return;
      if (topLayer() && !marked) {
        history.pushState({ layer: true }, '');
        marked = true;
      } else if (!topLayer() && marked) {
        unmarking = true;
        history.back();
      }
    }, 0);
  }

  function closeTop() {
    var layer = topLayer();
    if (layer) layer.close();
    return !!layer;
  }

  function init(list) {
    layers = list;
    window.addEventListener('popstate', function () {
      marked = false;
      if (unmarking) unmarking = false;
      else closeTop();
      sync();
    });
    document.addEventListener('keydown', function (e) {
      // 日本語入力の変換を取り消す Esc では閉じない
      if (e.key === 'Escape' && !e.isComposing) closeTop();
    });
  }

  Chintai.nav = { init: init, sync: sync };
})(window.Chintai = window.Chintai || {});
