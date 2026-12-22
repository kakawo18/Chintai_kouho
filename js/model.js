// 物件データのスキーマ、派生値の計算、絞り込み・並べ替え、JSON 入出力。
// 保存する値と表示する値を分け、家賃の合計などは常にここで計算する。
(function (Chintai) {
  'use strict';

  // 検討ステータスの色。色の意味は、アプリ全体で次のように分けている。
  //
  //   青  (--accent)  操作できるもの。ボタン、リンク、選択中であること
  //   赤  (--danger)  取り消せない操作。削除
  //   琥珀(--unsure)  データが足りないこと。位置が未確定
  //   下の4色          検討がどこまで進んだか
  //
  // 以前は「気になる」が青（--accent と同じ値）で、ボタンの青と状態の青が
  // 同じ意味に見えていた。また「内見予定」の橙は「要確認」の琥珀と色相が
  // ほぼ同じで、橙のピンに琥珀の印が乗ると印が沈んでいた。
  // どちらも重なりを解いてある。あわせて、白抜き文字が読める濃さに揃えた。
  //
  // 紫と赤紫が隣り合っているのは、「気になる」と「内見予定」がどちらも
  // 検討中の段階だから。緑は終わり、灰は候補から外れたことを表す。
  var STATUSES = [
    { key: 'interested', label: '気になる', color: '#6d4aa8' },
    { key: 'scheduled', label: '内見予定', color: '#b23a7d' },
    { key: 'visited', label: '内見済', color: '#1f7a4d' },
    { key: 'rejected', label: '候補外', color: '#6b717a' }
  ];

  var STATUS_BY_KEY = {};
  STATUSES.forEach(function (s) { STATUS_BY_KEY[s.key] = s; });

  var LAYOUTS = ['1R', '1K', '1DK', '1LDK', '2K', '2DK', '2LDK', '3DK', '3LDK', '4LDK以上'];

  // 建物の構造。隣の音の伝わりやすさ・冬の寒さ・地震のときの揺れが変わるので、
  // 家賃と同じくらい後悔に効く項目。並べて比べられるように選択式で持つ。
  // 一覧の1行に収まらないため、短い言い方も一緒に持っておく。
  var STRUCTURES = [
    { key: '木造', short: '木造' },
    { key: '軽量鉄骨造', short: '軽量鉄骨' },
    { key: '鉄骨造', short: '鉄骨' },
    { key: '鉄筋コンクリート造', short: 'RC' },
    { key: '鉄骨鉄筋コンクリート造', short: 'SRC' }
  ];

  var STRUCTURE_BY_KEY = {};
  STRUCTURES.forEach(function (s) { STRUCTURE_BY_KEY[s.key] = s; });

  // 元のページに住所がどこまで書かれていたか。
  // 物件サイトは番地を伏せていることが多く、そのまま地図に点で置くと
  // 「確かめた位置」と見分けがつかなくなる。どこまで書かれていたかを持っておき、
  // 足りないものは点ではなく範囲（半径メートル）として描くために使う。
  var ADDRESS_LEVELS = [
    { key: 'banchi', label: '番地まで', radius: 0 },
    { key: 'chome', label: '丁目まで', radius: 300 },
    { key: 'town', label: '町名まで', radius: 800 },
    { key: 'city', label: '市区町村まで', radius: 3000 }
  ];

  var ADDRESS_LEVEL_BY_KEY = {};
  ADDRESS_LEVELS.forEach(function (l) { ADDRESS_LEVEL_BY_KEY[l.key] = l; });

  // 粒度が分からないまま未確定になった場合の半径
  var DEFAULT_APPROX_RADIUS = 500;

  // 横浜〜東京のあいだを走る路線（一本で行けるかどうかは問わない）。
  // 探すエリアが変わったらこの配列を書き換えるだけで選択肢が入れ替わる。
  var LINE_GROUPS = [
    { company: 'JR', lines: [
      'JR東海道線', 'JR横須賀線', 'JR京浜東北・根岸線', 'JR湘南新宿ライン',
      'JR上野東京ライン', 'JR山手線', 'JR横浜線', 'JR南武線', 'JR鶴見線'
    ] },
    { company: '東急', lines: [
      '東急東横線', '東急目黒線', '東急田園都市線', '東急大井町線',
      '東急池上線', '東急多摩川線', '東急新横浜線'
    ] },
    { company: '京急', lines: ['京急本線', '京急大師線', '京急逗子線'] },
    { company: '相鉄', lines: ['相鉄本線', '相鉄いずみ野線', '相鉄新横浜線'] },
    { company: '横浜市営地下鉄', lines: ['ブルーライン', 'グリーンライン'] },
    { company: 'その他', lines: [
      'みなとみらい線', '東京メトロ日比谷線', '東京メトロ南北線', '都営三田線',
      '東京モノレール', 'りんかい線', '小田急線', '東海道新幹線'
    ] }
  ];

  var ALL_LINES = LINE_GROUPS.reduce(function (acc, g) {
    return acc.concat(g.lines);
  }, []);

  function statusLabel(key) {
    return (STATUS_BY_KEY[key] || STATUS_BY_KEY.interested).label;
  }

  function statusColor(key) {
    return (STATUS_BY_KEY[key] || STATUS_BY_KEY.interested).color;
  }

  // 構造の書き方はページごとに違う（RC造／鉄筋コン／木造アパート…）。
  // 選択肢に載っている言い方へ寄せ、当てはまらないものは書かれたまま残す。
  // 「捨てずに残す」のは、ALC造や壁式PC造のような珍しい構造を失わないため。
  function normalizeStructure(value) {
    var s = String(value || '').replace(/\s+/g, '');
    if (!s) return '';
    // 全角の英字も同じに扱う（ＲＣ造 と RC造 を分けない）
    var upper = s.toUpperCase().replace(/[Ａ-Ｚ]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    });

    // 長い言い方から先に見る。「鉄骨鉄筋」を「鉄骨」と取り違えないため。
    if (upper.indexOf('SRC') !== -1 || s.indexOf('鉄骨鉄筋') !== -1) return '鉄骨鉄筋コンクリート造';
    if (upper.indexOf('RC') !== -1 || s.indexOf('鉄筋コン') !== -1) return '鉄筋コンクリート造';
    if (s.indexOf('軽量鉄骨') !== -1 || /軽量S/.test(upper)) return '軽量鉄骨造';
    // 「S造」も鉄骨造の略。ただし S の一文字だけを見ると別の構造まで巻き込むので、
    // 丸ごと S造 と書かれている場合に限る。
    if (s.indexOf('鉄骨') !== -1 || /^S造?$/.test(upper)) return '鉄骨造';
    if (s.indexOf('木') !== -1) return '木造';
    return s;
  }

  // 一覧のように横幅が限られる場所で使う短い言い方。
  // 選択肢に無い構造は縮めようがないので、書かれたまま出す。
  function structureShort(value) {
    var hit = STRUCTURE_BY_KEY[value];
    return hit ? hit.short : (value || '');
  }

  // 数値欄は空文字を null として保持する（0 と「未入力」を区別するため）
  function num(value) {
    if (value === null || value === undefined || value === '') return null;
    var n = Number(value);
    return isFinite(n) ? n : null;
  }

  function str(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  // 入力欄の文字を数にする。空なら null、数として読めなければ NaN を返す。
  // 「85,000」「８５０００」「8.5万」「12年」のような書き方をそのまま受け取る。
  // NaN と null を分けるのは、読めなかった入力を「未入力」として黙って消さないため。
  function parseNumber(text) {
    var s = String(text === null || text === undefined ? '' : text)
      .normalize('NFKC').replace(/[\s,]/g, '');
    if (!s) return null;
    if (/^(なし|無し|無)$/.test(s)) return 0;

    var man = s.match(/^[¥\\]?(\d+(?:\.\d+)?)万(\d+)?円?$/);
    if (man) return Math.round(Number(man[1]) * 10000) + Number(man[2] || 0);

    var plain = s.match(/^(?:[¥\\]|築|徒歩)?(-?\d+(?:\.\d+)?)(?:円|[ヶケかカヵ]月|年|分|階|m2|平米)?$/);
    return plain ? Number(plain[1]) : NaN;
  }

  // 築年数の欄には「12」のほかに「2008」と西暦を書く人もいる。
  // そのまま年数として扱うと築2008年になるため、1900以上は西暦とみなす。
  function parseBuiltYear(text) {
    var n = parseNumber(text);
    if (n === null || isNaN(n)) return n;
    var year = n >= 1900 ? n : ageToBuiltYear(n);
    var now = new Date().getFullYear();
    return Math.floor(year) === year && year >= 1800 && year <= now + 3 ? year : NaN;
  }

  // 同じ物件ページかどうかを見分けるための形に揃える。
  // 計測用の付加情報や末尾の / だけが違う URL を、同じものとして扱う。
  function canonicalUrl(value) {
    var u;
    try { u = new URL(str(value)); } catch (e) { return ''; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    var params = u.search.replace(/^\?/, '').split('&').filter(function (kv) {
      return kv && !/^(utm_[^=]*|gclid|yclid|fbclid|_ga|_gl)(=|$)/i.test(kv);
    }).sort();
    return u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '') +
      (params.length ? '?' + params.join('&') : '');
  }

  function findByUrl(properties, url, exceptId) {
    var key = canonicalUrl(url);
    if (!key) return null;
    return properties.filter(function (p) {
      return p.id !== exceptId && canonicalUrl(p.url) === key;
    })[0] || null;
  }

  // href や src に入れてよいURLか。javascript: のような scheme を弾く。
  //
  // 値の入り口が3つある（共有相手の書き込み／JSONの読み込み／自分の手入力）ので、
  // 入れるときだけでなく、出すときにも必ず通す。
  // エスケープは属性からの脱出を防ぐが、scheme そのものは止められない。
  function isHttpUrl(value) {
    return /^https?:\/\//i.test(str(value));
  }

  // 保存できる長さの上限。firestore.rules と揃える。
  // 超えたまま送るとサーバーに断られ、理由が利用者に分からないので、先にここで見る。
  var TEXT_LIMITS = {
    name: ['物件名', 200], address: ['住所', 300], layout: ['間取り', 40],
    structure: ['構造', 40], line: ['路線', 60], station: ['最寄駅', 60],
    commuteNote: ['通勤のメモ', 200], url: ['物件ページのURL', 2000], memo: ['メモ', 2000]
  };

  // 上限を超えた項目があれば { field, text } を返す。渡された項目だけを見る。
  function findTooLong(data) {
    var key = Object.keys(TEXT_LIMITS).filter(function (k) {
      return typeof data[k] === 'string' && data[k].length > TEXT_LIMITS[k][1];
    })[0];
    if (key) {
      return { field: key, text: TEXT_LIMITS[key][0] + 'が長すぎます（' + data[key].length +
        '文字）。' + TEXT_LIMITS[key][1] + '文字までにしてください' };
    }
    var images = data.imageUrls || [];
    if (images.length > 10) return { field: 'imageUrls', text: '画像は10件までにしてください' };
    if (images.some(function (u) { return u.length > 2000; })) {
      return { field: 'imageUrls', text: '画像のURLが長すぎます（2000文字まで）' };
    }
    return null;
  }

  // Firestore から読んだ生データを、画面が前提にできる形に整える
  function normalize(id, raw) {
    var d = raw || {};
    return {
      id: id,
      name: str(d.name) || '(名称未設定)',
      address: str(d.address),
      addressLevel: ADDRESS_LEVEL_BY_KEY[d.addressLevel] ? d.addressLevel : '',
      // 位置を人が確かめたかどうか。あとから足した項目なので、
      // 値が無いものは確定済みとして扱う（過去の物件が一斉に「要確認」になるのを防ぐ）。
      locationFixed: d.locationFixed !== false,
      lat: num(d.lat),
      lng: num(d.lng),
      rent: num(d.rent),
      adminFee: num(d.adminFee),
      depositMonths: num(d.depositMonths),
      keyMoneyMonths: num(d.keyMoneyMonths),
      layout: str(d.layout),
      areaSqm: num(d.areaSqm),
      // 表記のゆれを読み込みの時点で吸収する。書き出した JSON を読み直したときも、
      // 相手の端末から届いたときも、同じ言い方に揃う。
      structure: normalizeStructure(d.structure),
      builtYear: num(d.builtYear),
      floor: num(d.floor),
      line: str(d.line),
      station: str(d.station),
      walkMin: num(d.walkMin),
      commuteMin: num(d.commuteMin),
      commuteNote: str(d.commuteNote),
      // http(s) だけを残す。手入力とJSONの読み込みには検証が無いため、
      // ここで通しておかないと自動入力の経路にしか効かない。
      imageUrls: Array.isArray(d.imageUrls) ? d.imageUrls.filter(isHttpUrl) : [],
      url: str(d.url),
      memo: str(d.memo),
      ratings: (d.ratings && typeof d.ratings === 'object') ? d.ratings : {},
      status: STATUS_BY_KEY[d.status] ? d.status : 'interested',
      createdBy: str(d.createdBy),
      updatedBy: str(d.updatedBy),
      createdAt: toMillis(d.createdAt),
      updatedAt: toMillis(d.updatedAt)
    };
  }

  // Firestore の Timestamp / 数値 / ISO 文字列のいずれで来ても扱えるようにする
  function toMillis(value) {
    if (!value) return null;
    if (typeof value === 'number') return value;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value === 'string') {
      var t = Date.parse(value);
      return isNaN(t) ? null : t;
    }
    return null;
  }

  // 実質月額。家賃と管理費のどちらも未入力なら null（0円と区別する）
  function monthlyTotal(p) {
    if (p.rent === null && p.adminFee === null) return null;
    return (p.rent || 0) + (p.adminFee || 0);
  }

  // 初期費用の目安。敷金・礼金はヶ月で持ち、家賃から円に換算する
  function initialCost(p) {
    if (p.rent === null) return null;
    var months = (p.depositMonths || 0) + (p.keyMoneyMonths || 0);
    return Math.round(months * p.rent) + (monthlyTotal(p) || 0);
  }

  // 築年数は入力しやすさを優先して「◯年」で受け取るが、保存するのは築年（西暦）。
  // 年数のまま保存すると年が変わるたびに値が古くなるため、時間が経っても狂わない西暦に直す。
  function buildingAge(p) {
    if (p.builtYear === null) return null;
    return new Date().getFullYear() - p.builtYear;
  }

  function ageToBuiltYear(age) {
    if (age === null) return null;
    return new Date().getFullYear() - age;
  }

  function builtYearToAge(year) {
    if (year === null) return null;
    return new Date().getFullYear() - year;
  }

  /* ---------- 位置の確からしさ ---------- */

  function isLocationApprox(p) {
    return p.locationFixed === false;
  }

  function approxRadius(p) {
    var level = ADDRESS_LEVEL_BY_KEY[p.addressLevel];
    return (level && level.radius) ? level.radius : DEFAULT_APPROX_RADIUS;
  }

  function addressLevelLabel(key) {
    var level = ADDRESS_LEVEL_BY_KEY[key];
    return level ? level.label : '';
  }

  // どこまで絞れているのかを一言で伝える。
  // 原因は「ページに書かれていなかった」場合と「書かれていたが地図で見つからず、
  // 市区町村まで戻した」場合の両方があるため、原因ではなく精度のほうを書く。
  function approxNote(p) {
    var label = addressLevelLabel(p.addressLevel);
    return label
      ? label + 'までしか特定できていないため、おおよその位置です'
      : '位置がまだ確かめられていません';
  }

  function formatYen(value) {
    if (value === null || value === undefined) return '—';
    return value.toLocaleString('ja-JP') + '円';
  }

  // 地図のピンや一覧の見出しで使う「8.5万」形式
  function formatMan(value) {
    if (value === null || value === undefined) return '—';
    var man = value / 10000;
    return (Math.round(man * 10) / 10) + '万';
  }

  function ratingOf(p, uid) {
    var r = p.ratings[uid];
    return typeof r === 'number' ? r : 0;
  }

  function maxRating(p) {
    var values = Object.keys(p.ratings).map(function (k) { return p.ratings[k]; });
    return values.length ? Math.max.apply(null, values) : 0;
  }

  var DEFAULT_FILTER = {
    keyword: '',
    maxRent: null,
    layouts: [],
    structures: [],
    minRating: 0,
    ratingWho: 'any', // 'any' | 'mine' | 'theirs'
    statuses: ['interested', 'scheduled', 'visited'], // 「候補外」は既定で隠す
    approxOnly: false // 位置が未確定のものだけを出す（あとでまとめて直すため）
  };

  function filter(properties, f, uid) {
    var kw = f.keyword.trim().toLowerCase();
    return properties.filter(function (p) {
      if (f.approxOnly && !isLocationApprox(p)) return false;

      if (f.statuses.length && f.statuses.indexOf(p.status) === -1) return false;

      if (f.maxRent !== null) {
        var total = monthlyTotal(p);
        // 家賃未入力の物件は上限で絞ったときに落とす（比較対象にならないため）
        if (total === null || total > f.maxRent) return false;
      }

      if (f.layouts.length && f.layouts.indexOf(p.layout) === -1) return false;

      if (f.structures.length && f.structures.indexOf(p.structure) === -1) return false;

      if (f.minRating > 0) {
        var r;
        if (f.ratingWho === 'mine') {
          r = ratingOf(p, uid);
        } else if (f.ratingWho === 'theirs') {
          r = Object.keys(p.ratings).reduce(function (acc, k) {
            return k === uid ? acc : Math.max(acc, p.ratings[k] || 0);
          }, 0);
        } else {
          r = maxRating(p);
        }
        if (r < f.minRating) return false;
      }

      if (kw) {
        var hay = [p.name, p.address, p.station, p.line, p.structure, p.memo].join(' ').toLowerCase();
        if (hay.indexOf(kw) === -1) return false;
      }

      return true;
    });
  }

  var SORTS = [
    { key: 'newest', label: '登録が新しい順' },
    { key: 'rentAsc', label: '実質月額が安い順' },
    { key: 'ratingDesc', label: '★が高い順' },
    { key: 'walkAsc', label: '駅から近い順' }
  ];

  // 未入力の値は常に末尾へ送る（安い順の先頭が「未入力」で埋まるのを防ぐ）
  function nullsLast(a, b, cmp) {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return cmp(a, b);
  }

  function sort(properties, sortKey) {
    var list = properties.slice();
    list.sort(function (a, b) {
      switch (sortKey) {
        case 'rentAsc':
          return nullsLast(monthlyTotal(a), monthlyTotal(b), function (x, y) { return x - y; });
        case 'ratingDesc':
          return maxRating(b) - maxRating(a);
        case 'walkAsc':
          return nullsLast(a.walkMin, b.walkMin, function (x, y) { return x - y; });
        default:
          return (b.createdAt || 0) - (a.createdAt || 0);
      }
    });
    return list;
  }

  // 書き出し用。id と表示専用の派生値は含めず、復元に必要な値だけを残す
  function toExport(properties) {
    return {
      app: 'chintai-kouho',
      version: 1,
      exportedAt: new Date().toISOString(),
      properties: properties.map(function (p) {
        var o = {};
        Object.keys(p).forEach(function (k) {
          if (k !== 'id') o[k] = p[k];
        });
        o.id = p.id;
        return o;
      })
    };
  }

  function parseImport(text) {
    var data = JSON.parse(text);
    var list = data && Array.isArray(data.properties) ? data.properties : null;
    if (!list) throw new Error('物件データが見つかりませんでした');
    return list.map(function (raw) {
      // ID は保存先のパスになるので、使えない文字を含むものは新しく振り直す
      var id = raw && typeof raw.id === 'string' && /^[\w-]{1,128}$/.test(raw.id) ? raw.id : null;
      var p = normalize(id, raw);
      var tooLong = findTooLong(p);
      if (tooLong) throw new Error('「' + p.name.slice(0, 30) + '」の' + tooLong.text);
      return p;
    });
  }

  Chintai.model = {
    STATUSES: STATUSES,
    LAYOUTS: LAYOUTS,
    STRUCTURES: STRUCTURES,
    LINE_GROUPS: LINE_GROUPS,
    ALL_LINES: ALL_LINES,
    ADDRESS_LEVELS: ADDRESS_LEVELS,
    SORTS: SORTS,
    DEFAULT_FILTER: DEFAULT_FILTER,
    statusLabel: statusLabel,
    statusColor: statusColor,
    normalizeStructure: normalizeStructure,
    structureShort: structureShort,
    normalize: normalize,
    num: num,
    parseNumber: parseNumber,
    parseBuiltYear: parseBuiltYear,
    findByUrl: findByUrl,
    canonicalUrl: canonicalUrl,
    isHttpUrl: isHttpUrl,
    findTooLong: findTooLong,
    monthlyTotal: monthlyTotal,
    initialCost: initialCost,
    buildingAge: buildingAge,
    builtYearToAge: builtYearToAge,
    isLocationApprox: isLocationApprox,
    approxRadius: approxRadius,
    approxNote: approxNote,
    addressLevelLabel: addressLevelLabel,
    formatYen: formatYen,
    formatMan: formatMan,
    ratingOf: ratingOf,
    maxRating: maxRating,
    filter: filter,
    sort: sort,
    toExport: toExport,
    parseImport: parseImport
  };
})(window.Chintai = window.Chintai || {});
