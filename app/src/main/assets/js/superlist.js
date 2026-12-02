'use strict';
// JOX3 Verifier — Súper lista: junta los canales en vivo de hasta 4 cuentas en un solo M3U con lo mejor de cada una.

/* ═══════════════════════════ SÚPER LISTA ═══════════════════════════ */
// 1. Eliges hasta 4 cuentas y, de cada una, las categorías en vivo que quieres.
// 2. Se juntan los canales iguales entre cuentas (mismo reconocimiento que "Mejor señal").
// 3. Se prueba cada opción en segundo plano (Kotlin: SuperScan, una conexión por cuenta).
// 4. De cada canal quedan las 2 mejores opciones; lo que solo tiene una cuenta se suma si funciona;
//    lo que no funciona y las opciones peores se descartan. Sale un archivo M3U.
const SUP_MAX_ACCS = 4;
const SUP_OPTIONS = 2;
const SUP_SECONDS = { quick: 3.3, full: 7.5 };   // lo que tarda en promedio cada canal (para calcular el tiempo)
const SUP = { step: 'accs', cfg: null, cats: {}, plan: null, res: {}, cursor: 0, timer: null, status: null, building: false };

function supCfg() {
  if (!SUP.cfg) SUP.cfg = Object.assign({ accs: [], cats: {}, quick: true, name: 'Súper lista JOX3' }, store.get('jox3super', {}) || {});
  return SUP.cfg;
}
function supSaveCfg() { store.set('jox3super', SUP.cfg); }
function supNative() { return !!(window.NativeSuper && NativeSuper.status); }
function supStatus() { try { return JSON.parse(NativeSuper.status()); } catch { return null; } }
// ¿Hay una prueba corriendo en segundo plano? (la precarga de catálogos se pausa mientras tanto)
function supBusy() { if (!supNative()) return false; const st = supStatus(); return !!(st && st.running); }

async function openSuper() {
  if (!supNative()) { toast('La súper lista solo funciona en la app instalada', 'err'); return; }
  supCfg();
  showPage('page-super');
  // Si hay una súper lista en curso o terminada, se retoma ahí.
  SUP.plan = await idb.get('super:plan');
  if (SUP.plan) { supLoadResults(); supGo(supFinished() ? 'result' : 'scan'); }
  else supGo('accs');
}
function supGo(step) {
  SUP.step = step;
  supStopPolling();
  const body = $('super-body'); if (!body) return;
  body.scrollTop = 0;
  ({ accs: renderSupAccs, cats: renderSupCats, plan: renderSupPlan, scan: renderSupScan, result: renderSupResult })[step]();
  if (step === 'scan') supStartPolling();
}
function supSteps(n) {
  const names = ['Cuentas', 'Categorías', 'Revisar', 'Probar', 'Resultado'];
  return `<div class="sup-steps">${names.map((t, i) => `<span class="${i + 1 < n ? 'done' : i + 1 === n ? 'on' : ''}">${i + 1}. ${t}</span>`).join('')}</div>`;
}

/* ─── 1. Cuentas ─── */
function renderSupAccs() {
  const cfg = supCfg(), accs = usableAccounts();
  cfg.accs = cfg.accs.filter(id => accs.some(a => a.id === id));
  if (accs.length < 1) { $('super-body').innerHTML = emptyState('acc', 'No hay cuentas activas', 'Agrega y verifica tus cuentas para armar la súper lista.'); return; }
  const full = cfg.accs.length >= SUP_MAX_ACCS;
  $('super-body').innerHTML = supSteps(1) + `
    <p class="sig-lead">Elige hasta <b>${SUP_MAX_ACCS} cuentas</b>. Los canales que se repiten se comparan y queda lo mejor; lo que solo tiene una cuenta también entra si funciona. Solo canales en vivo.</p>
    ${accs.map(a => {
      const on = cfg.accs.includes(a.id), pos = cfg.accs.indexOf(a.id) + 1;
      return `<label class="ch sig-pick${!on && full ? ' off' : ''}">
        <input type="checkbox" ${on ? 'checked' : ''} ${!on && full ? 'disabled' : ''} onchange="supToggleAcc(${jsArg(a.id)},this.checked)">
        <span class="n"><b>${esc(serverName(a))} · ${esc(a.username)}</b><small>${esc(hostLabel(a.host))} · ${esc(accDaysLabel(a, true))}${a.catCount?.live ? ` · ${fmtNum(a.catCount.live)} categorías` : ''}</small></span>
        ${on ? `<span class="sup-pos" title="Prioridad">${pos}</span>` : ''}
      </label>`;
    }).join('')}
    <p class="hint" style="margin:10px 2px">El número es la prioridad: los nombres de categoría de la súper lista se toman de la primera cuenta que tenga el canal.</p>
    <div class="sig-foot"><button class="btn primary block" ${cfg.accs.length ? '' : 'disabled'} onclick="supGo('cats')">${cfg.accs.length ? `Siguiente: categorías de ${cfg.accs.length} ${cfg.accs.length === 1 ? 'cuenta' : 'cuentas'}` : 'Elige al menos una cuenta'}</button></div>`;
}
function supToggleAcc(id, on) {
  const cfg = supCfg();
  cfg.accs = cfg.accs.filter(x => x !== id);
  if (on && cfg.accs.length < SUP_MAX_ACCS) cfg.accs.push(id);
  supSaveCfg(); renderSupAccs();
}

/* ─── 2. Categorías de cada cuenta ─── */
async function supLiveCats(acc) {
  if (acc.id === S.activeId && S.session && allCatsOf('live').length) return allCatsOf('live');
  const c = await idb.get(`cats:${acc.id}`);
  if (c && c.cats && Array.isArray(c.cats.live) && c.cats.live.length) return c.cats.live;
  const d = await apiGet(`${apiUrlOf(acc)}&action=get_live_categories`, 30000, { noBrake: true });
  return Array.isArray(d) ? d : [];
}
async function renderSupCats() {
  const cfg = supCfg(), body = $('super-body');
  const accs = cfg.accs.map(accountById).filter(Boolean);
  body.innerHTML = supSteps(2) + loadingHtml('Cargando categorías…');
  for (const a of accs) {
    if (SUP.cats[a.id]) continue;
    try {
      let cats = await supLiveCats(a);
      if (parentalLocked()) cats = cats.filter(c => !catBlocked('live', c, a.id));
      SUP.cats[a.id] = cats;
    } catch (e) { SUP.cats[a.id] = { error: e.message }; }
    if (SUP.step !== 'cats') return;
  }
  const n = supSelectedCount();
  body.innerHTML = supSteps(2) + `
    <p class="sig-lead">Marca las categorías que ves. Solo esas se prueban, así la súper lista sale en minutos y no en horas.</p>
    <div class="sup-bulk">
      <input class="input" id="sup-bulk-q" placeholder="Ej.: colombia, deportes, latino" autocomplete="off" onkeydown="if(event.key==='Enter')supBulk(true)">
      <div class="sup-bulk-b"><button class="btn sm primary" onclick="supBulk(true)">${icon('check')}Marcar</button><button class="btn sm" onclick="supBulk(false)">${icon('close')}Quitar</button></div>
      <small class="hint">Marca o quita en todas las cuentas las categorías que contengan esas palabras (separa con comas).</small>
    </div>
    ${accs.map(a => supCatsBlock(a)).join('')}
    <div class="sig-foot sup-foot2">
      <button class="btn" onclick="supGo('accs')">${icon('back')}Cuentas</button>
      <button class="btn primary" id="sup-cats-next" ${n ? '' : 'disabled'} onclick="supGo('plan')">${n ? `Siguiente: ${n} ${n === 1 ? 'categoría' : 'categorías'}` : 'Marca alguna categoría'}</button>
    </div>`;
}
function supCatsBlock(a) {
  const cats = SUP.cats[a.id] || [];
  const head = `<b>${esc(serverName(a))} · ${esc(a.username)}</b>`;
  if (!Array.isArray(cats)) return `<div class="sup-acc"><div class="sup-acc-h">${head}</div><p class="hint" style="color:var(--off)">No se pudieron cargar: ${esc(cats.error || '')}</p></div>`;
  const sel = new Set((supCfg().cats[a.id] || []).map(String));
  return `<details class="sup-acc" ${sel.size ? '' : 'open'}>
    <summary class="sup-acc-h">${head}<small id="sup-cnt-${esc(a.id)}">${sel.size} de ${cats.length}</small>${icon('down', 'chev')}</summary>
    <div class="sup-acc-tools">
      <input class="input sm" placeholder="Buscar categoría" oninput="supFilterCats(this, ${jsArg(a.id)})">
      <button class="btn sm" onclick="supAllCats(${jsArg(a.id)},true)">Todas</button><button class="btn sm" onclick="supAllCats(${jsArg(a.id)},false)">Ninguna</button>
    </div>
    <div class="sup-cats" id="sup-cats-${esc(a.id)}">${cats.map(c => `<label class="sup-cat" data-n="${esc(normTxt(c.category_name || ''))}"><input type="checkbox" ${sel.has(String(c.category_id)) ? 'checked' : ''} onchange="supToggleCat(${jsArg(a.id)},${jsArg(String(c.category_id))},this.checked)"><span>${esc(c.category_name || 'Sin nombre')}</span></label>`).join('')}</div>
  </details>`;
}
function supSelectedCount() { const cfg = supCfg(); return cfg.accs.reduce((n, id) => n + (cfg.cats[id] || []).length, 0); }
function supSetCats(accId, ids) {
  const cfg = supCfg(); cfg.cats[accId] = [...new Set(ids.map(String))]; supSaveCfg();
  const cnt = $(`sup-cnt-${accId}`); if (cnt) cnt.textContent = `${cfg.cats[accId].length} de ${(SUP.cats[accId] || []).length}`;
  const n = supSelectedCount(), b = $('sup-cats-next');
  if (b) { b.disabled = !n; b.textContent = n ? `Siguiente: ${n} ${n === 1 ? 'categoría' : 'categorías'}` : 'Marca alguna categoría'; }
}
function supToggleCat(accId, catId, on) {
  const cur = (supCfg().cats[accId] || []).filter(x => x !== catId);
  if (on) cur.push(catId);
  supSetCats(accId, cur);
}
function supAllCats(accId, on) {
  const cats = SUP.cats[accId] || [];
  supSetCats(accId, on ? cats.map(c => c.category_id) : []);
  document.querySelectorAll(`#sup-cats-${CSS.escape(accId)} input`).forEach(i => { i.checked = on; });
}
function supFilterCats(inp, accId) {
  const q = normTxt(inp.value.trim());
  document.querySelectorAll(`#sup-cats-${CSS.escape(accId)} .sup-cat`).forEach(l => { l.style.display = !q || l.dataset.n.includes(q) ? '' : 'none'; });
}
// "colombia, deportes" → marca (o quita) en todas las cuentas las categorías que lo contengan.
function supBulk(on) {
  const words = ($('sup-bulk-q').value || '').split(',').map(w => normTxt(w.trim())).filter(Boolean);
  if (!words.length) { toast('Escribe una palabra, p. ej. colombia'); return; }
  let changed = 0;
  for (const id of supCfg().accs) {
    const cats = SUP.cats[id]; if (!Array.isArray(cats)) continue;
    const hit = cats.filter(c => words.some(w => normTxt(c.category_name || '').includes(w))).map(c => String(c.category_id));
    const cur = new Set((supCfg().cats[id] || []).map(String));
    hit.forEach(h => { if (on ? !cur.has(h) : cur.has(h)) changed++; on ? cur.add(h) : cur.delete(h); });
    supSetCats(id, [...cur]);
  }
  toast(changed ? `${on ? 'Marcadas' : 'Quitadas'} ${changed} categorías` : 'Ninguna categoría coincide');
  renderSupCats();
}

/* ─── 3. Revisar: bajar los canales y juntar los iguales ─── */
async function renderSupPlan() {
  const cfg = supCfg(), body = $('super-body');
  const accs = cfg.accs.map(accountById).filter(Boolean);
  SUP.building = true;
  const entries = [], seen = new Set(), errors = [];
  for (let n = 0; n < accs.length; n++) {
    const a = accs[n];
    body.innerHTML = supSteps(3) + loadingHtml(`Bajando canales de ${serverName(a)} (${n + 1} de ${accs.length})…`);
    try {
      const sel = new Set((cfg.cats[a.id] || []).map(String));
      if (!sel.size) continue;
      const cats = Array.isArray(SUP.cats[a.id]) ? SUP.cats[a.id] : [];
      const catName = new Map(cats.map(c => [String(c.category_id), c.category_name || '']));
      if (parentalLocked()) await loadAccCats(a.id);
      const all = filterAllowed('live', await getListFor(a, 'live'), a.id);
      const sess = sessionFor(a.id);
      for (const ch of all) {
        if (!sel.has(String(ch.category_id))) continue;
        const url = streamUrl('live', ch, sess);
        if (seen.has(url)) continue; seen.add(url);
        const name = itemName(ch);
        entries.push({ a: n, acc: a.id, sid: String(ch.stream_id), name, key: sigKey(name) || normTxt(name), cat: catName.get(String(ch.category_id)) || 'Otros', logo: ch.stream_icon || '', epg: ch.epg_channel_id || '', url });
      }
    } catch (e) { errors.push(`${serverName(a)}: ${e.message}`); }
    if (SUP.step !== 'plan') { SUP.building = false; return; }
  }
  SUP.building = false;
  SUP.draft = { entries, accs: accs.map(a => ({ id: a.id, label: `${serverName(a)} · ${a.username}` })), errors };
  const groups = new Map(); entries.forEach(e => groups.set(e.key, (groups.get(e.key) || 0) + 1));
  const shared = [...groups.values()].filter(v => v > 1).length;
  const perAcc = accs.map((a, i) => entries.filter(e => e.a === i).length);
  let metered = false; try { metered = !!(NativeSignal.isMetered && NativeSignal.isMetered()); } catch { }
  const errs = errors.length ? `<div class="hint" style="color:var(--warn);margin:10px 0">No se pudo leer: ${esc(errors.join(' · '))}</div>` : '';
  if (!entries.length) { body.innerHTML = supSteps(3) + emptyState('search', 'No hay canales en esas categorías', 'Vuelve y marca otras categorías.') + errs + `<div class="list-actions" style="justify-content:center"><button class="btn" onclick="supGo('cats')">${icon('back')}Categorías</button></div>`; return; }
  body.innerHTML = supSteps(3) + `
    <div class="sup-stats">
      <div><b>${fmtNum(groups.size)}</b><small>canales distintos</small></div>
      <div><b>${fmtNum(entries.length)}</b><small>opciones a probar</small></div>
      <div><b>${fmtNum(shared)}</b><small>están en varias cuentas</small></div>
    </div>
    ${accs.map((a, i) => `<div class="sup-accline"><span>${esc(serverName(a))} · ${esc(a.username)}</span><b>${fmtNum(perAcc[i])}</b></div>`).join('')}
    <h3 class="srv-type">Tipo de prueba</h3>
    <div class="sup-modes">
      <button class="sup-mode${cfg.quick ? ' on' : ''}" onclick="supMode(true)"><b>Rápida</b><small>≈3 s por canal · ${supEta(perAcc, true)}</small></button>
      <button class="sup-mode${!cfg.quick ? ' on' : ''}" onclick="supMode(false)"><b>Completa</b><small>≈8 s por canal · ${supEta(perAcc, false)}</small></button>
    </div>
    <div class="field" style="margin-top:14px"><label>Nombre del archivo</label><input class="input" id="sup-name" value="${esc(cfg.name)}" maxlength="60" oninput="supCfg().name=this.value;supSaveCfg()"></div>
    <div class="hint sup-warn">${icon('info')}<span>Mientras prueba, cada cuenta queda ocupada (casi todas permiten una conexión): no la uses para ver TV en ese rato. Puedes salir de la app o apagar la pantalla; sigue sola y te avisa al terminar.${metered ? ' <b>Estás con datos móviles: mejor usa wifi.</b>' : ''}</span></div>
    ${errs}
    <div class="sig-foot sup-foot2">
      <button class="btn" onclick="supGo('cats')">${icon('back')}Categorías</button>
      <button class="btn primary" onclick="supStart()">${icon('play')}Empezar</button>
    </div>`;
}
// Las cuentas van en paralelo: manda la que más canales tiene.
function supEta(perAcc, quick) {
  const s = Math.max(...perAcc, 0) * (quick ? SUP_SECONDS.quick : SUP_SECONDS.full);
  if (s < 90) return `${Math.max(1, Math.round(s))} s`;
  if (s < 5400) return `~${Math.round(s / 60)} min`;
  return `~${(s / 3600).toLocaleString('es-CO', { maximumFractionDigits: 1 })} h`;
}
function supMode(quick) { supCfg().quick = quick; supSaveCfg(); document.querySelectorAll('.sup-mode').forEach((b, i) => b.classList.toggle('on', (i === 0) === quick)); }

async function supStart() {
  const d = SUP.draft; if (!d || !d.entries.length) return;
  const cfg = supCfg();
  const plan = { id: 'sp' + Date.now(), created: Date.now(), name: (cfg.name || 'Súper lista JOX3').trim(), quick: cfg.quick !== false, accs: d.accs, entries: d.entries };
  try { if (window.NativeApp && NativeApp.requestNotifications) NativeApp.requestNotifications(); } catch { }
  const r = supLaunch(plan);
  if (r === 'busy') { toast('Ya hay una súper lista probándose', 'err'); return; }
  if (r) { toast('No se pudo empezar: ' + r, 'err'); return; }
  await idb.set('super:plan', plan);
  SUP.plan = plan; SUP.res = {}; SUP.cursor = 0; SUP.draft = null;
  try { stopChecks(); } catch { }
  supGo('scan');
}
function supLaunch(plan) {
  return NativeSuper.start(JSON.stringify({ id: plan.id, quick: plan.quick, accounts: plan.accs.length, items: plan.entries.map(e => [e.a, e.url]) }));
}

/* ─── 4. Probar (en segundo plano) ─── */
function supLoadResults() {
  SUP.res = {}; SUP.cursor = 0;
  const st = supStatus();
  if (st && st.id === SUP.plan.id) { supPull(); return; }
  // La app se cerró del todo: lo probado sigue guardado en disco.
  try { JSON.parse(NativeSuper.saved(SUP.plan.id)).forEach(([i, r]) => { SUP.res[i] = r; }); } catch { }
}
function supPull() {
  try {
    const arr = JSON.parse(NativeSuper.results(SUP.cursor));
    arr.forEach(([i, r]) => { SUP.res[i] = r; });
    SUP.cursor += arr.length;
  } catch { }
}
function supDoneCount() { return Object.keys(SUP.res).length; }
function supFinished() { return !!SUP.plan && supDoneCount() >= SUP.plan.entries.length; }
function supStartPolling() {
  supStopPolling();
  SUP.timer = setInterval(() => {
    if (document.hidden || SUP.step !== 'scan') return;
    const st = supStatus();
    if (st && st.id === SUP.plan.id) supPull();
    SUP.status = st;
    if (supFinished() && !(st && st.running)) { toast('Súper lista lista', 'ok'); supGo('result'); return; }
    renderSupScan();
  }, 1500);
}
function supStopPolling() { if (SUP.timer) clearInterval(SUP.timer); SUP.timer = null; }
function renderSupScan() {
  const p = SUP.plan, body = $('super-body'); if (!p || !body) return;
  const st = SUP.status || supStatus();
  const mine = st && st.id === p.id;
  const running = !!(mine && st.running);
  const total = p.entries.length, done = supDoneCount();
  const ok = Object.values(SUP.res).filter(r => r && r.ok).length;
  const left = total - done;
  // Tiempo que falta: por cuenta (van en paralelo), con la velocidad real si ya hay datos.
  const perAccLeft = p.accs.map((_, i) => p.entries.filter((e, k) => e.a === i && !SUP.res[k]).length);
  const eta = supEta(perAccLeft, p.quick);
  body.innerHTML = supSteps(4) + `
    <div class="sig-prog${running ? '' : ' done'}">
      <div class="sig-prog-t">${running ? '<span class="spinner"></span>' : icon('pause')}<span>${running ? 'Probando canales…' : left ? 'En pausa' : 'Prueba terminada'}<small>${fmtNum(done)} de ${fmtNum(total)} · ${fmtNum(ok)} con señal${left ? ` · faltan ${eta}` : ''}</small></span></div>
      <div class="sig-bar"><i style="width:${Math.round(done / Math.max(total, 1) * 100)}%"></i></div>
      ${p.accs.map((a, i) => {
        const t = p.entries.filter(e => e.a === i).length, dn = t - perAccLeft[i];
        return `<div class="sup-accbar"><span>${esc(a.label)}</span><small>${fmtNum(dn)} / ${fmtNum(t)}</small><div class="sig-bar"><i style="width:${Math.round(dn / Math.max(t, 1) * 100)}%"></i></div></div>`;
      }).join('')}
      <div class="sig-actions">
        ${running ? `<button class="btn sm" onclick="supStop()">${icon('pause')}Pausar</button>`
          : left ? `<button class="btn sm primary" onclick="supResume()">${icon('play')}Continuar</button>` : ''}
        ${done && left ? `<button class="btn sm" onclick="supGo('result')">${icon('check')}Armar con lo probado</button>` : ''}
        <button class="btn sm danger" onclick="supDiscard()">${icon('trash')}Descartar</button>
      </div>
    </div>
    <p class="hint" style="margin:12px 2px">${running ? 'Puedes salir de la app o apagar la pantalla: la prueba sigue y te avisa al terminar.' : 'Al continuar se salta lo que ya se probó.'}</p>`;
}
function supStop() { try { NativeSuper.stop(); } catch { } setTimeout(() => { SUP.status = supStatus(); renderSupScan(); }, 600); }
function supResume() {
  const r = supLaunch(SUP.plan);
  if (r === 'busy') { toast('Ya hay una prueba corriendo'); return; }
  if (r) { toast('No se pudo continuar: ' + r, 'err'); return; }
  SUP.cursor = 0; SUP.res = {};
  supPull();
  supGo('scan');
}
function supDiscard(sure) {
  if (!sure) { askConfirm('Descartar súper lista', 'Se borra lo probado. Las cuentas y categorías elegidas se conservan.', 'Descartar', () => supDiscard(true)); return; }
  try { NativeSuper.stop(); } catch { }
  setTimeout(() => { try { NativeSuper.discard(); } catch { } }, 800);
  idb.set('super:plan', null);
  SUP.plan = null; SUP.res = {}; SUP.cursor = 0;
  supGo('accs');
}

/* ─── 5. Resultado ─── */
// De cada canal: las 2 opciones con mejor puntaje. Categoría, logo y guía: de la cuenta con más prioridad que lo tenga.
function supCompute() {
  const p = SUP.plan, groups = new Map();
  p.entries.forEach((e, i) => { if (!groups.has(e.key)) groups.set(e.key, []); groups.get(e.key).push(i); });
  const out = []; let dead = 0, pending = 0, worse = 0;
  for (const [key, idxs] of groups) {
    const ok = idxs.filter(i => SUP.res[i] && SUP.res[i].ok)
      .map(i => ({ i, e: p.entries[i], r: SUP.res[i], score: sigScore(SUP.res[i]) }))
      .sort((x, y) => y.score - x.score || (x.r.startMs || 0) - (y.r.startMs || 0));
    if (!ok.length) { if (idxs.some(i => !SUP.res[i])) pending++; else dead++; continue; }
    const byPrio = idxs.map(i => p.entries[i]).sort((x, y) => x.a - y.a);
    const first = byPrio[0];
    out.push({
      key, name: cleanTitle(first.name), cat: first.cat,
      logo: (byPrio.find(e => e.logo) || {}).logo || '', epg: (byPrio.find(e => e.epg) || {}).epg || '',
      opts: ok.slice(0, SUP_OPTIONS), found: idxs.length,
    });
    worse += Math.max(0, ok.length - SUP_OPTIONS);
  }
  out.sort((x, y) => x.cat.localeCompare(y.cat, 'es') || x.name.localeCompare(y.name, 'es'));
  return { list: out, dead, pending, worse, failed: Object.values(SUP.res).filter(r => r && !r.ok).length };
}
function renderSupResult() {
  const p = SUP.plan, body = $('super-body'); if (!p) { supGo('accs'); return; }
  const R = SUP.result = supCompute();
  const backup = R.list.filter(c => c.opts.length > 1).length;
  const cats = [...new Set(R.list.map(c => c.cat))];
  const tg = getTg();
  body.innerHTML = supSteps(5) + `
    <div class="sup-stats">
      <div><b>${fmtNum(R.list.length)}</b><small>canales en la súper lista</small></div>
      <div><b>${fmtNum(backup)}</b><small>con opción de respaldo</small></div>
      <div><b>${fmtNum(R.list.length - backup)}</b><small>con una sola opción</small></div>
    </div>
    <div class="sup-accline"><span>Canales descartados (ninguna opción funcionó)</span><b>${fmtNum(R.dead)}</b></div>
    <div class="sup-accline"><span>Opciones peores descartadas</span><b>${fmtNum(R.worse)}</b></div>
    <div class="sup-accline"><span>Opciones sin señal</span><b>${fmtNum(R.failed)}</b></div>
    ${R.pending ? `<div class="sup-accline" style="color:var(--warn)"><span>Canales sin probar todavía</span><b>${fmtNum(R.pending)}</b></div>` : ''}
    <div class="list-actions sup-out">
      <button class="btn primary" onclick="supSaveM3U()">${icon('save')}Guardar M3U</button>
      ${tg.token && tg.chatId ? `<button class="btn" onclick="supSendTg()">${icon('send')}Telegram</button>` : ''}
      ${R.pending ? `<button class="btn" onclick="supResume()">${icon('play')}Probar lo que falta</button>` : ''}
    </div>
    <div class="list-actions" style="margin-top:0">
      <button class="btn sm" onclick="supRetest()">${icon('refresh')}Probar todo de nuevo</button>
      <button class="btn sm" onclick="supGo('cats')">Cambiar categorías</button>
      <button class="btn sm danger" onclick="supDiscard()">${icon('trash')}Descartar</button>
    </div>
    <p class="hint" style="margin:10px 2px">Probado ${esc(sigAgo(p.created))}. Cada enlace lleva el usuario y la contraseña de su cuenta: si una cuenta vence, sus canales dejan de funcionar y conviene armarla de nuevo.</p>
    ${cats.map((c, ci) => {
      const rows = R.list.filter(x => x.cat === c);
      return `<details class="sup-cat-out"${ci === 0 ? ' open' : ''}><summary>${esc(c)} <small>${rows.length}</small>${icon('down', 'chev')}</summary>
        ${rows.map(x => supResultRow(x, R.list.indexOf(x))).join('')}</details>`;
    }).join('')}`;
}
function supResultRow(x, idx) {
  const p = SUP.plan;
  return `<div class="ch sup-row" onclick="supPlay(${idx})">
    ${logoHtml(x.name, x.logo)}
    <span class="n"><b>${esc(x.name)}</b>${x.opts.map((o, k) => `<small class="sup-opt ${sigLevel(o.score).cls}"><em>${k + 1}</em>${esc(p.accs[o.e.a].label)} · ${o.score}</small>`).join('')}${x.found > x.opts.length ? `<small>${x.found} opciones encontradas</small>` : ''}</span>
  </div>`;
}
function supPlay(idx) {
  const x = SUP.result && SUP.result.list[idx]; if (!x) return;
  nativePlay(x.opts.map((o, k) => ({
    name: `${x.name}${k ? ` (${k + 1})` : ''} · ${SUP.plan.accs[o.e.a].label.split(' · ')[0]}`, url: o.e.url, streamId: o.e.sid, isLive: true,
    poster: x.logo, epgId: x.epg, apiUrl: (sessionFor(o.e.acc) || {}).apiUrl || '',
  })), 0, SUP.plan.name);
}
function supM3U() {
  const R = SUP.result || supCompute(), q = v => String(v || '').replace(/"/g, "'");
  let c = `#EXTM3U\n# ${SUP.plan.name} · JOX3 Verifier · ${new Date(SUP.plan.created).toLocaleString('es-CO')}\n`;
  for (const x of R.list) {
    x.opts.forEach((o, k) => {
      const name = k ? `${x.name} (${k + 1})` : x.name;
      c += `#EXTINF:-1 tvg-id="${q(x.epg)}" tvg-name="${q(x.name)}" tvg-logo="${q(x.logo)}" group-title="${q(x.cat)}",${name}\n${o.e.url}\n`;
    });
  }
  return c;
}
function supFileName() {
  const base = (SUP.plan.name || 'Súper lista JOX3').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'SuperLista';
  return `${base}_${new Date().toISOString().slice(0, 10)}.m3u`;
}
function supSaveM3U() {
  const R = SUP.result || supCompute();
  if (!R.list.length) { toast('No hay canales con señal para guardar', 'err'); return; }
  if (window.NativeFiles && NativeFiles.saveTextFile) { NativeFiles.saveTextFile(supM3U(), supFileName()); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([supM3U()], { type: 'audio/x-mpegurl' })); a.download = supFileName(); a.click();
}
async function supSendTg() {
  const { token, chatId } = getTg();
  try { toast('Enviando a Telegram…'); await tgSendDoc(token, chatId, supM3U(), supFileName()); toast('Súper lista enviada a Telegram', 'ok'); }
  catch (e) { toast(e.message, 'err'); }
}
// Mismas cuentas, categorías y canales; se prueban otra vez (los servidores cambian según la hora).
function supRetest() {
  askConfirm('Probar todo de nuevo', `Se vuelven a probar las ${fmtNum(SUP.plan.entries.length)} opciones. ¿Seguir?`, 'Probar', async () => {
    const plan = Object.assign({}, SUP.plan, { id: 'sp' + Date.now(), created: Date.now() });
    const r = supLaunch(plan);
    if (r) { toast(r === 'busy' ? 'Ya hay una prueba corriendo' : 'No se pudo empezar: ' + r, 'err'); return; }
    await idb.set('super:plan', plan);
    SUP.plan = plan; SUP.res = {}; SUP.cursor = 0;
    supGo('scan');
  }, false);
}

// Línea bajo el botón de Cuentas: si hay una prueba en curso, cómo va.
function supSummaryLine() {
  const st = supNative() ? supStatus() : null;
  if (st && st.running) return `Probando: ${fmtNum(st.done)} de ${fmtNum(st.total)} canales`;
  return `Junta hasta ${SUP_MAX_ACCS} cuentas en un M3U con las 2 mejores opciones de cada canal`;
}
