// Firestore への接続、匿名認証、オフライン永続化、購読と更新。
// データ構造:
//   lists/{roomId}/members/{uid}
//   lists/{roomId}/properties/{propId}
//   lists/{roomId}/properties/{propId}/comments/{commentId}
// 部屋ドキュメント自体には何も置かない。ルールで /lists/{roomId} の読み取りを禁止し、
// 共有IDを知らない相手が部屋を総当たりで列挙できないようにするための設計。
(function (Chintai) {
  'use strict';

  var db = null;
  var auth = null;
  var uid = null;
  var roomRef = null;

  function useEmulator() {
    return /[?&]emulator=1/.test(location.search);
  }

  function init(roomId) {
    firebase.initializeApp(Chintai.firebaseConfig);
    auth = firebase.auth();
    db = firebase.firestore();

    if (useEmulator()) {
      auth.useEmulator('http://127.0.0.1:9099', { disableWarnings: true });
      db.useEmulator('127.0.0.1', 8080);
    }

    roomRef = db.collection('lists').doc(roomId);

    // 圏外でも一覧と地図が見られるようにローカルにキャッシュする。
    // 複数タブを開いている場合などは有効化に失敗するが、その場合もオンラインでは通常どおり動く。
    return db.enablePersistence({ synchronizeTabs: true })
      .catch(function (err) {
        console.warn('オフラインキャッシュを有効にできませんでした:', err && err.code);
      })
      .then(function () {
        return auth.signInAnonymously();
      })
      .then(function (cred) {
        uid = cred.user.uid;
        return uid;
      });
  }

  function currentUid() {
    return uid;
  }

  function serverTime() {
    return firebase.firestore.FieldValue.serverTimestamp();
  }

  function propertiesRef() {
    return roomRef.collection('properties');
  }

  // properties の購読。onSnapshot なので、同居人の追加・編集がそのまま流れてくる。
  // onChange は中身が変わったときだけ呼ぶ。onSync は送信待ちや圏外の状態が変わったときに呼ぶ。
  function subscribeProperties(onChange, onError, onSync) {
    var first = true;
    return propertiesRef().onSnapshot({ includeMetadataChanges: true }, function (snap) {
      if (first || snap.docChanges().length) {
        first = false;
        onChange(snap.docs.map(function (doc) {
          // 送信前の日時は既定では null になり、追加した直後の物件が
          // 「新しい順」の末尾に落ちてしまう。端末の時刻で仮に埋める。
          var p = Chintai.model.normalize(doc.id, doc.data({ serverTimestamps: 'estimate' }));
          // 仮の時刻は秒未満が切り捨てられていて、直前に追加した物件より古く見えることがある。
          // その秒の終わりとして扱い、追加したばかりの物件が必ず先頭に来るようにする。
          if (doc.metadata.hasPendingWrites && doc.get('createdAt') === null) p.createdAt += 999;
          return p;
        }));
      }
      onSync({
        fromCache: snap.metadata.fromCache,
        pending: snap.docs.filter(function (d) { return d.metadata.hasPendingWrites; }).length
      });
    }, onError);
  }

  function subscribeMembers(onChange, onError) {
    return roomRef.collection('members').onSnapshot(function (snap) {
      var members = {};
      snap.docs.forEach(function (doc) {
        members[doc.id] = doc.data() || {};
      });
      onChange(members);
    }, onError);
  }

  function joinRoom(nickname) {
    return roomRef.collection('members').doc(uid).set({
      nickname: nickname || '',
      lastSeenAt: serverTime()
    }, { merge: true });
  }

  function setNickname(nickname) {
    return roomRef.collection('members').doc(uid).set({
      nickname: nickname,
      lastSeenAt: serverTime()
    }, { merge: true });
  }

  function newPropertyId() {
    return propertiesRef().doc().id;
  }

  function addProperty(data, id) {
    var payload = Object.assign({}, data, {
      createdBy: uid,
      updatedBy: uid,
      createdAt: serverTime(),
      updatedAt: serverTime()
    });
    var ref = id ? propertiesRef().doc(id) : propertiesRef().doc();
    return ref.set(payload).then(function () { return ref; });
  }

  // 渡された項目だけを書き換える。触っていない項目は相手の変更がそのまま残る。
  // rating は変えたときだけ渡す。★は人ごとに持つので、自分の uid のキーだけを書く。
  function updateProperty(id, patch, rating) {
    var payload = Object.assign({}, patch, {
      updatedBy: uid,
      updatedAt: serverTime()
    });
    if (rating !== undefined) payload['ratings.' + uid] = rating;
    return propertiesRef().doc(id).update(payload);
  }

  // 物件を消しても配下のコメントは自動では消えないので、まとめて消す。
  // コメントを読めなかったときも、物件の削除は通す。
  function deleteProperty(id) {
    var ref = propertiesRef().doc(id);
    return ref.collection('comments').get(navigator.onLine === false ? { source: 'cache' } : {})
      .then(function (snap) { return snap.docs; }, function () { return []; })
      .then(function (docs) {
        var batch = db.batch();
        docs.slice(0, 499).forEach(function (doc) { batch.delete(doc.ref); });
        batch.delete(ref);
        return batch.commit();
      });
  }

  function setRating(id, value) {
    return updateProperty(id, {}, value);
  }

  function subscribeComments(propId, onChange, onError) {
    return propertiesRef().doc(propId).collection('comments')
      .orderBy('createdAt', 'asc')
      .onSnapshot(function (snap) {
        onChange(snap.docs.map(function (doc) {
          var d = doc.data({ serverTimestamps: 'estimate' }) || {};
          return {
            id: doc.id,
            uid: d.uid || '',
            text: d.text || '',
            createdAt: d.createdAt && d.createdAt.toMillis ? d.createdAt.toMillis() : null
          };
        }));
      }, onError);
  }

  function addComment(propId, text) {
    return propertiesRef().doc(propId).collection('comments').add({
      uid: uid,
      text: text,
      createdAt: serverTime()
    });
  }

  // 読み込み（インポート）用。{ added, updated, skipped, removed } を返す。
  //
  //   merge   … 無い物件を足す。既にある物件は、ファイルのほうが新しいときだけ書き換える。
  //             古いバックアップを足しても、その後の編集は巻き戻らない。
  //   replace … ファイルの内容に揃える。先に全部書き終えてから、余った物件を消す。
  //             途中で通信が切れても「消えただけ」にはならない。
  //
  // 既にある物件の「追加した人」と相手の★には触らない。それは本人だけが変えてよい値のため。
  function bulkWrite(properties, mode) {
    return propertiesRef().get().then(function (snap) {
      var existing = {};
      snap.docs.forEach(function (doc) {
        existing[doc.id] = Chintai.model.normalize(doc.id, doc.data({ serverTimestamps: 'estimate' }));
      });

      var counts = { added: 0, updated: 0, skipped: 0, removed: 0 };
      var kept = {};
      var ops = [];

      properties.forEach(function (p) {
        var now = p.id ? existing[p.id] : null;
        if (p.id) kept[p.id] = true;
        if (now && mode === 'merge' && (p.updatedAt || 0) <= (now.updatedAt || 0)) {
          counts.skipped++;
          return;
        }

        var payload = Object.assign({}, p, { updatedBy: uid, updatedAt: serverTime() });
        delete payload.id;

        if (now) {
          delete payload.createdBy;
          delete payload.createdAt;
          delete payload.ratings;
          if (typeof p.ratings[uid] === 'number') payload['ratings.' + uid] = p.ratings[uid];
          counts.updated++;
          ops.push(function (batch) { batch.update(propertiesRef().doc(p.id), payload); });
        } else {
          payload.createdBy = uid;
          payload.createdAt = p.createdAt
            ? firebase.firestore.Timestamp.fromMillis(p.createdAt) : serverTime();
          counts.added++;
          var ref = p.id ? propertiesRef().doc(p.id) : propertiesRef().doc();
          ops.push(function (batch) { batch.set(ref, payload); });
        }
      });

      // 消すのは必ず最後。書き込みが終わる前に消し始めない。
      if (mode === 'replace') {
        snap.docs.forEach(function (doc) {
          if (kept[doc.id]) return;
          counts.removed++;
          ops.push(function (batch) { batch.delete(doc.ref); });
        });
      }

      // 一度に送れる件数に上限があるので分けて送る
      var chain = Promise.resolve();
      for (var i = 0; i < ops.length; i += 400) {
        (function (chunk) {
          chain = chain.then(function () {
            var batch = db.batch();
            chunk.forEach(function (op) { op(batch); });
            return batch.commit();
          });
        })(ops.slice(i, i + 400));
      }
      return chain.then(function () { return counts; });
    });
  }

  Chintai.db = {
    init: init,
    currentUid: currentUid,
    subscribeProperties: subscribeProperties,
    subscribeMembers: subscribeMembers,
    joinRoom: joinRoom,
    setNickname: setNickname,
    newPropertyId: newPropertyId,
    addProperty: addProperty,
    updateProperty: updateProperty,
    deleteProperty: deleteProperty,
    setRating: setRating,
    subscribeComments: subscribeComments,
    addComment: addComment,
    bulkWrite: bulkWrite
  };
})(window.Chintai = window.Chintai || {});
