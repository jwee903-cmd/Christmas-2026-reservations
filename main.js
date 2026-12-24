// Christmas Dinner @ Sea 2026 — table reservation tool
// Firebase (Identity Toolkit + Firestore REST, no SDK) + static GitHub Pages front end.
(function(){
'use strict';

const CFG = window.FIREBASE_CFG || {};
const ADMIN_EMAILS = (window.ADMIN_EMAILS || []).map(e=>e.toLowerCase().trim());
const PROJECT = CFG.projectId;
const API_KEY = CFG.apiKey;
const IDTOOLKIT = 'https://identitytoolkit.googleapis.com/v1';
const SECURETOKEN = 'https://securetoken.googleapis.com/v1/token';
const FIRESTORE = PROJECT ? `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents` : null;
const LS_KEY = 'xmassea2026_auth_v1';

const TABLES = JSON.parse(document.getElementById('tableConfig').textContent);
const PACKAGES = JSON.parse(document.getElementById('packageConfig').textContent);
const EARLY_BIRD_PCT = 15;
const CHILD_PCT = 50;
const STEAK_PACKAGE = 'Australian Ribeye Steak';
const DONENESS_OPTIONS = ['Rare','Medium Rare','Medium','Medium Well','Well Done'];

const money = n => (Math.round((n||0)*100)/100).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0});
const esc = s => String(s??'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const todayStr = () => new Date().toISOString().slice(0,10);
const $ = id => document.getElementById(id);

let session = null;        // {idToken, refreshToken, expiresAt, email, localId}
let isAdmin = false;
let isMember = false;
let bookings = [];
let lastSig = '';
let pollTimer = null;
let selectedTableId = null;
let editingId = null;

/* ============================================================
   Session storage
   ============================================================ */
function saveSession(s){ session = s; try{ localStorage.setItem(LS_KEY, JSON.stringify(s)); }catch(e){} }
function loadSession(){ try{ const raw = localStorage.getItem(LS_KEY); session = raw ? JSON.parse(raw) : null; }catch(e){ session = null; } return session; }
function clearSession(){ session = null; try{ localStorage.removeItem(LS_KEY); }catch(e){} }

/* ============================================================
   Identity Toolkit (auth)
   ============================================================ */
async function identityCall(path, body){
  const res = await fetch(`${IDTOOLKIT}/accounts:${path}?key=${API_KEY}`, {
    method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)
  });
  const json = await res.json();
  if(!res.ok){ throw new Error(json.error?.message || ('Request failed ('+res.status+')')); }
  return json;
}
async function signIn(email, password){
  const r = await identityCall('signInWithPassword', {email, password, returnSecureToken:true});
  saveSession({ idToken:r.idToken, refreshToken:r.refreshToken, expiresAt: Date.now()+ (Number(r.expiresIn)||3600)*1000, email: r.email, localId:r.localId });
  return r;
}
async function signUp(email, password){
  const r = await identityCall('signUp', {email, password, returnSecureToken:true});
  saveSession({ idToken:r.idToken, refreshToken:r.refreshToken, expiresAt: Date.now()+ (Number(r.expiresIn)||3600)*1000, email: r.email, localId:r.localId });
  return r;
}
async function sendReset(email){
  await identityCall('sendOobCode', {requestType:'PASSWORD_RESET', email});
}
async function refreshIdToken(){
  if(!session?.refreshToken) throw new Error('No refresh token');
  const res = await fetch(`${SECURETOKEN}?key=${API_KEY}`, {
    method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body: new URLSearchParams({grant_type:'refresh_token', refresh_token: session.refreshToken})
  });
  const json = await res.json();
  if(!res.ok){ throw new Error(json.error?.message||'Could not refresh session'); }
  saveSession({ idToken:json.id_token, refreshToken:json.refresh_token, expiresAt: Date.now()+(Number(json.expires_in)||3600)*1000, email: session.email, localId: json.user_id||session.localId });
  return session;
}
function signOut(){ clearSession(); location.reload(); }

/* ============================================================
   Firestore REST helpers
   ============================================================ */
function toFirestoreValue(v){
  if(v===null||v===undefined) return {nullValue:null};
  if(typeof v==='number') return Number.isInteger(v) ? {integerValue:String(v)} : {doubleValue:v};
  if(typeof v==='boolean') return {booleanValue:v};
  if(Array.isArray(v)) return {arrayValue:{values: v.map(toFirestoreValue)}};
  if(typeof v==='object') return {mapValue:{fields: toFirestoreFields(v)}};
  return {stringValue:String(v)};
}
function toFirestoreFields(obj){
  const fields = {};
  Object.keys(obj).forEach(k=>{ fields[k] = toFirestoreValue(obj[k]); });
  return fields;
}
function fromFirestoreValue(v){
  if(!v) return null;
  if('integerValue' in v) return Number(v.integerValue);
  if('doubleValue' in v) return Number(v.doubleValue);
  if('stringValue' in v) return v.stringValue;
  if('booleanValue' in v) return v.booleanValue;
  if('nullValue' in v) return null;
  if('mapValue' in v) return fromFirestoreFields(v.mapValue.fields||{});
  if('arrayValue' in v) return (v.arrayValue.values||[]).map(fromFirestoreValue);
  return null;
}
function fromFirestoreFields(fields){
  const obj = {};
  Object.keys(fields||{}).forEach(k=>{ obj[k] = fromFirestoreValue(fields[k]); });
  return obj;
}
function docIdFromName(name){ return name.split('/').pop(); }

async function ensureFreshToken(){
  if(!session) throw new Error('not-signed-in');
  if(Date.now() > session.expiresAt - 60000){ await refreshIdToken(); }
}
async function fsFetch(path, opts={}, retried){
  await ensureFreshToken();
  const url = `${FIRESTORE}/${path}`;
  const res = await fetch(url, {
    ...opts,
    headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+session.idToken, ...(opts.headers||{}) }
  });
  if(res.status===401 && !retried){
    await refreshIdToken();
    return fsFetch(path, opts, true);
  }
  return res;
}
async function fsGet(path){
  const res = await fsFetch(path);
  if(res.status===404) return null;
  if(!res.ok) throw await fsError(res);
  return res.json();
}
async function fsList(collection){
  const res = await fsFetch(`${collection}?pageSize=300`);
  if(res.status===404) return [];
  if(!res.ok) throw await fsError(res);
  const json = await res.json();
  return (json.documents||[]).map(d=>({ id: docIdFromName(d.name), ...fromFirestoreFields(d.fields) }));
}
async function fsCreate(collection, data){
  const res = await fsFetch(collection, { method:'POST', body: JSON.stringify({fields: toFirestoreFields(data)}) });
  if(!res.ok) throw await fsError(res);
  const json = await res.json();
  return docIdFromName(json.name);
}
async function fsSet(path, data){
  const res = await fsFetch(path, { method:'PATCH', body: JSON.stringify({fields: toFirestoreFields(data)}) });
  if(!res.ok) throw await fsError(res);
  return res.json();
}
async function fsDelete(path){
  const res = await fsFetch(path, { method:'DELETE' });
  if(!res.ok && res.status!==404) throw await fsError(res);
}
async function fsError(res){
  let msg = 'Request failed ('+res.status+')';
  try{ const j = await res.json(); if(j.error?.message) msg = j.error.message; }catch(e){}
  const err = new Error(msg); err.status = res.status; return err;
}

/* ============================================================
   Booking calc (shared with artifact version)
   ============================================================ */
// Older bookings stored one package + top-level adults/children.
// Newer bookings store an array of {package, adults, children} lines,
// one per package chosen. This turns either shape into the array form.
function normalizePackages(b){
  if(Array.isArray(b.packages) && b.packages.length) return b.packages;
  return [{ package: b.package || (PACKAGES[0] && PACKAGES[0].name) || '', adults: Number(b.adults)||0, children: Number(b.children)||0 }];
}
function calcBooking(b){
  const lines = normalizePackages(b).map(l=>{
    const pkg = PACKAGES.find(p=>p.name===l.package) || PACKAGES[0];
    const price = pkg ? pkg.price : 0;
    const adults = Number(l.adults)||0;
    const children = Number(l.children)||0;
    const pax = adults+children;
    const doneness = (pkg && pkg.name===STEAK_PACKAGE) ? (l.doneness||'') : '';
    return {package: pkg?pkg.name:(l.package||''), price, adults, children, pax, doneness, gross: adults*price + children*price*(CHILD_PCT/100)};
  });
  const adultsTotal = lines.reduce((s,l)=>s+l.adults,0);
  const childrenTotal = lines.reduce((s,l)=>s+l.children,0);
  const pax = adultsTotal + childrenTotal;
  const packagesGross = lines.reduce((s,l)=>s+l.gross,0);
  const charges = (Array.isArray(b.charges) ? b.charges : []).map(c=>({label:c.label||'', amount:Number(c.amount)||0}));
  const chargesTotal = charges.reduce((s,c)=>s+c.amount,0);
  const discountPct = Number(b.discount)||0;
  const discountThb = packagesGross*(discountPct/100); // discount applies to package pricing only, not add-on charges
  const gross = packagesGross + chargesTotal;
  const net = (packagesGross - discountThb) + chargesTotal;
  const deposit = Number(b.deposit)||0;
  const balance = net - deposit;
  const distinctPrices = new Set(lines.map(l=>l.price));
  const price = distinctPrices.size===1 ? lines[0].price : null; // null = mixed packages, no single price/pax
  const chargesText = charges.filter(c=>c.amount || c.label.trim()).map(c=>`${c.label.trim()||'Charge'} ฿${money(c.amount)}`).join(', ');
  const packagesText = lines.map(l=>`${l.package}${l.doneness?` (${l.doneness})`:''}${l.pax?` ×${l.pax}`:''}`).join(', ') + (chargesText ? ` + ${chargesText}` : '');
  return {lines, adultsTotal, childrenTotal, pax, charges, chargesTotal, packagesGross, gross, discountThb, net, deposit, balance, price, packagesText};
}
function tableLabelFor(key){
  if(!key || key==='NONE') return null;
  const t = TABLES.find(x=>x.id===key);
  return t ? t.label : key;
}

/* ============================================================
   Membership / admin
   ============================================================ */
async function checkMembership(){
  const email = (session.email||'').toLowerCase();
  isAdmin = ADMIN_EMAILS.includes(email);
  if(isAdmin){ isMember = true; return 'ok'; }
  try{
    const doc = await fsGet('members/'+encodeURIComponent(email));
    if(doc){ isMember = true; return 'ok'; }
  }catch(e){
    if(e.status===403){ /* not readable -> not a member */ }
  }
  isMember = false;
  // ensure a request exists
  try{
    await fsSet('requests/'+encodeURIComponent(email), { email: session.email, requestedAt: Date.now() });
  }catch(e){ /* ignore */ }
  return 'pending';
}

/* ============================================================
   Data load + polling
   ============================================================ */
async function loadBookings(){
  bookings = await fsList('bookings');
  renderAll();
}
function startPolling(){
  stopPolling();
  pollTimer = setInterval(async ()=>{
    try{
      const fresh = await fsList('bookings');
      const sig = JSON.stringify(fresh.map(b=>[b.id,b.name,b.tableKey,b.packages,b.discount,b.deposit,b.payment]));
      if(sig!==lastSig){ lastSig = sig; bookings = fresh; renderAll(); }
    }catch(e){ setStatus('retrying…'); }
  }, 10000);
}
function stopPolling(){ if(pollTimer){ clearInterval(pollTimer); pollTimer=null; } }
function setStatus(msg){
  const el = $('statusLine');
  if(el) el.textContent = msg||'';
}

/* ============================================================
   Render: KPI strip
   ============================================================ */
function renderKPIs(){
  let guests=0, gross=0, disc=0, net=0, dep=0;
  bookings.forEach(b=>{ const c=calcBooking(b); guests+=c.pax; gross+=c.gross; disc+=c.discountThb; net+=c.net; dep+=c.deposit; });
  const reservedTables = new Set(bookings.map(b=>b.tableKey).filter(t=>t && t!=='NONE')).size;
  const available = TABLES.length - reservedTables;
  $('kpiStrip').innerHTML = [
    ['Bookings', bookings.length],
    ['Total Guests', guests],
    ['Gross Sales', '฿'+money(gross)],
    ['Discounts', '฿'+money(disc)],
    ['Net Sales', '฿'+money(net)],
    ['Deposits', '฿'+money(dep)],
    ['Tables Res./Avail.', reservedTables+' / '+available],
  ].map(([lbl,val],i)=>`<div class="kpi${i>=2&&i<=4?' gold':''}"><div class="lbl">${esc(lbl)}</div><div class="val">${esc(val)}</div></div>`).join('');
}

/* ============================================================
   Render: Table Plan
   ============================================================ */
function initPlanFX(){
  const fx = document.getElementById('planFx');
  if(!fx || fx.dataset.ready) return;
  fx.dataset.ready = '1';
  let html = '';
  // Gentle falling snow
  const FLAKES = 34;
  for(let i=0;i<FLAKES;i++){
    const left = (Math.random()*100).toFixed(1);
    const size = (Math.random()*3.2+1.6).toFixed(1);
    const dur = (Math.random()*10+9).toFixed(1);
    const delay = (-(Math.random()*18)).toFixed(1);
    const drift = (Math.random()*40-20).toFixed(0);
    const op = (Math.random()*.5+.45).toFixed(2);
    html += `<span class="flake" style="left:${left}%;width:${size}px;height:${size}px;--drift:${drift}px;animation-duration:${dur}s;animation-delay:${delay}s;opacity:${op}"></span>`;
  }
  // Twinkling golden sparkles, scattered over the pool/lights area
  const SPARKLES = 16;
  for(let i=0;i<SPARKLES;i++){
    const left = (Math.random()*96+2).toFixed(1);
    const top = (Math.random()*62+4).toFixed(1);
    const size = (Math.random()*7+9).toFixed(0);
    const dur = (Math.random()*2.6+1.8).toFixed(1);
    const delay = (-(Math.random()*4)).toFixed(1);
    html += `<span class="sparkle" style="left:${left}%;top:${top}%;font-size:${size}px;animation-duration:${dur}s;animation-delay:${delay}s">✦</span>`;
  }
  // One slow golden light sweep across the whole plan
  html += '<span class="shimmer"></span>';
  fx.innerHTML = html;
}

function tableOccupant(tid){ return bookings.find(b=>b.tableKey===tid); }
function renderPlan(){
  const wrap = $('planWrap');
  wrap.querySelectorAll('.hotspot').forEach(n=>n.remove());
  TABLES.forEach(t=>{
    const occ = tableOccupant(t.id);
    const btn = document.createElement('button');
    btn.type='button';
    btn.className = 'hotspot' + (occ?' reserved':'') + (selectedTableId===t.id?' selected':'');
    btn.style.left = t.left+'%';
    btn.style.top = t.top+'%';
    btn.textContent = t.label;
    btn.title = t.section+' · Table '+t.label + (occ? ' — reserved: '+occ.name : ' — available');
    btn.addEventListener('click', ()=>{ selectedTableId=t.id; renderPlan(); });
    wrap.appendChild(btn);
  });
  renderSidePanel();
}
function renderSidePanel(){
  const panel = $('sidePanel');
  if(!selectedTableId){
    panel.innerHTML = '<h3>Select a table</h3><p class="side-empty">Click any table on the floor plan to view or create its reservation.</p>';
    return;
  }
  const t = TABLES.find(x=>x.id===selectedTableId);
  const occ = tableOccupant(selectedTableId);
  if(occ){
    const c = calcBooking(occ);
    panel.innerHTML = `
      <h3>Table ${esc(t.label)} <span class="badge rv">Reserved</span></h3>
      <div class="side-detail"><dl>
        <dt>Section</dt><dd>${esc(t.section)}</dd>
        <dt>Guest</dt><dd>${esc(occ.name)}</dd>
        <dt>Contact</dt><dd>${esc(occ.phone||'—')}</dd>
        <dt>Package</dt><dd>${esc(c.packagesText)}</dd>
        <dt>Pax</dt><dd>${c.pax} (seats ${t.seats})</dd>
        <dt>Payment</dt><dd>${esc(occ.payment)}</dd>
        <dt>Balance</dt><dd>฿${money(c.balance)}</dd>
      </dl></div>
      <button class="btn block" id="editOccBtn">View / edit booking</button>
      <button class="btn secondary block" id="freeTableBtn">Unassign table</button>
    `;
    $('editOccBtn').onclick = ()=>openModal(occ.id);
    $('freeTableBtn').onclick = ()=>withBusy(()=>saveBooking({...occ, tableKey:'NONE'}, occ.id));
  } else {
    panel.innerHTML = `
      <h3>Table ${esc(t.label)} <span class="badge av">Available</span></h3>
      <p class="side-empty">${esc(t.section)} · seats ${t.seats}</p>
      <button class="btn gold block" id="reserveBtn">Reserve this table</button>
    `;
    $('reserveBtn').onclick = ()=>openModal(null, t.id);
  }
}

/* ============================================================
   Render: Register
   ============================================================ */
function paymentClass(p){
  if(p==='Paid in Full') return 'pay-full';
  if(p==='Deposit Paid') return 'pay-deposit';
  return 'pay-pending';
}
function renderRegister(){
  const q = ($('searchBox').value||'').toLowerCase().trim();
  const body = $('registerBody');
  const foot = $('registerFoot');
  let rows = bookings.slice().sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
  if(q){
    rows = rows.filter(b=>{
      const tl = tableLabelFor(b.tableKey)||'';
      const pkgText = calcBooking(b).packagesText;
      return [b.name,b.phone,b.room,pkgText,b.source,b.remarks,tl].some(v=>String(v||'').toLowerCase().includes(q));
    });
  }
  if(!rows.length){
    body.innerHTML = `<tr class="empty-row"><td colspan="22">No bookings yet. Click “+ New Booking” to add one.</td></tr>`;
    foot.innerHTML=''; renderKPIs(); return;
  }
  let tGuests=0,tGross=0,tDisc=0,tNet=0,tDep=0,tBal=0,tAdults=0,tChildren=0;
  body.innerHTML = rows.map((b,i)=>{
    const c = calcBooking(b);
    tGuests+=c.pax; tGross+=c.gross; tDisc+=c.discountThb; tNet+=c.net; tDep+=c.deposit; tBal+=c.balance;
    tAdults += c.adultsTotal; tChildren += c.childrenTotal;
    const tl = tableLabelFor(b.tableKey);
    return `<tr data-id="${esc(b.id)}">
      <td>${i+1}</td><td>${esc(b.name)}</td><td>${esc(b.phone||'—')}</td><td>${esc(b.room||'—')}</td><td>${esc(b.date||'—')}</td>
      <td>${esc(c.packagesText)}</td><td>${c.adultsTotal}</td><td>${c.childrenTotal}</td><td>${c.pax}</td>
      <td>${b.earlybird==='yes'?'Yes':'No'}</td><td>฿${money(c.gross)}</td><td>${Number(b.discount)||0}%</td>
      <td class="${paymentClass(b.payment)}">${esc(b.payment)}</td>
      <td>฿${money(c.gross)}</td><td>฿${money(c.discountThb)}</td><td>฿${money(c.net)}</td>
      <td>฿${money(c.deposit)}</td><td>฿${money(c.balance)}</td>
      <td>${tl?`<span class="pill assigned">${esc(tl)}</span>`:`<span class="pill none">None table</span>`}</td>
      <td>${esc(b.source||'—')}</td><td>${esc(b.remarks||'—')}</td>
      <td class="row-actions no-print col-actions"><button data-edit="${esc(b.id)}">Edit</button></td>
    </tr>`;
  }).join('');
  foot.innerHTML = `<tr>
    <td colspan="6">Totals (${rows.length} booking${rows.length===1?'':'s'})</td>
    <td>${tAdults}</td><td>${tChildren}</td><td>${tGuests}</td>
    <td></td><td>฿${money(tGross)}</td><td></td>
    <td>฿${money(tGross)}</td><td>฿${money(tDisc)}</td><td>฿${money(tNet)}</td>
    <td>฿${money(tDep)}</td><td>฿${money(tBal)}</td>
    <td colspan="3"></td><td></td>
  </tr>`;
  body.querySelectorAll('[data-edit]').forEach(btn=>{ btn.addEventListener('click', ()=>openModal(btn.getAttribute('data-edit'))); });
  body.querySelectorAll('tr[data-id]').forEach(tr=>{
    tr.addEventListener('click', (e)=>{ if(e.target.closest('[data-edit]')) return; openModal(tr.getAttribute('data-id')); });
  });
  renderKPIs();
}

/* ============================================================
   Render: Admin panel (member requests)
   ============================================================ */
async function renderAdmin(){
  const el = $('adminBody');
  if(!isAdmin){ el.innerHTML = '<p class="side-empty">Admin only.</p>'; return; }
  el.innerHTML = '<p class="side-empty">Loading…</p>';
  try{
    const [requests, members] = await Promise.all([ fsList('requests'), fsList('members') ]);
    el.innerHTML = `
      <h3>Pending sign-up requests</h3>
      ${requests.length ? `<table class="register" style="min-width:0"><thead><tr><th>Email</th><th>Requested</th><th></th></tr></thead><tbody>
        ${requests.map(r=>`<tr><td>${esc(r.email||r.id)}</td><td>${r.requestedAt?new Date(r.requestedAt).toLocaleString():'—'}</td>
          <td class="row-actions"><button data-approve="${esc(r.id)}">Approve</button> <button data-decline="${esc(r.id)}">Decline</button></td></tr>`).join('')}
      </tbody></table>` : '<p class="side-empty">No pending requests.</p>'}
      <h3 style="margin-top:18px">Approved staff</h3>
      ${members.length ? `<table class="register" style="min-width:0"><thead><tr><th>Email</th><th></th></tr></thead><tbody>
        ${members.map(m=>`<tr><td>${esc(m.id)}</td><td class="row-actions">${ADMIN_EMAILS.includes(m.id)?'<em>admin</em>':`<button data-remove="${esc(m.id)}">Remove</button>`}</td></tr>`).join('')}
      </tbody></table>` : '<p class="side-empty">No approved staff yet.</p>'}
    `;
    el.querySelectorAll('[data-approve]').forEach(b=>b.addEventListener('click', async ()=>{
      const email = b.getAttribute('data-approve');
      await fsSet('members/'+encodeURIComponent(email), { approvedAt: Date.now() });
      await fsDelete('requests/'+encodeURIComponent(email));
      renderAdmin();
    }));
    el.querySelectorAll('[data-decline]').forEach(b=>b.addEventListener('click', async ()=>{
      await fsDelete('requests/'+b.getAttribute('data-decline'));
      renderAdmin();
    }));
    el.querySelectorAll('[data-remove]').forEach(b=>b.addEventListener('click', async ()=>{
      if(!confirm('Remove this staff member\'s access?')) return;
      await fsDelete('members/'+b.getAttribute('data-remove'));
      renderAdmin();
    }));
  }catch(e){
    el.innerHTML = '<p class="err">Could not load: '+esc(e.message)+'</p>';
  }
}

/* ============================================================
   Modal
   ============================================================ */
function packageOptionsHtml(){
  return PACKAGES.map(p=>`<option value="${esc(p.name)}">${esc(p.name)} — ฿${money(p.price)}</option>`).join('');
}
function donenessOptionsHtml(selected){
  return '<option value="">—</option>' + DONENESS_OPTIONS.map(d=>`<option value="${esc(d)}"${d===selected?' selected':''}>${esc(d)}</option>`).join('');
}
function updateDonenessVisibility(row){
  const isSteak = row.querySelector('.pr-package').value === STEAK_PACKAGE;
  const sel = row.querySelector('.pr-doneness');
  sel.disabled = !isSteak;
  if(!isSteak) sel.value = '';
}
function createPackageRowEl(line){
  const row = document.createElement('div');
  row.className = 'pkg-row';
  row.innerHTML = `
    <select class="pr-package">${packageOptionsHtml()}</select>
    <input type="number" class="pr-adults" min="0" value="${Number(line?.adults)||0}">
    <input type="number" class="pr-children" min="0" value="${Number(line?.children)||0}">
    <select class="pr-doneness">${donenessOptionsHtml(line?.doneness||'')}</select>
    <button type="button" class="pr-remove" title="Remove package">×</button>`;
  row.querySelector('.pr-package').value = line?.package || (PACKAGES[0] && PACKAGES[0].name) || '';
  updateDonenessVisibility(row);
  row.querySelector('.pr-remove').addEventListener('click', ()=>{
    const rows = $('packageRows');
    if(rows.children.length>1){ row.remove(); updateRemoveButtons(); recalcModal(); }
  });
  row.querySelectorAll('input, .pr-doneness').forEach(i=> i.addEventListener('input', recalcModal));
  row.querySelector('.pr-package').addEventListener('change', ()=>{ updateDonenessVisibility(row); recalcModal(); });
  return row;
}
function renderPackageRows(lines){
  const rows = $('packageRows');
  rows.innerHTML = '';
  (lines && lines.length ? lines : [{package:PACKAGES[0] && PACKAGES[0].name, adults:1, children:0}]).forEach(l=> rows.appendChild(createPackageRowEl(l)));
  updateRemoveButtons();
}
function updateRemoveButtons(){
  const rows = $('packageRows');
  const only = rows.children.length<=1;
  rows.querySelectorAll('.pr-remove').forEach(btn=> btn.disabled = only);
}
function collectPackageRows(){
  return Array.from($('packageRows').querySelectorAll('.pkg-row')).map(row=>({
    package: row.querySelector('.pr-package').value,
    adults: Number(row.querySelector('.pr-adults').value)||0,
    children: Number(row.querySelector('.pr-children').value)||0,
    doneness: row.querySelector('.pr-package').value===STEAK_PACKAGE ? (row.querySelector('.pr-doneness').value||'') : '',
  }));
}
function createChargeRowEl(charge){
  const row = document.createElement('div');
  row.className = 'chg-row';
  row.innerHTML = `
    <input type="text" class="cr-label" placeholder="e.g. Corkage, Cake fee" value="${esc(charge?.label||'')}">
    <input type="number" class="cr-amount" min="0" placeholder="THB" value="${Number(charge?.amount)||0}">
    <button type="button" class="pr-remove" title="Remove charge">×</button>`;
  row.querySelector('.pr-remove').addEventListener('click', ()=>{ row.remove(); recalcModal(); });
  row.querySelectorAll('input').forEach(i=> i.addEventListener('input', recalcModal));
  return row;
}
function renderChargeRows(charges){
  const rows = $('chargeRows');
  rows.innerHTML = '';
  (charges||[]).forEach(c=> rows.appendChild(createChargeRowEl(c)));
}
function collectChargeRows(){
  return Array.from($('chargeRows').querySelectorAll('.chg-row')).map(row=>({
    label: row.querySelector('.cr-label').value.trim(),
    amount: Number(row.querySelector('.cr-amount').value)||0,
  }));
}
function populateSelects(){
  const tblSel = $('f_table');
  const bySection = {};
  TABLES.forEach(t=>{ (bySection[t.section] ||= []).push(t); });
  let html = `<option value="NONE">None table (awaiting assignment)</option>`;
  Object.entries(bySection).forEach(([sec,list])=>{
    html += `<optgroup label="${esc(sec)}">` + list.map(t=>{
      const occ = tableOccupant(t.id);
      return `<option value="${t.id}">Table ${esc(t.label)}${occ?' (reserved)':''}</option>`;
    }).join('') + `</optgroup>`;
  });
  tblSel.innerHTML = html;
}
function recalcModal(){
  const lines = collectPackageRows();
  const discount = Number($('f_discount').value)||0;
  let pax=0, packagesGross=0;
  lines.forEach(l=>{
    const pkg = PACKAGES.find(p=>p.name===l.package) || PACKAGES[0];
    pax += l.adults + l.children;
    packagesGross += l.adults*pkg.price + l.children*pkg.price*(CHILD_PCT/100);
  });
  const chargesTotal = collectChargeRows().reduce((s,c)=>s+c.amount,0);
  const gross = packagesGross + chargesTotal;
  const net = packagesGross*(1-discount/100) + chargesTotal;
  const deposit = Number($('f_deposit').value)||0;
  const balance = net-deposit;
  $('c_pax').textContent = pax;
  $('c_charges').textContent = '฿'+money(chargesTotal);
  $('c_gross').textContent = '฿'+money(gross);
  $('c_net').textContent = '฿'+money(net);
  $('c_balance').textContent = '฿'+money(balance);
}
function onEarlyBirdChange(){
  const eb = $('f_earlybird').value;
  const discEl = $('f_discount');
  if(eb==='yes'){ discEl.value = EARLY_BIRD_PCT; } else if(Number(discEl.value)===EARLY_BIRD_PCT){ discEl.value = 0; }
  recalcModal();
}
function openModal(bookingId, presetTableId){
  editingId = bookingId || null;
  populateSelects();
  const form = $('bookingForm');
  form.reset();
  $('formErr').textContent='';
  const deleteBtn = $('deleteBtn');
  if(editingId){
    const b = bookings.find(x=>x.id===editingId);
    $('modalTitle').textContent = 'Edit Booking';
    $('f_name').value = b.name||''; $('f_phone').value = b.phone||''; $('f_room').value = b.room||''; $('f_date').value = b.date||'';
    $('f_table').value = b.tableKey||'NONE';
    renderPackageRows(normalizePackages(b));
    renderChargeRows(Array.isArray(b.charges) ? b.charges : []);
    $('f_earlybird').value = b.earlybird||'no'; $('f_discount').value = b.discount??0;
    $('f_payment').value = b.payment||'Pending'; $('f_deposit').value = b.deposit??0;
    $('f_source').value = b.source||''; $('f_remarks').value = b.remarks||'';
    deleteBtn.style.display='';
  } else {
    $('modalTitle').textContent = 'New Booking';
    $('f_date').value = todayStr();
    $('f_table').value = presetTableId || 'NONE';
    renderPackageRows([{package:PACKAGES[0] && PACKAGES[0].name, adults:1, children:0}]);
    renderChargeRows([]);
    deleteBtn.style.display='none';
  }
  recalcModal();
  $('modalOverlay').classList.add('show');
}
function closeModal(){ $('modalOverlay').classList.remove('show'); editingId = null; }

/* ============================================================
   Save / delete (with optimistic no-double-book check)
   ============================================================ */
async function withBusy(fn){
  try{ await fn(); }catch(e){ alert(e.message||'Something went wrong.'); }
}
async function saveBooking(fields, id){
  const packages = (Array.isArray(fields.packages) ? fields.packages : normalizePackages(fields))
    .map(l=>({ package: l.package, adults: Number(l.adults)||0, children: Number(l.children)||0, doneness: (l.package===STEAK_PACKAGE ? (l.doneness||'') : '') }));
  const charges = (Array.isArray(fields.charges) ? fields.charges : [])
    .map(c=>({ label: c.label||'', amount: Number(c.amount)||0 }))
    .filter(c=>c.label || c.amount);
  const payload = {
    name: fields.name, phone: fields.phone||'', room: fields.room||'', date: fields.date||'',
    packages, charges, tableKey: fields.tableKey||'NONE',
    earlybird: fields.earlybird||'no', discount: Number(fields.discount)||0,
    payment: fields.payment||'Pending', deposit: Number(fields.deposit)||0,
    source: fields.source||'', remarks: fields.remarks||'',
    createdAt: fields.createdAt || Date.now(),
  };
  if(payload.tableKey && payload.tableKey!=='NONE'){
    const fresh = await fsList('bookings'); // re-check right before writing to avoid double-booking races
    const clash = fresh.find(b=>b.tableKey===payload.tableKey && b.id!==id);
    if(clash){ throw new Error('Table '+(TABLES.find(t=>t.id===payload.tableKey)?.label||payload.tableKey)+' was just reserved by '+clash.name+'. Pick another table.'); }
  }
  if(id){ await fsSet('bookings/'+id, payload); }
  else { await fsCreate('bookings', payload); }
  await loadBookings();
}
async function deleteBookingById(id){
  await fsDelete('bookings/'+id);
  await loadBookings();
}

/* ============================================================
   View switching
   ============================================================ */
function setView(name){
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  $('view-'+name).classList.add('active');
  document.querySelectorAll('nav.tabs button[data-view]').forEach(b=>b.classList.toggle('active', b.dataset.view===name));
  location.hash = '#'+name;
  if(name==='register') renderRegister();
  if(name==='plan') renderPlan();
  if(name==='admin') renderAdmin();
}
function renderAll(){ renderKPIs(); renderPlan(); renderRegister(); if(document.getElementById('view-admin').classList.contains('active')) renderAdmin(); }

/* ============================================================
   CSV export + print (both work natively — this is a real page, not a sandboxed artifact)
   ============================================================ */
function exportCsv(){
  const header = ['No.','Guest / Booking Name','Contact / Phone','Room','Booking Date','Package','Adults','Children>5yrs','Total Pax','Early Bird','Price','Discount %','Payment Status','Gross THB','Discount THB','Net THB','Deposit THB','Balance THB','Table','Source','Remarks'];
  const rows = bookings.slice().sort((a,b)=>(a.createdAt||0)-(b.createdAt||0)).map((b,i)=>{
    const c = calcBooking(b);
    const tl = tableLabelFor(b.tableKey) || 'None table';
    return [i+1,b.name,b.phone||'',b.room||'',b.date||'',c.packagesText,c.adultsTotal,c.childrenTotal,c.pax,(b.earlybird==='yes'?'Yes':'No'),Math.round(c.gross),b.discount||0,b.payment,Math.round(c.gross),Math.round(c.discountThb),Math.round(c.net),c.deposit,Math.round(c.balance),tl,b.source||'',b.remarks||''];
  });
  const csvEscape = v => { const s=String(v??''); return /[",\n]/.test(s) ? '"'+s.replace(/"/g,'""')+'"' : s; };
  const csv = [header, ...rows].map(r=>r.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'christmas-dinner-sea-2026-reservations.csv';
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}
async function exportExcel(){
  const btn = $('exportExcelBtn');
  if(typeof ExcelJS === 'undefined'){
    alert('Excel export needs the Excel library to load from the internet first. Check the connection and try again in a moment.');
    return;
  }
  const origLabel = btn.textContent;
  btn.disabled = true; btn.textContent = 'Preparing…';
  try{
    const header = ['No.','Guest / Booking Name','Contact / Phone','Room','Booking Date','Package','Adults','Children >5','Total Pax','Early Bird','Price (THB)','Discount %','Payment Status','Gross (THB)','Discount (THB)','Net (THB)','Deposit (THB)','Balance (THB)','Table','Source / Channel','Remarks'];
    const colCount = header.length;
    const moneyCols = new Set([11,14,15,16,17,18]);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Springfield @ Sea Resort & Spa';
    wb.created = new Date();
    const ws = wb.addWorksheet('Reservations', { views:[{state:'frozen', ySplit:3}] });

    ws.mergeCells(1,1,1,colCount);
    const titleCell = ws.getCell(1,1);
    titleCell.value = 'Christmas Dinner @ Sea 2026 — Reservations Register';
    titleCell.font = {name:'Calibri', size:16, bold:true, color:{argb:'FFFFFFFF'}};
    titleCell.alignment = {horizontal:'center', vertical:'middle'};
    titleCell.fill = {type:'pattern', pattern:'solid', fgColor:{argb:'FF0B2340'}};
    ws.getRow(1).height = 28;

    ws.mergeCells(2,1,2,colCount);
    const subCell = ws.getCell(2,1);
    subCell.value = `Springfield @ Sea Resort & Spa · Thu 24 Dec 2026, 18:00–22:00 · Exported ${new Date().toLocaleString('en-GB')}`;
    subCell.font = {italic:true, size:10, color:{argb:'FF6B5A2A'}};
    subCell.alignment = {horizontal:'center'};
    subCell.fill = {type:'pattern', pattern:'solid', fgColor:{argb:'FFF4EFE0'}};

    const headerRow = ws.getRow(3);
    header.forEach((h,i)=>{
      const cell = headerRow.getCell(i+1);
      cell.value = h;
      cell.font = {bold:true, color:{argb:'FFFFFFFF'}};
      cell.fill = {type:'pattern', pattern:'solid', fgColor:{argb:'FF132D52'}};
      cell.alignment = {horizontal:'center', vertical:'middle', wrapText:true};
      cell.border = {bottom:{style:'thin', color:{argb:'FFC9A24B'}}};
    });
    headerRow.height = 26;

    const rows = bookings.slice().sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
    let tGuests=0,tGross=0,tDisc=0,tNet=0,tDep=0,tBal=0,tAdults=0,tChildren=0;
    rows.forEach((b,i)=>{
      const c = calcBooking(b);
      tGuests+=c.pax; tGross+=c.gross; tDisc+=c.discountThb; tNet+=c.net; tDep+=c.deposit; tBal+=c.balance;
      tAdults+=c.adultsTotal; tChildren+=c.childrenTotal;
      const tl = tableLabelFor(b.tableKey) || 'None table';
      const r = ws.addRow([i+1,b.name,b.phone||'',b.room||'',b.date||'',c.packagesText,c.adultsTotal,c.childrenTotal,c.pax,(b.earlybird==='yes'?'Yes':'No'),Math.round(c.gross),b.discount||0,b.payment,Math.round(c.gross),Math.round(c.discountThb),Math.round(c.net),c.deposit,Math.round(c.balance),tl,b.source||'',b.remarks||'']);
      const zebra = (i%2===1);
      r.eachCell((cell, colNum)=>{
        cell.alignment = {vertical:'middle', wrapText: colNum===6||colNum===21};
        cell.border = {bottom:{style:'hair', color:{argb:'FFE4DCC5'}}};
        if(zebra) cell.fill = {type:'pattern', pattern:'solid', fgColor:{argb:'FFFAF2DE'}};
        if(moneyCols.has(colNum)) cell.numFmt = '"฿"#,##0';
        if(colNum===12) cell.numFmt = '0"%"';
      });
    });

    const tRow = ws.addRow(['','Totals ('+rows.length+' bookings)','','','','',tAdults,tChildren,tGuests,'','','','',Math.round(tGross),Math.round(tDisc),Math.round(tNet),tDep,Math.round(tBal),'','','']);
    ws.mergeCells(tRow.number,2,tRow.number,6);
    tRow.eachCell((cell,colNum)=>{
      cell.font = {bold:true};
      cell.border = {top:{style:'double', color:{argb:'FFC9A24B'}}};
      cell.fill = {type:'pattern', pattern:'solid', fgColor:{argb:'FFF4EFE0'}};
      if(moneyCols.has(colNum)) cell.numFmt = '"฿"#,##0';
    });

    [5,22,14,8,12,30,8,10,9,10,12,9,13,12,12,11,12,12,14,16,24].forEach((w,i)=> ws.getColumn(i+1).width = w);
    ws.autoFilter = { from:{row:3,column:1}, to:{row:3,column:colCount} };

    const buf = await wb.xlsx.writeBuffer();
    const blob = new Blob([buf], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `christmas-dinner-sea-2026-reservations-${todayStr()}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  } catch(err){
    console.error(err);
    alert('Could not build the Excel file: '+(err && err.message ? err.message : err));
  } finally {
    btn.disabled = false; btn.textContent = origLabel;
  }
}
function printRegister(){
  document.body.classList.add('print-reg');
  window.print();
  setTimeout(()=>document.body.classList.remove('print-reg'), 300);
}

/* ============================================================
   Auth gate UI
   ============================================================ */
function showGate(mode, message){
  $('authGate').classList.add('show');
  $('appRoot').style.display = 'none';
  $('gateMsg').textContent = message||'';
  $('signInForm').style.display = mode==='signin' ? '' : 'none';
  $('signUpForm').style.display = mode==='signup' ? '' : 'none';
  $('gatePending').style.display = mode==='pending' ? '' : 'none';
}
function hideGate(){ $('authGate').classList.remove('show'); $('appRoot').style.display=''; }

async function boot(){
  if(!PROJECT || PROJECT.indexOf('REPLACE')===0){
    showGate('signin', 'This site is not configured yet (firebase-config.js still has placeholder values).');
    return;
  }
  loadSession();
  if(!session){ showGate('signin'); return; }
  try{
    await ensureFreshToken();
  }catch(e){
    clearSession(); showGate('signin'); return;
  }
  const status = await checkMembership();
  if(status!=='ok'){ showGate('pending'); pollForApproval(); return; }
  hideGate();
  $('whoami').textContent = session.email + (isAdmin?' · admin':'');
  document.querySelectorAll('.admin-only').forEach(n=> n.style.display = isAdmin ? '' : 'none');
  await loadBookings();
  lastSig = JSON.stringify(bookings.map(b=>[b.id,b.name,b.tableKey,b.packages,b.discount,b.deposit,b.payment]));
  startPolling();
  setView((location.hash||'#plan').replace('#','') || 'plan');
}
let pendingPoll = null;
function pollForApproval(){
  if(pendingPoll) return;
  pendingPoll = setInterval(async ()=>{
    const status = await checkMembership().catch(()=>'pending');
    if(status==='ok'){ clearInterval(pendingPoll); pendingPoll=null; boot(); }
  }, 10000);
}

/* ============================================================
   Wiring
   ============================================================ */
document.addEventListener('DOMContentLoaded', ()=>{
  initPlanFX();
  document.querySelectorAll('nav.tabs button[data-view]').forEach(b=>{
    b.addEventListener('click', ()=>setView(b.dataset.view));
  });
  $('newBookingBtn').addEventListener('click', ()=>openModal(null));
  $('cancelBtn').addEventListener('click', closeModal);
  $('modalOverlay').addEventListener('click', (e)=>{ if(e.target.id==='modalOverlay') closeModal(); });
  $('searchBox').addEventListener('input', renderRegister);
  ['f_discount','f_deposit'].forEach(id=> $(id).addEventListener('input', recalcModal));
  $('f_earlybird').addEventListener('change', onEarlyBirdChange);
  $('addPackageRowBtn').addEventListener('click', ()=>{
    $('packageRows').appendChild(createPackageRowEl({package:PACKAGES[0] && PACKAGES[0].name, adults:0, children:0}));
    updateRemoveButtons();
    recalcModal();
  });
  $('addChargeRowBtn').addEventListener('click', ()=>{
    $('chargeRows').appendChild(createChargeRowEl({label:'', amount:0}));
    recalcModal();
  });
  $('deleteBtn').addEventListener('click', async ()=>{
    if(!editingId) return;
    if(!confirm('Delete this booking? This cannot be undone.')) return;
    try{ await deleteBookingById(editingId); closeModal(); }
    catch(e){ $('formErr').textContent = e.message||'Could not delete.'; }
  });
  $('bookingForm').addEventListener('submit', async (e)=>{
    e.preventDefault();
    const fields = {
      name: $('f_name').value.trim(), phone: $('f_phone').value.trim(), room: $('f_room').value.trim(), date: $('f_date').value,
      packages: collectPackageRows(), charges: collectChargeRows(), tableKey: $('f_table').value,
      earlybird: $('f_earlybird').value, discount: $('f_discount').value,
      payment: $('f_payment').value, deposit: $('f_deposit').value,
      source: $('f_source').value.trim(), remarks: $('f_remarks').value.trim(),
    };
    if(!fields.name){ $('formErr').textContent='Guest / booking name is required.'; return; }
    const saveBtn = $('saveBtn'); saveBtn.disabled = true;
    try{ await saveBooking(fields, editingId); closeModal(); }
    catch(err){ $('formErr').textContent = err.message || 'Could not save booking.'; }
    finally{ saveBtn.disabled = false; }
  });
  $('exportCsvBtn').addEventListener('click', exportCsv);
  $('exportExcelBtn').addEventListener('click', exportExcel);
  $('printBtn').addEventListener('click', printRegister);
  $('signOutBtn').addEventListener('click', signOut);

  // auth gate forms
  $('signInForm').addEventListener('submit', async (e)=>{
    e.preventDefault();
    $('signInErr').textContent='';
    try{ await signIn($('si_email').value.trim(), $('si_password').value); await boot(); }
    catch(err){ $('signInErr').textContent = err.message; }
  });
  $('signUpForm').addEventListener('submit', async (e)=>{
    e.preventDefault();
    $('signUpErr').textContent='';
    if($('su_password').value !== $('su_password2').value){ $('signUpErr').textContent='Passwords do not match.'; return; }
    if($('su_password').value.length<6){ $('signUpErr').textContent='Password must be at least 6 characters.'; return; }
    try{ await signUp($('su_email').value.trim(), $('su_password').value); await boot(); }
    catch(err){ $('signUpErr').textContent = err.message; }
  });
  $('toSignUp').addEventListener('click', ()=>showGate('signup'));
  $('toSignIn').addEventListener('click', ()=>showGate('signin'));
  $('toSignIn2').addEventListener('click', ()=>showGate('signin'));
  $('forgotLink').addEventListener('click', async (e)=>{
    e.preventDefault();
    const email = $('si_email').value.trim();
    if(!email){ $('signInErr').textContent='Enter your email above first, then click "Forgot password?" again.'; return; }
    try{ await sendReset(email); $('signInErr').textContent='Password reset email sent to '+email+'.'; }
    catch(err){ $('signInErr').textContent = err.message; }
  });

  boot();
});
})();
