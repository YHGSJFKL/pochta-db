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
  pullEvery: 1500, /* приход сообщений должен быть почти мгновенным: лёгкий GET ключей */
  pushDebounce: 400
};
(function () {
  /* Лечебная ссылка: ?apikey=...&url=... — восстанавливает повреждённый
     конфиг облака в localStorage и убирает параметры из адресной строки */
  try {
    var qs = new URLSearchParams(location.search), qk = qs.get('apikey'), qu = qs.get('url');
    if (qk && qu) {
      try { localStorage.setItem('pdb_config', JSON.stringify({ url: qu, key: qk })); } catch (eSet) {}
      try { location.replace(location.pathname); } catch (eRel) {}
    }
  } catch (eQ) {}
  var sc = null;
  try { sc = JSON.parse(localStorage.getItem('pdb_config') || 'null'); } catch (e) {}
  if (sc && sc.url && sc.key) { PDB_CONFIG.url = sc.url; PDB_CONFIG.key = sc.key; }
})();

/* Цифровая клавиатура с авто-переключением: у полей с inputmode="numeric"
   на мобильных открывается клавиатура с цифрами; если пользователь ввёл букву
   (например, код формы PDBALL-… или штрих-код с буквами), клавиатура сама
   переключается на обычную, а после очистки поля через 1,5 с возвращается. */
(function () {
  function touch(el) {
    if (el.getAttribute('inputmode') !== 'numeric') return;
    if (/[A-Za-zА-Яа-яЁё]/.test(el.value || '')) {
      el.setAttribute('inputmode', 'text');
      if (el._pdbNumT) clearTimeout(el._pdbNumT);
      el._pdbNumT = setTimeout(function () {
        if (!/[A-Za-zА-Яа-яЁё]/.test(el.value || '')) el.setAttribute('inputmode', 'numeric');
      }, 1500);
    }
  }
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t && t.tagName === 'INPUT') touch(t);
  }, true);
})();

var PDB = (function () {
  var cfg = PDB_CONFIG;
  var ready = !!(cfg.url && cfg.key);
  var BRANCH_KEY = 'pdb_branch';
  var INTERNAL = ['pdb_config', 'pdb_last_sync', 'pdb_dirty', 'pdb_branch', 'pdb_branches_bak'];
  var pullOk = false;
  var pullErr = null, pushErr = null;

  /* Разделы приложения: группы и страницы (используется index и admin) */
  var FEATURES = [
    { panel: 'Работа с РПО', items: [
      { id: 'form', title: 'Создать РПО' },
      { id: 'journal', title: 'Журнал РПО' },
      { id: 'rpo-receive', title: 'Приём входящей почты' },
      { id: 'rpo-send', title: 'Исходящая почта' }
    ]},
    { panel: 'ГИБДД', items: [
      { id: 'gibdd', title: 'ГИБДД' }
    ]},
    { panel: 'Продажа ТМЦ', items: [
      { id: 'sales-tmc', title: 'Продажа ТМЦ' },
      { id: 'accounting-tmc', title: 'Учёт ТМЦ' },
      { id: 'lottery', title: 'Лотереи' }
    ]},
    { panel: 'Доставка', items: [
      { id: 'postman-task', title: 'Задание почтальону' },
      { id: 'postman-delivery', title: 'Доставка отправлений' },
      { id: 'postmen', title: 'Почтальоны' }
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
  /* Выбор отделения живёт в sessionStorage (своя вкладка — своё отделение):
     иначе вкладки одного браузера мешают друг другу — вошёл в приёмку 192611,
     и вкладка ГИБДД «переехала» туда же и не могла отправить в 192611.
     Fallback на localStorage — для совместимости со старыми сессиями */
  function branch() {
    try {
      var v = sessionStorage.getItem(BRANCH_KEY);
      if (v === null) v = localStorage.getItem(BRANCH_KEY);
      return v || '';
    } catch (e) { return ''; }
  }
  function prefix(k) {
    if (k.indexOf('pdb_') === 0) return k;
    var b = branch();
    return b ? 'br' + b + '_' + k : k;
  }
  function branches() {
    var arr = lsLoad('pdb_branches', []);
    return (Array.isArray(arr) ? arr : []).filter(function (b) { return b && !b.deleted; });
  }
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
    if (isAdminBranch()) return true; /* администрация видит всё даже в чужом отделении */
    var info = branchInfo();
    return !!(info && info.features && info.features[f]);
  }
  /* Вход в отделение: запоминаем выбор и один раз переносим старые
     «безадресные» данные этого браузера в отделение */
  function enterBranch(idx) {
    var prev = '';
    try { prev = localStorage.getItem(BRANCH_KEY) || ''; } catch (e) {}
    try { sessionStorage.setItem(BRANCH_KEY, String(idx)); localStorage.setItem(BRANCH_KEY, String(idx)); } catch (e) {}
    if (prev && String(prev) !== String(idx)) {
      /* смена отделения: инкрементальный pull (lastSync) не увидит старые данные нового отделения,
         локально их нет — нужен полный GET, иначе в чужом отделении «как будто ничего нет» */
      lsRemove('pdb_last_sync');
      lastSync = 0;
    }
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
  function exitBranch() { try { sessionStorage.removeItem(BRANCH_KEY); localStorage.removeItem(BRANCH_KEY); } catch (e) {} }

  /* --- облако --- */
  function headers(extra) {
    var h = { 'apikey': cfg.key, 'Authorization': 'Bearer ' + cfg.key, 'Content-Type': 'application/json' };
    if (extra) for (var n in extra) h[n] = extra[n];
    return h;
  }
  /* fetch с таймаутом 20с: зависший из-за обрыва сети запрос не должен вечно держать pushBusy */
  function fetchT(u, opts) {
    try {
      var ac = new AbortController();
      setTimeout(function () { try { ac.abort(); } catch (eA) {} }, 20000);
      opts = opts || {}; opts.signal = ac.signal;
    } catch (eNoAC) {}
    return fetch(u, opts);
  }
  function remoteGet(since, extra) {
    var u = cfg.url + '/rest/v1/' + cfg.table + '?select=key,value,updated_at';
    if (since) u += '&updated_at=gt.' + encodeURIComponent(since);
    if (extra) u += extra;
    return fetchT(u, { headers: headers() }).then(function (r) {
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
    return fetchT(cfg.url + '/rest/v1/' + cfg.table, {
      method: 'POST',
      headers: headers({ 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(items)
    }).then(function (r) {
      if (r.ok) return;
      /* групповая запись не прошла — шлём по одной, так доходит всегда */
      var chain = Promise.resolve();
      items.forEach(function (it) {
        chain = chain.then(function () {
          return fetchT(cfg.url + '/rest/v1/' + cfg.table, {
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
      if (!l.length) return r.filter(function (x) { return x.deleted !== true; });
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
      var idf = null, ids = ['track', 'id', 'name', 'code', 'index', 'formId', 'key', 'bc', 'n'];
      for (var i = 0; i < ids.length; i++) {
        var f = ids[i];
        var okL = l.every(function (x) { return x && typeof x === 'object' && typeof x[f] === 'string' && x[f]; });
        var okR = r.every(function (x) { return x && typeof x === 'object' && typeof x[f] === 'string' && x[f]; });
        if (okL && okR) { idf = f; break; }
      }
      if (!idf) return localWins ? l : r;
      var map = {};
      r.forEach(function (x) { map[x[idf]] = x; });
      /* объединение двух копий одной записи: у tombstone (deleted:true) приоритет над живой копией
         без явного deleted — иначе удаления отделений/сообщений/товаров воскресают из облака.
         Явное deleted:false (воскрешение) побеждает tombstone */
      function joinRec(a, b) {
        var win = localWins ? a : b;
        var other = localWins ? b : a;
        var out = {}, kn;
        for (kn in win) out[kn] = win[kn];
        for (kn in other) if (!(kn in out)) out[kn] = other[kn];
        var aDel = a.deleted === true, bDel = b.deleted === true;
        var aRev = a.deleted === false, bRev = b.deleted === false;
        if (aDel && bDel) return null; /* удаление подтверждено обеими сторонами — запись вычищается */
        if (aDel || bDel) {
          if ((aDel && bRev) || (bDel && aRev)) delete out.deleted;
          else out.deleted = true;
        } else if (aRev || bRev) { delete out.deleted; }
        return out;
      }
      var res = [];
      l.forEach(function (x) {
        if (x[idf] in map) {
          var m = joinRec(x, map[x[idf]]);
          if (m) res.push(m);
        } else if (x.deleted !== true) {
          /* локальный tombstone без облачной копии — запись уже удалена везде, вычищаем */
          res.push(x);
        }
      });
      r.forEach(function (x) {
        var found = false;
        for (var j = 0; j < res.length; j++) if (res[j] && res[j][idf] === x[idf]) { found = true; break; }
        /* облачный tombstone без локальной копии не переносится — иначе tombstone-карусель */
        if (!found && x.deleted !== true) res.push(x);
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
      if (row.key === WSESSION_KEY) {
        remoteVal = pruneSessions(remoteVal);
      }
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
      var mv = null;
      try { mv = JSON.stringify(merged); } catch (e4) {}
      /* пишем только при реальном изменении: без этого каждый pull трогал все ключи —
         и страница перерисовывалась без причины (ощущение постоянных лагов) */
      if (mv !== null) {
        var lvStr = null;
        try { lvStr = JSON.stringify(lv); } catch (e5) {}
        if (lvStr !== mv) { try { localStorage.setItem(row.key, mv); } catch (e4) {} }
      }
      var sameAsRemote = mv === JSON.stringify(remoteVal);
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
      pullOk = true; pullErr = null;
      if (Array.isArray(rows)) {
        if (rows.length) applyRemote(rows);
        if (!lastSync) syncMissing(rows); /* при первом полном pull выгружаем данные, которых в облаке нет */
        enforceLive(); /* доступ могли изменить в админ-настройках на другом ПК — проверяем сразу */
      }
      lastSync = Date.now();
      lsSave('pdb_last_sync', lastSync);
    }).catch(function () { pullOk = false; pullErr = 'облако недоступно при загрузке'; });
  }
  /* немедленная доскачка свежих данных из облака — для приёма форм и отправлений на другом ПК */
  function pullNow() {
    if (!ready) return Promise.resolve(false);
    return remoteGet(lastSync ? new Date(lastSync - 5000).toISOString() : null).then(function (rows) {
      pullOk = true; pullErr = null;
      if (Array.isArray(rows)) {
        if (rows.length) applyRemote(rows);
        if (!lastSync) syncMissing(rows);
        enforceLive();
      }
      lastSync = Date.now();
      lsSave('pdb_last_sync', lastSync);
      return true;
    }).catch(function () { pullOk = false; pullErr = 'облако недоступно при доскачке'; return false; });
  }
  var pushTimer = null;
  function schedulePush() {
    if (pushTimer) return;
    pushTimer = setTimeout(function () { pushTimer = null; pushLoop(); }, cfg.pushDebounce);
  }
  var pushBusy = false;
  function pushLoop() {
    if (!ready || pushBusy) return;
    var d = lsLoad('pdb_dirty', {});
    var keys = Object.keys(d);
    if (!keys.length) return;
    /* ОПТИМИЗАЦИЯ: НЕ тянем всю таблицу облака — только dirty-ключи (in-фильтр).
       Полный GET (весь app_data) на слабых каналах занимал десятки секунд и тормозил
       каждую отправку; с фильтром push укладывается в доли секунды */
    pushBusy = true;
    var chunks = [];
    for (var ci = 0; ci < keys.length; ci += 40) chunks.push(keys.slice(ci, ci + 40));
    (function step(ix) {
      if (ix >= chunks.length) { pushBusy = false; return; }
      var chunk = chunks[ix];
      var q = '(' + chunk.map(function (k) { return '"' + k + '"'; }).join(',') + ')';
      remoteGet(null, '&key=in.' + encodeURIComponent(q)).then(function (rows) {
        var cloud = {};
        (Array.isArray(rows) ? rows : []).forEach(function (r) { if (r && r.key) cloud[r.key] = r.value; });
        var items = [];
        chunk.forEach(function (k) {
          var raw = localStorage.getItem(k);
          if (raw === null) { delete d[k]; return; }
          var val;
          try { val = JSON.parse(raw); } catch (e) { delete d[k]; return; }
          if (cloud[k] !== undefined && cloud[k] !== null) {
            /* защита от затирания: локальный пустой список/словарь НЕ перезаписывает
               непустые облачные данные — считаем облако главным, снимаем флаг */
            var empL = (Array.isArray(val) && !val.length) || (val && typeof val === 'object' && !Array.isArray(val) && !Object.keys(val).length);
            var rem = cloud[k];
            /* реестр активных сессий (окон): протухшие сессии (> 2 мин без отклика) вычищаются
               ЛЮБЫМ живым устройством, а пустой локальный словарь может затереть облако —
               иначе протухшие окна навсегда занимали бы номера */
            if (k === WSESSION_KEY) {
              val = pruneSessions(val);
              rem = pruneSessions(rem);
              try { localStorage.setItem(k, JSON.stringify(val)); } catch (ePr) {}
            }
            var empR = (Array.isArray(rem) && !rem.length) || (rem && typeof rem === 'object' && !Array.isArray(rem) && !Object.keys(rem).length);
            if (empL && !empR && k !== WSESSION_KEY) {
              /* исключение: облако содержит ТОЛЬКО tombstone-записи — это не данные,
                 разрешаем перезапись пустым значением, чтобы tombstone вычистились */
              var remOnlyTomb = Array.isArray(rem) && rem.length > 0 && rem.every(function (x) { return x && x.deleted === true; });
              if (!remOnlyTomb) { delete d[k]; return; }
            }
            try { val = mergeValues(val, rem, true); localStorage.setItem(k, JSON.stringify(val)); } catch (e2) {}
          }
          items.push({ key: k, value: val, updated_at: new Date().toISOString() });
        });
        try { lsSave('pdb_dirty', d); } catch (e3) {}
        if (!items.length) { step(ix + 1); return; }
        remoteUpsert(items).then(function () {
          var d2 = lsLoad('pdb_dirty', {});
          items.forEach(function (it) { delete d2[it.key]; });
          lsSave('pdb_dirty', d2);
          pushErr = null;
          step(ix + 1);
        }).catch(function () { pushBusy = false; pushErr = 'не удалось выгрузить изменения в облако'; });
      }).catch(function () {
        /* облако недоступно — не отправляем «вслепую», чтобы не затереть чужие данные; повторим позже */
        pushBusy = false; pushErr = 'облако недоступно при выгрузке';
      });
    })(0);
  }
  /* немедленная отправка без ожидания debounce — для критичных передач (формы, коробки) */
  function pushNow() {
    if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
    pushLoop();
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

  /* Доступы отделений редактируются только в админке: автодобавление всех разделов
     убрано — оно при каждом pull возвращало снятые галочки, из-за чего настройки
     доступов не сохранялись */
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

  /* --- «Окно №N»: номер выдаётся по количеству РЕАЛЬНО активных сессий (вкладок/устройств)
     в отделении. Сессия живёт на sessionStorage (перезагрузка сохраняет номер),
     повторяет «сердцебиение» каждые 40с; без отклика 2 минуты — окно освобождается.
     Протухшие сессии вычищаются любым живым устройством (pruneSessions) --- */
  function pruneSessions(val) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
    var now = Date.now();
    var out = {}, ch = false;
    for (var idx in val) {
      var mine = val[idx];
      if (!mine || typeof mine !== 'object' || Array.isArray(mine)) continue;
      var m2 = {};
      for (var sid in mine) {
        if (now - ((mine[sid] && mine[sid].ts) || 0) > 120000) { ch = true; continue; }
        m2[sid] = mine[sid];
      }
      if (Object.keys(m2).length) out[idx] = m2; else ch = true;
    }
    return out;
  }
  function saveSessions(all) {
    lsSave(WSESSION_KEY, all);
    if (ready) {
      var d = lsLoad('pdb_dirty', {});
      d[WSESSION_KEY] = 1;
      lsSave('pdb_dirty', d);
      schedulePush();
    }
  }
  function takeWindow(idx) {
    var now = Date.now();
    var all = lsLoad(WSESSION_KEY, {});
    if (!all || typeof all !== 'object' || Array.isArray(all)) all = {};
    var mine = all[idx] || {};
    for (var sid in mine) {
      if (now - ((mine[sid] && mine[sid].ts) || 0) > 120000) delete mine[sid];
    }
    if (mine[sessionMark]) {
      mine[sessionMark].ts = now;
      all[idx] = mine;
      saveSessions(all);
      return mine[sessionMark].n;
    }
    var used = {};
    for (var sid2 in mine) { used[parseInt(mine[sid2].n, 10)] = 1; }
    var n = 1;
    while (used[n]) n++;
    mine[sessionMark] = { n: n, ts: now };
    all[idx] = mine;
    saveSessions(all);
    return n;
  }
  function touchWindow(idx) {
    if (!idx) return;
    var all = lsLoad(WSESSION_KEY, {});
    if (!all || typeof all !== 'object' || Array.isArray(all)) all = {};
    var mine = all[idx] || {};
    if (mine[sessionMark]) {
      mine[sessionMark].ts = Date.now();
      all[idx] = mine;
      saveSessions(all);
    } else {
      takeWindow(idx);
    }
  }
  setInterval(function () {
    var b = branch();
    if (b) touchWindow(b);
  }, 40000);

  /* --- единые уникальные генераторы штрих-кодов и трек-номеров --- */
  function genCode() {
    var used = {};
    try {
      lsLoad(USED_KEY, []).forEach(function (c) { if (c) used[String(c)] = 1; });
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!/^br\d+_rpo_master_db$/.test(k)) continue;
        try {
          JSON.parse(localStorage.getItem(k) || '[]').forEach(function (r) { if (r && r.track) used[String(r.track)] = 1; });
        } catch (e2) {}
      }
    } catch (e) {}
    var code;
    do {
      code = '';
      for (var j = 0; j < 13; j++) code += Math.floor(Math.random() * 10);
      if (code.charAt(0) === '0') code = String(1 + Math.floor(Math.random() * 9)) + code.slice(1);
    } while (used[code]);
    used[code] = 1;
    var arr = Object.keys(used);
    lsSave(USED_KEY, arr);
    if (ready) {
      var d = lsLoad('pdb_dirty', {});
      d[USED_KEY] = 1;
      lsSave('pdb_dirty', d);
      schedulePush();
    }
    return code;
  }

  /* --- хеширование паролей (SHA-256) --- */
  function sha256(text) {
    if (window.crypto && window.crypto.subtle && window.crypto.subtle.digest && typeof TextEncoder !== 'undefined') {
      return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text))).then(function (buf) {
        return Array.prototype.map.call(new Uint8Array(buf), function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('');
      });
    }
    return Promise.resolve(String(text));
  }
  function adminAuth() { return lsLoad(ADMIN_AUTH_KEY, null); }
  function setAdminAuth(hash) {
    lsSave(ADMIN_AUTH_KEY, { hash: hash });
    if (ready) {
      var d = lsLoad('pdb_dirty', {});
      d[ADMIN_AUTH_KEY] = 1;
      lsSave('pdb_dirty', d);
      schedulePush();
    }
  }
  function checkAdmin(val) {
    return sha256(val).then(function (h) {
      var st = adminAuth();
      if (!st || !st.hash) return h === DEFAULT_ADMIN_HASH;
      return h === st.hash;
    });
  }
  function setAdminPassword(oldVal, newVal) {
    return sha256(oldVal).then(function (h) {
      var st = adminAuth();
      if (!st || !st.hash) st = { hash: DEFAULT_ADMIN_HASH };
      if (h !== st.hash) return false;
      return sha256(newVal).then(function (h2) { setAdminAuth(h2); return true; });
    });
  }

  var USED_KEY = 'pdb_used_codes';
  var WINDOW_KEY = 'pdb_window_seq';
  var WSESSION_KEY = 'pdb_window_sessions';
  var sessionMark = null;
  try {
    sessionMark = sessionStorage.getItem('pdb_window_sid');
    if (!sessionMark) {
      sessionMark = 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem('pdb_window_sid', sessionMark);
    }
  } catch (eSid) { sessionMark = 'S-fallback-' + (Math.random() * 1e9 | 0); }
  var ADMIN_AUTH_KEY = 'pdb_admin_auth';
  var DEFAULT_ADMIN_HASH = '91b4d142823f7d20c5f08df69122de43f35f057a988d9619f6d3138485c9a203';

  /* --- единый генератор штрих-кодов Code 128 (подмножество B): компактнее и читаемее Code 39,
   полосы рисуются SVG с тихой зоной 10 модулей и текстом под кодом --- */
  var C128_CODES = ['11011001100','11001101100','11001100110','10010011000','10010001100','10001001100','10011001000','10011000100','10001100100','11001001000','11001000100','11000100100','10110011100','10011011100','10011001110','10111001100','10011101100','10011100110','11001110010','11001011100','11001001110','11011100100','11001110100','11101101110','11101001100','11100101100','11100100110','11101100100','11100110100','11100110010','11011011000','11011000110','11000110110','10100011000','10001011000','10001000110','10110001000','10001101000','10001100010','11010001000','11000101000','11000100010','10110111000','10110001110','10001101110','10111011000','10111000110','10001110110','11101110110','11010001110','11000101110','11011101000','11011100010','11011101110','11101011000','11101000110','11100010110','11101101000','11101100010','11100011010','11101111010','11001000010','11110001010','10100110000','10100001100','10010110000','10010000110','10000101100','10000100110','10110010000','10110000100','10011010000','10011000010','10000110100','10000110010','11000010010','11001010000','11110111010','11000010100','10001111010','10100111100','10010111100','10010011110','10111100100','10011110100','10011110010','11110100100','11110010100','11110010010','11011011110','11011110110','11110110110','10101111000','10100011110','10001011110','10111101000','10111100010','11110101000','11110100010','10111011110','10111101110','11101011110','11110101110','11010000100','11010010000','11010011100'];
  var C128_STOP = '1100011101011';
  function barcodeSVG(text, opts) {
    opts = opts || {};
    var data = String(text === undefined || text === null ? '' : text).replace(/[^\x20-\x7e]/g, '');
    if (!data) return '';
    var codes = [104]; /* START B */
    for (var i = 0; i < data.length; i++) codes.push(data.charCodeAt(i) - 32);
    var sum = 104;
    for (var j = 1; j < codes.length; j++) sum += codes[j] * j;
    codes.push(sum % 103);
    codes.push(106); /* STOP */
    var bits = '';
    for (var c = 0; c < codes.length; c++) bits += (codes[c] === 106 ? C128_STOP : C128_CODES[codes[c]]);
    var mod = opts.module || (opts.narrow || 2), height = opts.height || 26,
        showText = opts.showText !== false, fontSize = opts.fontSize || 11, color = opts.color || '#000';
    var x = 10, bars = [];
    var run = 1;
    for (var k = 1; k <= bits.length; k++) {
      if (k < bits.length && bits.charAt(k) === bits.charAt(k - 1)) { run++; continue; }
      if (bits.charAt(k - 1) === '1') bars.push({ x: x, w: run });
      x += run;
      run = 1;
    }
    var inner = x + 10; /* полосы + тихая зона */
    var textH = showText ? fontSize + 4 : 0;
    var capH = opts.label === true ? 9 : 0; /* надпись «ПОЧТА ДБ» над штрих-кодом по умолчанию не печатается */
    var pad = 4, rx = 4; /* компактная карточка: рамка и скругления */
    var W = inner + pad * 2, H = pad + capH + height + textH + pad;
    var esc = data.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="max-width:100%;display:block;">'
      + '<rect x="0.6" y="0.6" width="' + (W - 1.2) + '" height="' + (H - 1.2) + '" rx="' + rx + '" fill="#fff" stroke="#d8dfe6" stroke-width="1.2"/>';
    if (capH) svg += '<text x="' + (W / 2) + '" y="' + (pad + 6.5) + '" text-anchor="middle" font-family="Arial, sans-serif" font-size="6" font-weight="700" letter-spacing="2.2" fill="#005bff" opacity=".85">ПОЧТА ДБ</text>';
    bars.forEach(function (b) { svg += '<rect x="' + (b.x + pad) + '" y="' + (pad + capH) + '" width="' + b.w + '" height="' + height + '" fill="' + color + '"/>'; });
    if (showText) svg += '<text x="' + (W / 2) + '" y="' + (pad + capH + height + fontSize + 1) + '" text-anchor="middle" font-family="monospace" font-size="' + fontSize + '" font-weight="700" letter-spacing="1.6" fill="#1a252f">' + esc + '</text>';
    return svg + '</svg>';
  }

  /* --- контроль доступа и шапка --- */
  function isAdminBranch() {
    try { if (sessionStorage.getItem('pdb_admin_view') === '1') return true; } catch (eSav) {}
    var b = branch();
    if (b === '192000') return true;
    var info = branchInfo();
    return !!(info && info.isAdmin);
  }
  /* живая реакция на смену доступа: вызывается и при загрузке, и после каждого pull —
     если доступ к текущей странице забрали в админ-настройках на другом ПК, страница
     сама уходит на главную в течение пары секунд */
  function enforceLive() {
    var feat = null;
    try { feat = document.body.getAttribute('data-feature'); } catch (e) {}
    if (!feat) return;
    var b = branch();
    if (!b) { location.replace('index.html'); return; }
    if (!hasFeature(feat)) {
      try { document.body.style.display = 'none'; } catch (e) {}
      try { location.replace('index.html'); } catch (eL) {}
    }
  }
  enforceLive();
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
  function msgsRaw() { return lsLoad(MSG_KEY, []); }
  function msgs() { return msgsRaw().filter(function (m) { return m && !m.deleted; }); }
  function sendMsg(from, to, text) {
    if (!text) return;
    var arr = msgsRaw();
    arr.push({ id: 'M' + Date.now() + '_' + Math.floor(Math.random() * 1000), from: from, to: to, text: String(text).slice(0, 2000), ts: Date.now() });
    lsSave(MSG_KEY, arr);
    if (!ready) return;
    var d = lsLoad('pdb_dirty', {}); d[MSG_KEY] = 1; lsSave('pdb_dirty', d);
    pushNow(); /* сообщение уходит в облако немедленно, без ожидания debounce */
  }
  /* прочитанные сообщения: список id (синхронизируется через облако — union копий).
     Прочитанное фиксируется по id — сообщение не «воскресает» при пересинхронизации */
  function readIds() {
    var v = lsLoad('pdb_msg_read', []);
    return Array.isArray(v) ? v : [];
  }
  function unreadFor(branchIdx) {
    var read = readIds();
    var adm = branchIdx === '192000' || isAdminBranch();
    return msgs().filter(function (m) {
      if (!m || m.deleted || m.from === branchIdx) return false;
      if (read.indexOf(m.id) >= 0) return false;
      return m.to === branchIdx || m.to === 'ALL' || (adm && m.to === 'admin');
    }).length;
  }
  function markSeen(ids) {
    if (!ids || !ids.length) return;
    var read = readIds();
    var added = 0;
    ids.forEach(function (id) { if (read.indexOf(id) < 0) { read.push(id); added++; } });
    if (!added) return;
    if (read.length > 500) read = read.slice(read.length - 500);
    lsSave('pdb_msg_read', read);
    if (!ready) return;
    var d = lsLoad('pdb_dirty', {}); d['pdb_msg_read'] = 1; lsSave('pdb_dirty', d);
    schedulePush();
  }
  function markRead(branchIdx) { /* совместимость: помечает прочитанными всё, что адресовано отделению */
    markSeen(msgs().filter(function (m) { return m && !m.deleted && m.from !== branchIdx && (m.to === branchIdx || m.to === 'ALL'); }).map(function (m) { return m.id; }));
  }
  function newSince(branchIdx, since) {
    return msgs().filter(function (m) { return m.from !== branchIdx && (m.to === branchIdx || m.to === 'ALL') && m.ts > since; });
  }
  /* удаление сообщения: помечаем tombstone — после слияния исчезнет у всех устройств */
  function deleteMsg(id) {
    var raw = msgsRaw();
    var m = null;
    for (var i = 0; i < raw.length; i++) if (raw[i] && raw[i].id === id) m = raw[i];
    if (!m) return false;
    m.deleted = true;
    lsSave(MSG_KEY, raw);
    if (!ready) return true;
    var d = lsLoad('pdb_dirty', {}); d[MSG_KEY] = 1; lsSave('pdb_dirty', d);
    schedulePush();
    return true;
  }
  /* удаление чужого ключа целиком (например, при удалении отделения) */
  function dropForeign(key) {
    try { localStorage.removeItem(key); } catch (e) { return false; }
    if (!ready) return true;
    var d = lsLoad('pdb_dirty', {}); d[key] = 1; lsSave('pdb_dirty', d);
    schedulePush();
    return true;
  }

  /* --- виджет сообщений: кнопка справа снизу + баннер сверху --- */
  (function msgWidget() {
    function tryStart() {
    try {
      var b = branch();
      if (!b) return false;
      var ov = document.getElementById('loginOverlay');
      if (ov && ov.classList && ov.classList.contains('open')) return false; /* на главной — ждём входа */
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
        + '.msg-banner{position:fixed;top:16px;right:16px;width:340px;max-width:92vw;background:#fff;color:#1a252f;padding:14px 18px;border-radius:12px;border-left:4px solid #005bff;box-shadow:0 10px 32px rgba(0,0,0,.18);z-index:2800;font-size:.95rem;cursor:pointer;opacity:0;transform:translateY(-12px);transition:opacity .35s,transform .35s;pointer-events:auto}'
        + '.msg-banner.show{opacity:1;transform:translateY(0)}'
        + '.msg-banner .mb-title{font-weight:700;margin-bottom:4px;font-size:.78rem;color:#005bff;text-transform:uppercase;letter-spacing:.4px}'
        + '.msg-banner .mb-text{line-height:1.4;word-break:break-word}'
        + '.msg-head select{padding:7px 9px;border:1px solid #d1d5db;border-radius:8px;font-family:inherit;font-size:.85rem;background:#fff;color:#1a252f;max-width:220px;margin:0 8px;font-weight:600}'
        + '.msg-del{position:absolute;top:4px;right:6px;background:none;border:none;color:rgba(255,255,255,.75);font-size:13px;cursor:pointer;padding:1px 4px;font-family:inherit;line-height:1}'
        + '.msg-bubble.them .msg-del{color:#9ca3af}'
        + '.msg-del:hover{color:#fecaca}'
        + '.msg-bubble{position:relative}';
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
      panel.innerHTML = '<div class="msg-head"><span>Сообщения</span><select class="msg-dest"></select><button class="msg-close" title="Закрыть">&times;</button></div>'
        + '<div class="msg-log"></div>'
        + '<div class="msg-input-row"><input type="text" maxlength="2000" placeholder="Текст сообщения\u2026"><button type="button">Отправить</button></div>';

      document.body.appendChild(fab);
      document.body.appendChild(panel);

      var log = panel.querySelector('.msg-log');
      var inp = panel.querySelector('.msg-input-row input');
      var sBtn = panel.querySelector('.msg-input-row button');
      var destSel = panel.querySelector('.msg-dest');
      var currentChat = 'admin';

      function fillDest() {
        var opts = '<option value="admin">Администрация</option>'
          + '<option value="ALL">Всем отделениям (лента)</option>';
        branches().forEach(function (x) {
          if (String(x.index) === b) return;
          opts += '<option value="' + esc(x.index) + '">Отделение ' + esc(x.index) + (x.name ? ' \u00b7 ' + esc(x.name) : '') + '</option>';
        });
        destSel.innerHTML = opts;
        var ok = false;
        for (var i = 0; i < destSel.options.length; i++) if (destSel.options[i].value === currentChat) ok = true;
        if (ok) destSel.value = currentChat; else currentChat = destSel.value;
      }
      destSel.addEventListener('change', function () { currentChat = destSel.value; render(); inp.focus(); });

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
      function pairFilter(m) {
        var adm = (b === '192000') || isAdminBranch();
        if (adm && currentChat === 'admin') return m.to === 'admin' && m.from !== b;
        if (currentChat === 'ALL') return m.to === 'ALL';
        return (m.from === b && m.to === currentChat) || (m.from === currentChat && m.to === b);
      }
      function render() {
        fillDest();
        var arr = msgs().filter(pairFilter).sort(function (x, y) { return x.ts - y.ts; });
        /* открытый чат = прочитанный: счётчик на значке показывается только для непрочитанного */
        markSeen(arr.filter(function (m) { return m && !m.deleted && m.from !== b; }).map(function (m) { return m.id; }));
        /* сигнатура списка: если не менялась — DOM не перестраиваем и не трогаем прокрутку,
           чтобы можно было спокойно листать историю чата */
        var sig = arr.map(function (m) { return (m && m.id ? m.id : '') + ':' + (m && m.deleted ? 1 : 0); }).join(',');
        var chatChanged = render._chat !== currentChat;
        if (!arr.length) {
          if (sig !== render._sig) log.innerHTML = '<div class="msg-empty">В этом чате сообщений нет.<br>Выберите адресата и напишите первым.</div>';
        } else {
          var admAdmin = ((b === '192000') || isAdminBranch()) && currentChat === 'admin';
          inp.disabled = !!admAdmin;
          inp.placeholder = admAdmin ? 'Ответьте, выбрав отделение в списке выше' : 'Текст сообщения\u2026';
          if (sig !== render._sig) {
            var html = '';
            arr.forEach(function (m) {
              var me = m.from === b;
              var who = me ? 'Вы \u00b7 отделение ' + b
                : (admAdmin ? 'Отделение ' + m.from
                : (currentChat === 'ALL' ? 'Администрация \u00b7 всем' : (m.from === 'admin' ? 'Администрация' : 'Отделение ' + m.from)));
              var del = me ? '<button class="msg-del" title="Удалить" data-id="' + esc(m.id) + '">&times;</button>' : '';
              html += '<div class="msg-bubble ' + (me ? 'me' : 'them') + '">'
                + del
                + '<div class="msg-who">' + esc(who) + '</div>'
                + esc(m.text)
                + '<span class="msg-time">' + timeStr(m.ts) + '</span></div>';
            });
            /* автопрокрутка вниз — только когда чат только что открыт/сменён или пользователь и так внизу:
             ранние версии тащили в конец при каждом опросе, мешая листать */
            var atBottom = (log.scrollHeight - log.scrollTop - log.clientHeight) < 80;
            log.innerHTML = html;
            if (chatChanged || !render._sig || atBottom) log.scrollTop = log.scrollHeight;
          }
        }
        render._sig = sig;
        render._chat = currentChat;
        updateBadge();
      }
      log.addEventListener('click', function (ev) {
        var t = ev.target;
        if (t && t.classList && t.classList.contains('msg-del')) {
          var id = t.getAttribute('data-id');
          if (id) { deleteMsg(id); render(); }
        }
      });
      function toggle() {
        panel.classList.toggle('open');
        if (panel.classList.contains('open')) {
          render();
          markRead(b);
          updateBadge();
          hideBanner();
          inp.focus();
        }
      }
      fab.addEventListener('click', toggle);
      panel.querySelector('.msg-close').addEventListener('click', function () { panel.classList.remove('open'); });
      function doSend() {
        if (((b === '192000') || isAdminBranch()) && currentChat === 'admin') return;
        var t = inp.value.trim();
        if (!t) return;
        sendMsg(b, currentChat, t);
        inp.value = '';
        render();
      }
      sBtn.addEventListener('click', doSend);
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSend(); });

      /* баннер новых сообщений: окошко справа сверху — один раз на сообщение, само пропадает;
         прочитанное (или открытое в чате) больше не показывается */
      var bannerShown = {};
      var bannerTimer = null;
      var banner = null;
      function showBanner(m) {
        try {
          if (!banner) {
            banner = document.createElement('div');
            banner.className = 'msg-banner';
            banner.addEventListener('click', function () { if (!panel.classList.contains('open')) toggle(); hideBanner(); });
            document.body.appendChild(banner);
          }
          var from = m.to === 'ALL' ? 'Администрация \u00b7 всем' : (m.from === 'admin' ? 'Администрация' : 'Отделение ' + m.from);
          banner.innerHTML = '<div class="mb-title">Новое сообщение \u00b7 ' + esc(from) + '</div><div class="mb-text">' + esc(m.text.length > 140 ? m.text.slice(0, 140) + '\u2026' : m.text) + '</div>';
          banner.classList.add('show');
          if (bannerTimer) clearTimeout(bannerTimer);
          bannerTimer = setTimeout(hideBanner, 5200);
        } catch (eB) {}
      }
      function hideBanner() {
        if (!banner) return;
        banner.classList.remove('show');
        if (bannerTimer) { clearTimeout(bannerTimer); bannerTimer = null; }
      }
      function poll() {
        updateBadge();
        if (panel.classList.contains('open')) { render(); hideBanner(); return; }
        var cand = msgs().filter(function (m) {
          return m && !m.deleted && m.from !== b
            && (m.to === b || m.to === 'ALL' || ((b === '192000') || isAdminBranch()) && m.to === 'admin')
            && readIds().indexOf(m.id) < 0 && !bannerShown[m.id];
        });
        if (cand.length) {
          var m = cand[cand.length - 1];
          bannerShown[m.id] = 1;
          showBanner(m);
        }
      }
      poll();
      setInterval(poll, 1200); /* непрочитанные/новые сообщения проверяем чаще */
      return true;
    } catch (e) { return false; }
    }
    tryStart();
    setInterval(tryStart, 1500);
  })();

  /* состояние облака: чип, заголовок вкладки и PDB.syncState берут отсюда.
     Раньше чип вызывал несуществующую syncState() и вечно висел пустым — теперь функция настоящая */
  function syncState() {
    return { ready: ready, pullOk: pullOk, branch: branch(),
      dirty: Object.keys(lsLoad('pdb_dirty', {})).length,
      pullErr: pullErr, pushErr: pushErr };
  }
  /* --- индикатор синхронизации: маленький чип в правом верхнем углу.
       Показывает состояние облака сразу, а не через неработающую приёмку --- */
  (function syncWidget() {
    function tryStart() {
      try {
        var b = branch();
        if (!b) return false;
        var ov = document.getElementById('loginOverlay');
        if (ov && ov.classList && ov.classList.contains('open')) return false;
        if (document.getElementById('syncChip')) return false;
        var CSS = ''
          + '.sync-chip{position:fixed;top:8px;right:12px;z-index:2400;font-size:.7rem;font-weight:700;padding:3px 10px;border-radius:999px;font-family:inherit;display:flex;gap:6px;align-items:center;pointer-events:none}'
          + '.sync-chip.ok{background:#ecfdf5;color:#065f46;border:1px solid #a7f3d0}'
          + '.sync-chip.warn{background:#fffbeb;color:#92400e;border:1px solid #fde68a}'
          + '.sync-chip.err{background:#fef2f2;color:#991b1b;border:1px solid #fecaca}'
          + '.sync-dot{width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.85}'
          + '@media print{.sync-chip{display:none!important}}';
        var st = document.createElement('style'); st.textContent = CSS;
        document.head.appendChild(st);
        var chip = document.createElement('div');
        chip.className = 'sync-chip'; chip.id = 'syncChip';
        chip.style.pointerEvents = 'auto'; chip.style.cursor = 'pointer'; chip.title = 'Нажми для диагностики облака';
        chip.innerHTML = '<span class="sync-dot"></span><span class="sync-txt"></span>';
        document.body.appendChild(chip);
        var txt = chip.querySelector('.sync-txt');
        chip.addEventListener('click', function () {
          var s = syncState();
          if (!s.ready) {
            if (window.confirm('Облако не настроено на этом устройстве (вероятно, в хранилище осталась повреждённая настройка).\n\nСбросить настройки облака и перезагрузить страницу?')) {
              try { localStorage.removeItem('pdb_config'); } catch (eCfg) {}
              try { window.location.reload(); } catch (eRel) {}
            }
            return;
          }
          if (s.dirty) {
            if (window.confirm('Не выгружено в облако: ' + s.dirty + ' ключ(ей).' + (s.pushErr ? ' Последняя ошибка: ' + s.pushErr : '') + '\n\nПопробовать отправить всё сейчас?')) {
              PDB.pushNow();
            }
            return;
          }
          if (s.pushErr || s.pullErr) {
            if (window.confirm('Последняя ошибка: ' + (s.pushErr || s.pullErr) + '\n\nПовторить обращение к облаку?')) {
              PDB.pullNow(); PDB.pushNow();
            }
          }
        });
        function refresh() {
          var s = syncState();
          if (!s.ready) { chip.className = 'sync-chip warn'; txt.textContent = 'Облако не настроено'; return; }
          if (s.pushErr) { chip.className = 'sync-chip err'; txt.textContent = 'Облако недоступно · не выгружено: ' + s.dirty; return; }
          if (s.pullErr) { chip.className = 'sync-chip err'; txt.textContent = 'Облако недоступно · данные не обновляются'; return; }
          if (!s.pullOk) { chip.className = 'sync-chip warn'; txt.textContent = 'Облако: первичная загрузка…'; return; }
          chip.className = 'sync-chip ok'; txt.textContent = 'Облако: синхронизировано';
        }
        refresh();
        setInterval(refresh, 2000);
        /* состояние облака дублируем в заголовок вкладки — видно всегда, даже из другой вкладки */
        function titleSync() { try { document.title = txt.textContent; } catch (eT) {} }
        titleSync();
        setInterval(titleSync, 2000);
        return true;
      } catch (eS) { return false; }
    }
    tryStart();
    setInterval(tryStart, 2000);
  })();

  /* --- Новогоднее оформление: только светящаяся гирлянда на верхней панели.
     Показывается с 15 ноября по 28/29 февраля, на печати отключается --- */
  function holidayActive() {
    try {
      var d = new Date(), m = d.getMonth();
      if (m === 10) return d.getDate() >= 15;
      if (m === 11 || m === 0 || m === 1) return true;
    } catch (e) {}
    return false;
  }
  (function holidayDecor() {
    function inject() {
      try {
        if (!holidayActive()) return;
        /* гирлянда только на главной странице */
        var isIndex = false;
        try {
          var pn = String(location.pathname || '');
          isIndex = pn.charAt(pn.length - 1) === '/' || pn.indexOf('index.html') >= 0;
        } catch (eP) { isIndex = true; }
        if (!isIndex) return;
        if (document.getElementById('pdbHoliday')) return;
        var CSS = ''
          + '#pdbHoliday{position:fixed;top:0;left:0;right:0;height:40px;z-index:1900;pointer-events:none}'
          + '#pdbHoliday .hg-gar{display:block;width:100%;height:40px}'
          + '#pdbHoliday .lamp{opacity:.95}'
          + '@media print{#pdbHoliday{display:none!important}}'
          + '@media (prefers-reduced-motion:reduce){#pdbHoliday .lamp{transition:none}}';
        var st = document.createElement('style');
        st.textContent = CSS;
        document.head.appendChild(st);
        /* гирлянда: нить строится из точек синусоиды, лампы ставятся на ТЕ ЖЕ точки — огоньки точно на нити */
        /* гирлянда: точки строятся по РЕАЛЬНОЙ ширине экрана — плотность и волны не сжимаются;
           лампы не мигают, а мягко светятся (drop-shadow в цвет лампы) */
        var W = 1200;
        try { if (window.innerWidth) W = Math.max(720, Math.min(1920, window.innerWidth)); } catch (eW) {}
        var NW = Math.round(W / 55);
        var pts = [];
        for (var i = 0; i <= NW; i++) {
          var yy = 5 + 11 * (0.5 - 0.5 * Math.cos(i / NW * Math.PI * 5));
          pts.push([i * W / NW, yy]);
        }
        var wire = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
        for (var w = 1; w < pts.length; w++) wire += ' L' + pts[w][0].toFixed(1) + ' ' + pts[w][1].toFixed(1);
        var colors = ['#005bff', '#f59e0b', '#ef4444', '#059669', '#8b5cf6'];
        var lamps = '';
        for (var li = 2; li < pts.length - 1; li += 2) {
          var p = pts[li];
          var c = colors[li % colors.length];
          lamps += '<g class="lamp" style="filter:drop-shadow(0 0 4px ' + c + '">'
            + '<line x1="' + p[0].toFixed(1) + '" y1="' + p[1].toFixed(1) + '" x2="' + p[0].toFixed(1) + '" y2="' + (p[1] + 3.2).toFixed(1) + '" stroke="#94a3b8" stroke-width="1.2"/>'
            + '<circle cx="' + p[0].toFixed(1) + '" cy="' + (p[1] + 7.8).toFixed(1) + '" r="4.2" fill="' + c + '"/>'
            + '<circle cx="' + (p[0] - 1.2).toFixed(1) + '" cy="' + (p[1] + 6.5).toFixed(1) + '" r="1.3" fill="#fff" opacity="0.85"/></g>';
        }
        var garland = '<svg class="hg-gar" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' 40" preserveAspectRatio="none">'
          + '<path d="' + wire + '" fill="none" stroke="#b6c0cb" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'
          + lamps + '</svg>';
        var box = document.createElement('div');
        box.id = 'pdbHoliday';
        /* только гирлянда со свечением — шары убраны по просьбе */
        box.innerHTML = garland;
        document.body.appendChild(box);
      } catch (e) {}
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inject);
    else inject();
  })();

  /* Запись в чужое хранилище (ключ целиком, например br192300_rpo_master_db):
     используется приёмом входящей почты для переноса отправлений между отделениями.
     Запись помечается dirty и уходит в облако — другие устройства увидят изменение */
  function saveForeign(pk, v) {
    try { localStorage.setItem(pk, JSON.stringify(v)); }
    catch (e) { alert('Не удалось сохранить данные (возможно, память браузера переполнена).'); return false; }
    if (ready) {
      var d = lsLoad('pdb_dirty', {}); d[pk] = 1; lsSave('pdb_dirty', d);
      pushNow(); /* критичные передачи (формы, коробки) — сразу в облако, без debounce */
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
    isAdminBranch: isAdminBranch,
    saveBranches: saveBranches,
    hasFeature: hasFeature,
    enterBranch: enterBranch,
    exitBranch: exitBranch,
    cloudConfigured: function () { return ready; },
    firstPullReady: function () { return pullOk || !ready; },
    pullNow: pullNow,
    saveForeign: saveForeign,
    dropForeign: dropForeign,
    sha256: sha256,
    adminAuth: adminAuth,
    setAdminAuth: setAdminAuth,
    checkAdmin: checkAdmin,
    setAdminPassword: setAdminPassword,
    DEFAULT_ADMIN_HASH: DEFAULT_ADMIN_HASH,
    genCode: genCode,
    takeWindow: takeWindow,
    touchWindow: touchWindow,
    pushNow: pushNow,
    syncState: syncState,
    barcodeSVG: barcodeSVG,
    C128_CODES: C128_CODES,
    deleteMsg: deleteMsg,
    msgs: function () { return lsLoad(MSG_KEY, []).filter(function (m) { return m && !m.deleted; }); },
    sendMsg: sendMsg,
    unreadFor: unreadFor,
    markRead: markRead,
    newSince: newSince
  };
})();
