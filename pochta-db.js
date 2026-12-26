/* ============================================================
   Почта ДБ — общий облачный слой данных + отделения.
   Работает поверх localStorage: все страницы пишут сюда,
   а этот слой синхронизирует данные через Supabase.

   ОРГАНИЗАЦИЯ ДАННЫХ:
   - Каждое отделение имеет СВОЙ набор данных: ключи вида
     br<индекс>_<имя>. Пароль отделения = его индекс.
   - Список отделений и доступы: ключ pdb_branches (общий,
     редактируется в режиме администратора, пароль 000000).
   - Выбранное отделение хранится в localStorage (pdb_branch).
   ============================================================ */
var PDB_CONFIG = {
  url: 'https://oszemsxrupjjbnmdfpgb.supabase.co',
  key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9zemVtc3hydXBqamJubWRmcGdiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgyODg1MDksImV4cCI6MjExMzg2NDUwOX0.LK3dsCElJQjy6SyxXcPso-VKKLZoo2aivJpe-6gsa2s',
  table: 'app_data',
  pullEvery: 1500,
  pushDebounce: 400
};
(function () {
  var sc = null;
  try { sc = JSON.parse(localStorage.getItem('pdb_config') || 'null'); } catch (e) {}
  if (sc && sc.url && sc.key) { PDB_CONFIG.url = sc.url; PDB_CONFIG.key = sc.key; }
})();

var PDB = (function () {
  var cfg = PDB_CONFIG;
  var ready = !!(cfg.url && cfg.key);
  var BRANCH_KEY = 'pdb_branch';
  var INTERNAL = ['pdb_config', 'pdb_last_sync', 'pdb_dirty', 'pdb_branch', 'pdb_branches_bak'];
  var pullOk = false;

  /* Разделы приложения: группы и страницы (используется index и admin) */
  var FEATURES = [
    { panel: 'Работа с РПО', items: [
      { id: 'form', title: 'Создать РПО' },
      { id: 'journal', title: 'Журнал РПО' },
      { id: 'rpo-receive', title: 'Приём входящей почты' },
      { id: 'rpo-send', title: 'Исходящая почта' }
    ]},
    { panel: 'Продажа ТМЦ', items: [
      { id: 'sales-tmc', title: 'Продажа ТМЦ' },
      { id: 'accounting-tmc', title: 'Учёт ТМЦ' },
      { id: 'lottery', title: 'Лотереи' }
    ]},
    { panel: 'Доставка', items: [
      { id: 'postman-task', title: 'Задание почтальону' },
      { id: 'postman-delivery', title: 'Доставка отправлений' }
    ]},
    { panel: 'Работа с клиентами', items: [
      { id: 'notices', title: 'Извещения' },
      { id: 'envelopes', title: 'Конверты' }
    ]},
    { panel: 'Подписки', items: [
      { id: 'subscriptions-form', title: 'Оформление подписок' },
      { id: 'subscriptions-catalog', title: 'Издания и выпуски' },
      { id: 'subscriptions-delivery', title: 'Доставка и почтальоны' }
    ]},
    { panel: 'Отчёты', items: [
      { id: 'salaries', title: 'Заработные платы' },
      { id: 'cash-sum', title: 'Сумма в кассе' },
      { id: 'shipments-report', title: 'Отчёт отправлений' },
      { id: 'reports-barcodes', title: 'Штрих-коды' }
    ]}
  ];

  function lsLoad(k, d) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; }
  }
  function lsSave(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
  function lsRemove(k) { try { localStorage.removeItem(k); } catch (e) {} }

  /* --- отделения --- */
  function branch() {
    try { return localStorage.getItem(BRANCH_KEY) || ''; } catch (e) { return ''; }
  }
  function prefix(k) {
    if (k.indexOf('pdb_') === 0) return k;
    var b = branch();
    return b ? 'br' + b + '_' + k : k;
  }
  function branches() { return lsLoad('pdb_branches', []); }
  function saveBranches(list) {
    lsSave('pdb_branches', list);
    try { localStorage.setItem('pdb_branches_bak', JSON.stringify(list)); } catch (e) {}
    if (!ready) return;
    var d = lsLoad('pdb_dirty', {}); d['pdb_branches'] = 1; lsSave('pdb_dirty', d);
    schedulePush();
  }
  function branchInfo() {
    var b = branch();
    if (!b) return null;
    var arr = branches();
    for (var i = 0; i < arr.length; i++) {
      if (String(arr[i].index) === b) return arr[i];
    }
    return null;
  }
  function hasFeature(f) {
    var info = branchInfo();
    return !!(info && info.features && info.features[f]);
  }
  /* Вход в отделение: запоминаем выбор и один раз переносим старые
     «безадресные» данные этого браузера в отделение */
  function enterBranch(idx) {
    try { localStorage.setItem(BRANCH_KEY, String(idx)); } catch (e) {}
    var flag = 'pdb_migrated_' + idx;
    if (localStorage.getItem(flag)) return;
    try { localStorage.setItem(flag, '1'); } catch (e) {}
    var moved = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!/^(rpo_|db_)/.test(k)) continue;
      if (localStorage.getItem('br' + idx + '_' + k) !== null) continue;
      try { localStorage.setItem('br' + idx + '_' + k, localStorage.getItem(k)); } catch (e) { continue; }
      moved.push(k);
    }
    if (moved.length) {
      if (ready) {
        var d = lsLoad('pdb_dirty', {});
        moved.forEach(function (k) { d['br' + idx + '_' + k] = 1; });
        lsSave('pdb_dirty', d);
        schedulePush();
      }
      moved.forEach(function (k) { lsRemove(k); });
    }
  }
  function exitBranch() { try { localStorage.removeItem(BRANCH_KEY); } catch (e) {} }

  /* --- облако --- */
  function headers(extra) {
    var h = { 'apikey': cfg.key, 'Authorization': 'Bearer ' + cfg.key, 'Content-Type': 'application/json' };
    if (extra) for (var n in extra) h[n] = extra[n];
    return h;
  }
  function remoteGet(since) {
    var u = cfg.url + '/rest/v1/' + cfg.table + '?select=key,value,updated_at';
    if (since) u += '&updated_at=gt.' + encodeURIComponent(since);
    return fetch(u, { headers: headers() }).then(function (r) {
      if (!r.ok) throw new Error('get ' + r.status);
      return r.json();
    });
  }
  function remoteUpsert(items) {
    /* страховка: одинаковый ключ в одной команде ломает upsert (500) — оставляем последний */
    var seen = {};
    var clean = [];
    (items || []).forEach(function (it) {
      if (!it || !it.key) return;
      if (seen[it.key]) { clean[seen[it.key]] = it; return; }
      seen[it.key] = clean.length;
      clean.push(it);
    });
    items = clean;
    return fetch(cfg.url + '/rest/v1/' + cfg.table, {
      method: 'POST',
      headers: headers({ 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(items)
    }).then(function (r) {
      if (r.ok) return;
      /* групповая запись не прошла — шлём по одной, так доходит всегда */
      var chain = Promise.resolve();
      items.forEach(function (it) {
        chain = chain.then(function () {
          return fetch(cfg.url + '/rest/v1/' + cfg.table, {
            method: 'POST',
            headers: headers({ 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
            body: JSON.stringify([it])
          }).then(function (r2) { if (!r2.ok) throw new Error('upsert one ' + r2.status); });
        });
      });
      return chain;
    });
  }
  /* СЛИЯНИЕ значений вместо затирания: две копии одного ключа с разных ПК
     объединяются по идентификатору записи (track/id/name/...), а не «последний переписал всех».
     localWins=true — спорные записи решает локальная копия (при отправке/приёме с несинхронизированными правками) */
  function mergeValues(l, r, localWins) {
    function isPrim(x) { return x === null || typeof x !== 'object'; }
    if (Array.isArray(l) && Array.isArray(r)) {
      if (!l.length) return r;
      if (!r.length) return l;
      var allPrim = l.every(isPrim) && r.every(isPrim);
      if (allPrim) {
        var seen = {}, out = [];
        l.concat(r).forEach(function (x) {
          var kk = JSON.stringify(x);
          if (!seen[kk]) { seen[kk] = 1; out.push(x); }
        });
        return out;
      }
      var idf = null, ids = ['track', 'id', 'name', 'code', 'index', 'formId', 'key'];
      for (var i = 0; i < ids.length; i++) {
        var f = ids[i];
        var okL = l.every(function (x) { return x && typeof x === 'object' && typeof x[f] === 'string' && x[f]; });
        var okR = r.every(function (x) { return x && typeof x === 'object' && typeof x[f] === 'string' && x[f]; });
        if (okL && okR) { idf = f; break; }
      }
      if (!idf) return localWins ? l : r;
      var map = {};
      r.forEach(function (x) { map[x[idf]] = x; });
      var res = l.map(function (x) { return (x[idf] in map) ? (localWins ? x : map[x[idf]]) : x; });
      r.forEach(function (x) {
        var found = false;
        for (var j = 0; j < res.length; j++) if (res[j][idf] === x[idf]) { found = true; break; }
        if (!found) res.push(x);
      });
      return res;
    }
    if (l && r && typeof l === 'object' && typeof r === 'object' && !Array.isArray(l) && !Array.isArray(r)) {
      var out3 = {}, kn;
      for (kn in r) out3[kn] = r[kn];
      for (kn in l) {
        if (kn in out3) {
          if (typeof l[kn] === 'number' && typeof r[kn] === 'number') out3[kn] = Math.max(l[kn], r[kn]);
          else if (l[kn] && r[kn] && typeof l[kn] === 'object' && typeof r[kn] === 'object') out3[kn] = mergeValues(l[kn], r[kn], localWins);
          else if (localWins) out3[kn] = l[kn];
        } else out3[kn] = l[kn];
      }
      return out3;
    }
    return localWins ? l : r;
  }
  function applyRemote(rows) {
    var dirty = lsLoad('pdb_dirty', {});
    var changed = false;
    rows.forEach(function (row) {
      if (!row || !row.key) return;
      var remoteVal = row.value === undefined ? null : row.value;
      /* есть несинхронизированные локальные правки: НЕ затираем их, а сливаем —
         чужие новые записи появляются, локальные сохраняются и уйдут при следующей отправке */
      if (dirty[row.key]) {
        var localValD = lsLoad(row.key, undefined);
        if (localValD === undefined) {
          try { localStorage.setItem(row.key, JSON.stringify(remoteVal)); } catch (e0) {}
          return;
        }
        if (remoteVal === null || remoteVal === undefined) return;
        try { localStorage.setItem(row.key, JSON.stringify(mergeValues(localValD, remoteVal, true))); } catch (e1) {}
        return;
      }
      /* ключ локально отсутствует — просто принимаем удалённое значение */
      if (localStorage.getItem(row.key) === null) {
        try { localStorage.setItem(row.key, JSON.stringify(remoteVal)); } catch (e2) {}
        return;
      }
      /* ключ есть и в облаке, и локально: для списков и словарей — слияние вместо затирания.
         Если локально есть записи, которых в облаке нет (например, данные этого ПК
         никогда не выгружались) — отправляем их */
      var lv = lsLoad(row.key, null);
      var merged = null;
      try { merged = mergeValues(lv, remoteVal, false); } catch (e3) { merged = remoteVal; }
      try { localStorage.setItem(row.key, JSON.stringify(merged)); } catch (e4) {}
      var sameAsRemote = JSON.stringify(merged) === JSON.stringify(remoteVal);
      if (!sameAsRemote) {
        dirty[row.key] = 1;
        changed = true;
      }
    });
    if (changed) { lsSave('pdb_dirty', dirty); schedulePush(); }
  }
  /* «Осиротевшие» данные: локальные ключи с данными, которых ещё нет в облаке
     (например, записи, созданные до появления синхронизации) — отправляем */
  function syncMissing(rows) {
    var dirty = lsLoad('pdb_dirty', {});
    var cloudKeys = {};
    (Array.isArray(rows) ? rows : []).forEach(function (r) { if (r && r.key) cloudKeys[r.key] = true; });
    var changed = false;
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (INTERNAL.indexOf(k) !== -1 || k.indexOf('pdb_migrated_') === 0) continue;
      if (cloudKeys[k]) continue;
      var v = lsLoad(k, undefined);
      if (v === undefined) continue;
      var hasData = Array.isArray(v) ? v.length > 0 : (v && typeof v === 'object' ? Object.keys(v).length > 0 : (v !== null && v !== ''));
      if (!hasData) continue;
      dirty[k] = 1;
      changed = true;
    }
    if (changed) { lsSave('pdb_dirty', dirty); schedulePush(); }
  }
  var lastSync = 0;
  function pullLoop() {
    if (!ready) return;
    remoteGet(lastSync ? new Date(lastSync - 5000).toISOString() : null).then(function (rows) {
      pullOk = true;
      if (Array.isArray(rows)) {
        if (rows.length) applyRemote(rows);
        if (!lastSync) syncMissing(rows); /* при первом полном pull выгружаем данные, которых в облаке нет */
      }
      lastSync = Date.now();
      lsSave('pdb_last_sync', lastSync);
    }).catch(function () {});
  }
  var pushTimer = null;
  function schedulePush() {
    if (pushTimer) return;
    pushTimer = setTimeout(function () { pushTimer = null; pushLoop(); }, cfg.pushDebounce);
  }
  function pushLoop() {
    if (!ready) return;
    var d = lsLoad('pdb_dirty', {});
    var keys = Object.keys(d);
    if (!keys.length) return;
    /* перед отправкой сливаем с облаком: локальные правки сохраняются,
       но записи, добавленные другими ПК того же отделения, НЕ затираются */
    remoteGet(null).then(function (rows) {
      var cloud = {};
      (Array.isArray(rows) ? rows : []).forEach(function (r) { if (r && r.key) cloud[r.key] = r.value; });
      var items = [];
      keys.forEach(function (k) {
        var raw = localStorage.getItem(k);
        if (raw === null) { delete d[k]; return; }
        var val;
        try { val = JSON.parse(raw); } catch (e) { delete d[k]; return; }
        if (cloud[k] !== undefined && cloud[k] !== null) {
          /* защита от затирания: локальный пустой список/словарь НЕ перезаписывает
             непустые облачные данные — считаем облако главным, снимаем флаг */
          var empL = (Array.isArray(val) && !val.length) || (val && typeof val === 'object' && !Array.isArray(val) && !Object.keys(val).length);
          var rem = cloud[k];
          var empR = (Array.isArray(rem) && !rem.length) || (rem && typeof rem === 'object' && !Array.isArray(rem) && !Object.keys(rem).length);
          if (empL && !empR) { delete d[k]; return; }
          try { val = mergeValues(val, rem, true); localStorage.setItem(k, JSON.stringify(val)); } catch (e2) {}
        }
        items.push({ key: k, value: val, updated_at: new Date().toISOString() });
      });
      lsSave('pdb_dirty', d);
      if (!items.length) return;
      remoteUpsert(items).then(function () {
        var d2 = lsLoad('pdb_dirty', {});
        items.forEach(function (it) { delete d2[it.key]; });
        lsSave('pdb_dirty', d2);
      }).catch(function () {});
    }).catch(function () {
      /* облако недоступно — не отправляем «вслепую», чтобы не затереть чужие данные; повторим позже */
    });
  }
  /* Первый запуск: если облако пустое — выгрузить всё локальное */
  function initialUpload() {
    remoteGet(null).then(function (rows) {
      pullOk = true;
      rows = Array.isArray(rows) ? rows : [];
      var cloudKeys = {};
      rows.forEach(function (r) { if (r && r.key) cloudKeys[r.key] = true; });
      var items = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (INTERNAL.indexOf(k) !== -1 || k.indexOf('pdb_migrated_') === 0) continue;
        if (cloudKeys[k]) continue;
        var raw = localStorage.getItem(k);
        if (raw === null) continue;
        try { items.push({ key: k, value: JSON.parse(raw), updated_at: new Date().toISOString() }); } catch (e) {}
      }
      /* слияние реестра отделений: добавляем только недостающие индексы, ничего не затирая.
         источник — бэкап реестра, который pull не затирает.
         ВАЖНО: блок работает только если 'pdb_branches' ещё НЕ добавлен из цикла выше —
         иначе в одной команде upsert окажутся два одинаковых ключа и сервер вернёт 500 */
      if (cloudKeys['pdb_branches']) {
      try {
        var cv = (rows.filter(function (r) { return r.key === 'pdb_branches'; })[0] || {}).value;
        cv = Array.isArray(cv) ? cv : [];
        var srcRaw = null;
        try { srcRaw = localStorage.getItem('pdb_branches_bak') || localStorage.getItem('pdb_branches'); } catch (e4) {}
        var lv = JSON.parse(srcRaw || '[]');
        var map = {};
        cv.forEach(function (b) { if (b && b.index) map[String(b.index)] = b; });
        lv.forEach(function (b) { if (b && b.index && !map[String(b.index)]) map[String(b.index)] = b; });
        var merged = Object.keys(map).map(function (k2) { return map[k2]; });
        if (merged.length > cv.length) {
          items.push({ key: 'pdb_branches', value: merged, updated_at: new Date().toISOString() });
          try {
            localStorage.setItem('pdb_branches', JSON.stringify(merged));
            localStorage.setItem('pdb_branches_bak', JSON.stringify(merged));
          } catch (e3) {}
        }
      } catch (e2) {}
      }
      if (items.length) return remoteUpsert(items);
    }).catch(function () {
      setTimeout(initialUpload, 5000); /* облако недоступно — повторяем, пока не выгрузится */
    });
  }
  /* Защита от «залипшего» черновика реестра: если локальный реестр — это нетронутая заготовка
     (единственное отделение 000001 «Главное отделение»), снимаем с неё dirty-флаг,
     чтобы pull с облака мог перезаписать её настоящим реестром */
  (function () {
    try {
      var d0 = lsLoad('pdb_dirty', {});
      if (d0['pdb_branches']) {
        var lb = JSON.parse(localStorage.getItem('pdb_branches') || '[]');
        if (lb.length === 1 && lb[0] && lb[0].index === '000001' && lb[0].name === 'Главное отделение') {
          delete d0['pdb_branches'];
          lsSave('pdb_dirty', d0);
        }
      }
    } catch (eSeed) {}
  })();
  if (ready) {
    pullLoop();
    initialUpload();
    setInterval(pullLoop, cfg.pullEvery);
    /* незавершённые отправки: досылаем при старте и повторяем каждые 30с,
       пока не уйдут — иначе зависший флаг навсегда блокирует приём чужих данных */
    if (Object.keys(lsLoad('pdb_dirty', {})).length) schedulePush();
    setInterval(function () {
      if (Object.keys(lsLoad('pdb_dirty', {})).length) pushLoop();
    }, 30000);
  }

  /* --- контроль доступа и шапка --- */
  (function enforce() {
    var feat = null;
    try { feat = document.body.getAttribute('data-feature'); } catch (e) {}
    if (!feat) return;
    var b = branch();
    if (!b) { location.replace('index.html'); return; }
    if (!hasFeature(feat)) {
      try { document.body.style.display = 'none'; } catch (e) {}
      location.replace('index.html');
    }
  })();
  (function chip() {
    if (!branch()) return;
    try {
      var ha = document.querySelector('.header-actions');
      if (!ha) return;
      var info = branchInfo();
      var chipEl = ha.querySelector('.header-chip');
      if (chipEl) chipEl.textContent = 'Отделение ' + (info && info.name ? info.name + ' \u00b7 ' : '') + branch();
    } catch (e) {}
  })();

  /* --- сообщения --- */
  var MSG_KEY = 'pdb_messages';
  function msgs() { return lsLoad(MSG_KEY, []); }
  function sendMsg(from, to, text) {
    if (!text) return;
    var arr = msgs();
    arr.push({ id: 'M' + Date.now() + '_' + Math.floor(Math.random() * 1000), from: from, to: to, text: String(text).slice(0, 2000), ts: Date.now() });
    lsSave(MSG_KEY, arr);
    if (!ready) return;
    var d = lsLoad('pdb_dirty', {}); d[MSG_KEY] = 1; lsSave('pdb_dirty', d);
    schedulePush();
  }
  function unreadFor(branchIdx) {
    var read = lsLoad('pdb_msg_read_' + branchIdx, 0);
    return msgs().filter(function (m) { return m.from !== branchIdx && (m.to === branchIdx || m.to === 'ALL') && m.ts > read; }).length;
  }
  function markRead(branchIdx) { lsSave('pdb_msg_read_' + branchIdx, Date.now()); }
  function newSince(branchIdx, since) {
    return msgs().filter(function (m) { return m.from !== branchIdx && (m.to === branchIdx || m.to === 'ALL') && m.ts > since; });
  }

  /* --- виджет сообщений: кнопка справа снизу + баннер сверху --- */
  (function msgWidget() {
    function tryStart() {
    try {
      var b = branch();
      if (!b) return false;
      var isIndex = !!document.getElementById('loginOverlay');
      var isPage = !!document.body.getAttribute('data-feature');
      if (!isIndex && !isPage) return false;
      if (document.getElementById('msgFab')) return false;
      var CSS = ''
        + '.msg-fab{position:fixed;right:20px;bottom:20px;width:56px;height:56px;border-radius:50%;background:#005bff;color:#fff;font-size:26px;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 20px rgba(0,0,0,.25);cursor:pointer;z-index:2500;border:none;transition:transform .2s,background .2s;font-family:inherit}'
        + '.msg-fab:hover{background:#0044cc;transform:scale(1.06)}'
        + '.msg-fab .msg-badge{position:absolute;top:-5px;right:-5px;background:#ef4444;color:#fff;border-radius:12px;font-size:.72rem;font-weight:700;padding:2px 7px;display:none}'
        + '.msg-fab .msg-badge.on{display:block}'
        + '.msg-panel{position:fixed;right:20px;bottom:88px;width:380px;max-width:92vw;height:460px;max-height:72vh;background:#fff;border:1px solid #d1d5db;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.25);display:none;flex-direction:column;z-index:2600;overflow:hidden;font-family:inherit}'
        + '.msg-panel.open{display:flex}'
        + '.msg-head{padding:12px 14px;background:#f8fafc;border-bottom:1px solid #d1d5db;font-weight:700;display:flex;justify-content:space-between;align-items:center;font-size:.95rem;color:#1a252f}'
        + '.msg-head .msg-close{background:none;border:none;font-size:18px;cursor:pointer;color:#6b7280;padding:2px 6px;font-family:inherit}'
        + '.msg-log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f8fafc}'
        + '.msg-bubble{max-width:82%;padding:9px 12px;border-radius:12px;font-size:.93rem;line-height:1.35;word-break:break-word}'
        + '.msg-bubble.me{align-self:flex-end;background:#005bff;color:#fff;border-bottom-right-radius:4px}'
        + '.msg-bubble.them{align-self:flex-start;background:#e8edf4;border-bottom-left-radius:4px}'
        + '.msg-who{font-size:.72rem;opacity:.8;margin-bottom:2px;font-weight:700}'
        + '.msg-time{display:block;font-size:.7rem;opacity:.7;margin-top:3px}'
        + '.msg-empty{color:#6b7280;font-size:.9rem;text-align:center;margin:auto}'
        + '.msg-input-row{padding:10px;border-top:1px solid #d1d5db;display:flex;gap:8px;background:#fff}'
        + '.msg-input-row input{flex:1;padding:10px;border:1px solid #d1d5db;border-radius:8px;font-size:.95rem;font-family:inherit;background:#fff;color:#1a252f}'
        + '.msg-input-row input:focus{outline:none;border-color:#005bff}'
        + '.msg-input-row button{padding:10px 14px;background:#005bff;color:#fff;border:none;border-radius:8px;font-weight:600;cursor:pointer;font-family:inherit}'
        + '.msg-input-row button:hover{background:#0044cc}'
        + '.msg-banner{position:fixed;top:14px;left:50%;margin-left:-240px;width:480px;max-width:92vw;background:#1a252f;color:#fff;padding:13px 20px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.3);z-index:2800;font-size:.95rem;opacity:0;transform:translateY(-12px);transition:opacity .35s,transform .35s;pointer-events:none}'
        + '.msg-banner.show{opacity:1;transform:translateY(0)}'
        + '.msg-banner .mb-title{font-weight:700;margin-bottom:3px;font-size:.8rem;color:#8fb9ff;text-transform:uppercase;letter-spacing:.4px}';
      var st = document.createElement('style');
      st.textContent = CSS;
      document.head.appendChild(st);

      var fab = document.createElement('button');
      fab.id = 'msgFab';
      fab.className = 'msg-fab';
      fab.title = 'Сообщения';
      fab.innerHTML = '&#9993;';
      var badge = document.createElement('span');
      badge.className = 'msg-badge';
      fab.appendChild(badge);

      var panel = document.createElement('div');
      panel.className = 'msg-panel';
      panel.innerHTML = '<div class="msg-head"><span>Сообщения</span><button class="msg-close" title="Закрыть">&times;</button></div>'
        + '<div class="msg-log"></div>'
        + '<div class="msg-input-row"><input type="text" maxlength="2000" placeholder="Ответить администрации\u2026"><button type="button">Отправить</button></div>';

      document.body.appendChild(fab);
      document.body.appendChild(panel);

      var log = panel.querySelector('.msg-log');
      var inp = panel.querySelector('.msg-input-row input');
      var sBtn = panel.querySelector('.msg-input-row button');

      function esc(s) {
        return (s === null || s === undefined ? '' : String(s))
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
      }
      function timeStr(ts) {
        var d = new Date(ts);
        return ('0' + d.getDate()).slice(-2) + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
      }
      function updateBadge() {
        var n = unreadFor(b);
        badge.textContent = n > 99 ? '99+' : String(n);
        badge.className = 'msg-badge' + (n ? ' on' : '');
      }
      function render() {
        var arr = msgs().filter(function (m) {
          return m.to === b || m.to === 'ALL' || m.from === b;
        }).sort(function (x, y) { return x.ts - y.ts; });
        if (!arr.length) {
          log.innerHTML = '<div class="msg-empty">Сообщений пока нет.<br>Напишите администрации \u2014 она это увидит.</div>';
        } else {
          var html = '';
          arr.forEach(function (m) {
            var me = m.from === b;
            var who = me ? 'Отделение ' + b : (m.to === 'ALL' ? 'Администрация \u00b7 всем' : 'Администрация');
            html += '<div class="msg-bubble ' + (me ? 'me' : 'them') + '">'
              + '<div class="msg-who">' + esc(who) + '</div>'
              + esc(m.text)
              + '<span class="msg-time">' + timeStr(m.ts) + '</span></div>';
          });
          log.innerHTML = html;
          log.scrollTop = log.scrollHeight;
        }
        updateBadge();
      }
      function toggle() {
        panel.classList.toggle('open');
        if (panel.classList.contains('open')) {
          render();
          markRead(b);
          updateBadge();
          inp.focus();
        }
      }
      fab.addEventListener('click', toggle);
      panel.querySelector('.msg-close').addEventListener('click', function () { panel.classList.remove('open'); });
      function doSend() {
        var t = inp.value.trim();
        if (!t) return;
        sendMsg(b, 'admin', t);
        inp.value = '';
        render();
      }
      sBtn.addEventListener('click', doSend);
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSend(); });

      var banner = document.createElement('div');
      banner.className = 'msg-banner';
      document.body.appendChild(banner);
      var seenKey = 'pdb_msg_seen_' + b;
      var seen;
      try {
        var raw = localStorage.getItem(seenKey);
        seen = raw === null ? Date.now() : (parseInt(raw, 10) || 0);
        localStorage.setItem(seenKey, String(seen));
      } catch (e2) { seen = Date.now(); }
      var hideTimer = null;
      function poll() {
        updateBadge();
        if (panel.classList.contains('open')) render();
        var news = newSince(b, seen);
        if (news.length) {
          seen = news[news.length - 1].ts;
          try { localStorage.setItem(seenKey, String(seen)); } catch (e3) {}
          var m = news[news.length - 1];
          banner.innerHTML = '<div class="mb-title">' + (m.to === 'ALL' ? 'Всем отделениям' : 'Сообщение администрации') + '</div>' + esc(m.text);
          banner.classList.add('show');
          clearTimeout(hideTimer);
          hideTimer = setTimeout(function () { banner.classList.remove('show'); }, 5200);
        }
      }
      poll();
      setInterval(poll, 2500);
      return true;
    } catch (e) { return false; }
    }
    tryStart();
    setInterval(tryStart, 1500);
  })();

  /* Запись в чужое хранилище (ключ целиком, например br192300_rpo_master_db):
     используется приёмом входящей почты для переноса отправлений между отделениями.
     Запись помечается dirty и уходит в облако — другие устройства увидят изменение */
  function saveForeign(pk, v) {
    try { localStorage.setItem(pk, JSON.stringify(v)); }
    catch (e) { alert('Не удалось сохранить данные (возможно, память браузера переполнена).'); return false; }
    if (ready) {
      var d = lsLoad('pdb_dirty', {}); d[pk] = 1; lsSave('pdb_dirty', d);
      schedulePush();
    }
    return true;
  }

  return {
    FEATURES: FEATURES,
    load: function (k, d) { return lsLoad(prefix(k), d); },
    save: function (k, v) {
      var pk = prefix(k);
      if (pk === 'pdb_branches') { try { localStorage.setItem('pdb_branches_bak', JSON.stringify(v)); } catch (e0) {} }
      try { localStorage.setItem(pk, JSON.stringify(v)); }
      catch (e) { alert('Не удалось сохранить данные (возможно, память браузера переполнена).'); return; }
      if (!ready) return;
      var d = lsLoad('pdb_dirty', {}); d[pk] = 1; lsSave('pdb_dirty', d);
      schedulePush();
    },
    branch: branch,
    branchInfo: branchInfo,
    branches: branches,
    saveBranches: saveBranches,
    hasFeature: hasFeature,
    enterBranch: enterBranch,
    exitBranch: exitBranch,
    cloudConfigured: function () { return ready; },
    firstPullReady: function () { return pullOk || !ready; },
    saveForeign: saveForeign,
    msgs: msgs,
    sendMsg: sendMsg,
    unreadFor: unreadFor,
    markRead: markRead,
    newSince: newSince
  };
})();
