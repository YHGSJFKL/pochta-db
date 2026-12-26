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
  var INTERNAL = ['pdb_config', 'pdb_last_sync', 'pdb_dirty', 'pdb_branch'];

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
    return fetch(cfg.url + '/rest/v1/' + cfg.table, {
      method: 'POST',
      headers: headers({ 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(items)
    }).then(function (r) {
      if (!r.ok) throw new Error('upsert ' + r.status);
    });
  }
  function applyRemote(rows) {
    var dirty = lsLoad('pdb_dirty', {});
    rows.forEach(function (row) {
      if (!row || !row.key || dirty[row.key]) return;
      try { localStorage.setItem(row.key, JSON.stringify(row.value === undefined ? null : row.value)); } catch (e) {}
    });
  }
  var lastSync = 0;
  function pullLoop() {
    if (!ready) return;
    remoteGet(lastSync ? new Date(lastSync - 5000).toISOString() : null).then(function (rows) {
      if (Array.isArray(rows) && rows.length) applyRemote(rows);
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
    var items = [];
    keys.forEach(function (k) {
      var raw = localStorage.getItem(k);
      if (raw === null) { delete d[k]; return; }
      try { items.push({ key: k, value: JSON.parse(raw), updated_at: new Date().toISOString() }); } catch (e) { delete d[k]; }
    });
    lsSave('pdb_dirty', d);
    if (!items.length) return;
    remoteUpsert(items).then(function () {
      var d2 = lsLoad('pdb_dirty', {});
      items.forEach(function (it) { delete d2[it.key]; });
      lsSave('pdb_dirty', d2);
    }).catch(function () {});
  }
  /* Первый запуск: если облако пустое — выгрузить всё локальное */
  function initialUpload() {
    remoteGet(null).then(function (rows) {
      if (Array.isArray(rows) && rows.length) return;
      var items = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k.indexOf('pdb_') === 0) continue;
        var raw = localStorage.getItem(k);
        if (raw === null) continue;
        try { items.push({ key: k, value: JSON.parse(raw), updated_at: new Date().toISOString() }); } catch (e) {}
      }
      if (items.length) return remoteUpsert(items);
    }).catch(function () {});
  }
  if (ready) {
    pullLoop();
    initialUpload();
    setInterval(pullLoop, cfg.pullEvery);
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
      var btn = document.createElement('button');
      btn.className = 'btn btn-secondary btn-sm';
      btn.style.whiteSpace = 'nowrap';
      btn.textContent = '\u21c4 Сменить отделение';
      btn.title = 'Выйти и выбрать другое отделение';
      btn.onclick = function () { PDB.exitBranch(); location.href = 'index.html'; };
      ha.appendChild(btn);
    } catch (e) {}
  })();

  return {
    FEATURES: FEATURES,
    load: function (k, d) { return lsLoad(prefix(k), d); },
    save: function (k, v) {
      var pk = prefix(k);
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
    exitBranch: exitBranch
  };
})();
