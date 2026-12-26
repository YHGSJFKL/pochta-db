/* ============================================================
   Почта ДБ — общий облачный слой данных.
   Работает поверх localStorage: все страницы пишут сюда,
   а этот слой синхронизирует данные через Supabase.

   НАСТРОЙКА (один раз):
   1. Создай проект на supabase.com
   2. В SQL Editor выполни:
      create table if not exists app_data (
        key text primary key,
        value jsonb,
        updated_at timestamptz not null default now()
      );
      alter table app_data enable row level security;
      create policy "podb all" on app_data for all
        to anon using (true) with check (true);
   3. Settings → API: скопируй Project URL и anon public key
   4. Впиши их ниже в url и key (или задай localStorage-ключ
      pdb_config = {"url":"...","key":"..."} в консоли браузера)

   Без настроек приложение работает в локальном режиме,
   как раньше (данные только в этом браузере).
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

  function lsLoad(k, d) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; }
  }
  function lsSave(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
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
  /* Чужие изменения — в локальное зеркало, кроме ключей с несохранёнными правками */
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
      if (raw === null) return;
      try { items.push({ key: k, value: JSON.parse(raw), updated_at: new Date().toISOString() }); } catch (e) {}
    });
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
  return {
    load: function (k, d) { return lsLoad(k, d); },
    save: function (k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); }
      catch (e) { alert('Не удалось сохранить данные (возможно, память браузера переполнена).'); return; }
      if (!ready) return;
      var d = lsLoad('pdb_dirty', {}); d[k] = 1; lsSave('pdb_dirty', d);
      schedulePush();
    }
  };
})();
