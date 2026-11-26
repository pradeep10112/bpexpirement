'use strict';
/*
 * Exp 3 backend (Express).  Port 3001 by default.
 *
 * Data layout
 *   exp2's JSON file  - THE customer store. Its location is given by "exp2DataPath" in config.json
 *                       (paste the "Copy as path" of exp2's data file there; quotes are stripped) or the
 *                       EXP2_DATA_PATH env var. Every change made in Exp 3 is written straight into that file,
 *                       so Exp 2 sees it. Exp 2 is a single HTML file + this one JSON file; Exp 3 also serves it at /exp2/EXP-2.html.
 *   data/alter.json   - log of every Update / Alter made in Exp 3 (what changed, from -> to).
 *
 * Delete removes the record from the Exp 2 file AND every alter.json entry for it, so nothing is left behind.
 *
 * REST API
 *   GET    /api/customers                  list all records
 *   GET    /api/customers/:id              one record (record id)
 *   POST   /api/customers                  create a record (Accept in the designer)
 *   PATCH  /api/customers/:id              UPDATE phone / email / racks (cupboards) / shelves
 *   PUT    /api/customers/:id              ALTER  full customer + rack details (+ components)
 *   POST   /api/customers/:id/components   add a component
 *   DELETE /api/customers/:id/components/:cid   remove a component
 *   DELETE /api/customers/:id              delete one record (record id) or ALL of a customer's records (CUST-0001)
 *   GET    /api/alterations[/:id]          alter.json entries (optionally for one record / customer)
 *   GET    /api/config                     where the data files are
 */
const express = require('express');
const fs = require('fs');
const path = require('path');

const cfgFile = path.join(__dirname, 'config.json');
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) { /* defaults */ }
const stripQuotes = s => String(s || '').trim().replace(/^["']+|["']+$/g, '');
const PORT = Number(process.env.PORT || cfg.port || 3001);
const EXP2_FILE = path.resolve(__dirname, stripQuotes(process.env.EXP2_DATA_PATH || cfg.exp2DataPath || '../exp2/customers.json'));
const ALTER_FILE = path.join(__dirname, 'data', 'alter.json');
fs.mkdirSync(path.dirname(ALTER_FILE), { recursive: true });
fs.mkdirSync(path.dirname(EXP2_FILE), { recursive: true });
if (!fs.existsSync(ALTER_FILE)) fs.writeFileSync(ALTER_FILE, '[]');
if (!fs.existsSync(EXP2_FILE)) fs.writeFileSync(EXP2_FILE, '[]');

// ---------- storage (always re-read: Exp 2 may have changed the file) ----------
// A missing or empty file means "no data yet". A file that exists but cannot be parsed is NEVER treated as empty:
// the request fails (503) and nothing is written, so a half-saved or hand-broken customers.json cannot be wiped.
const readJson = f => {
  let txt;
  try { txt = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  if (!txt.trim()) return [];
  let d;
  try { d = JSON.parse(txt); } catch (e) { d = undefined; }
  if (!Array.isArray(d)) { const err = new Error(`${path.basename(f)} is not valid JSON (a list of records) - fix or restore it. Nothing was changed.`); err.status = 503; throw err; }
  return d;
};
const writeJson = (f, list) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(list, null, 2)); fs.renameSync(t, f); };

// ---------- helpers ----------
const normPhone = p => String(p || '').replace(/\D/g, '').slice(-10);
const idNum = id => parseInt(String(id).replace(/\D/g, ''), 10) || 0;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const customerIdFor = (list, phone) => {
  const k = normPhone(phone);
  if (k) { const hit = list.find(r => r.customerId && normPhone(r.customer.phone) === k); if (hit) return hit.customerId; }
  return 'CUST-' + String(list.reduce((m, r) => Math.max(m, idNum(r.customerId)), 0) + 1).padStart(4, '0');
};
// Same physical limits as the designer: shelves need >= 200 mm pitch, cupboards line 3 walls.
function limitsFor(room) {
  const cabH = room.height * 0.88, area = Math.max(cabH * 0.5, cabH - 120);
  const perRun = Math.max(1, Math.floor((room.width * 0.92 + 25) / 425));
  return { maxShelves: Math.max(1, Math.floor(area / 200)), maxCupboards: perRun * 3 };
}
const ROOM_RANGE = { width: [1000, 20000], height: [1800, 6000], depth: [300, 1000] };
const checkRoom = (room, errs) => { for (const k of Object.keys(ROOM_RANGE)) { const n = Number(room[k]); if (!(n >= ROOM_RANGE[k][0] && n <= ROOM_RANGE[k][1])) errs.push(`Room ${k} must be between ${ROOM_RANGE[k][0]} and ${ROOM_RANGE[k][1]} mm.`); } };
const isPosInt = n => Number.isInteger(n) && n >= 1;
function checkCustomer(c, errs, partial) {
  const has = k => !partial || c[k] !== undefined;
  if (has('name')) { const v = String(c.name || '').trim(); if (v.length < 2 || v.length > 80 || !/\p{L}/u.test(v)) errs.push('Name must be 2-80 characters and contain letters.'); }
  if (has('phone')) { const v = String(c.phone || ''); const d = v.replace(/\D/g, ''); if (!/^[0-9+()\-. ]+$/.test(v) || d.length < 7 || d.length > 15) errs.push('Phone must have 7-15 digits (digits, + ( ) - . and spaces only).'); }
  if (has('email')) { const v = String(c.email || '').trim(); if (v && (v.length > 120 || !EMAIL_RE.test(v))) errs.push('Email is not valid.'); }
  if (has('address')) { if (String(c.address || '').trim().length > 200) errs.push('Address is too long (max 200).'); }
}
function checkRacks(cupboards, shelves, room, errs) {
  if (!isPosInt(cupboards)) errs.push('Racks (cupboards) must be a whole number of at least 1.');
  if (!isPosInt(shelves)) errs.push('Shelves must be a whole number of at least 1.');
  if (errs.length || !room) return;
  const L = limitsFor(room);
  if (cupboards > L.maxCupboards) errs.push(`At most ${L.maxCupboards} cupboards fit a ${room.width} mm wide room.`);
  if (shelves > L.maxShelves) errs.push(`At most ${L.maxShelves} shelves fit a ${room.height} mm high room.`);
}
function cleanComponents(arr, errs) {
  if (arr === undefined) return undefined;
  if (!Array.isArray(arr) || arr.length > 50) { errs.push('Components must be a list of at most 50 items.'); return undefined; }
  const out = [];
  for (const c of arr) {
    const name = String(c && c.name || '').trim();
    const qty = Number(c && c.qty);
    if (!name || name.length > 60 || !Number.isInteger(qty) || qty < 1 || qty > 999) { errs.push('Each component needs a name (max 60) and a quantity of 1-999.'); return undefined; }
    out.push({ id: String(c.id || newId()), name, qty });
  }
  return out;
}
const validRecord = r => r && typeof r === 'object' && typeof r.id === 'string' && r.customer && typeof r.customer.phone === 'string';

// One write at a time, so Update/Alter/Delete never interleave their read-modify-write.
let chain = Promise.resolve();
const serial = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
const wrap = fn => (req, res) => serial(() => fn(req, res)).catch(e => res.status(e.status || 500).json({ error: e.message }));

const logAlteration = (entries) => { if (!entries.length) return; const log = readJson(ALTER_FILE); writeJson(ALTER_FILE, log.concat(entries)); };
const diff = (before, after, keys) => {
  const ch = {};
  keys.forEach(k => { const a = JSON.stringify(before[k]), b = JSON.stringify(after[k]); if (a !== b) ch[k] = { from: before[k], to: after[k] }; });
  return ch;
};
const CUSTOMER_KEYS = ['name', 'phone', 'email', 'address'];

const app = express();
app.use((req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
// Exp 2 is just one HTML file + customers.json (no server of its own); Exp 3 serves that folder.
const EXP2_HTML = [path.join(path.dirname(EXP2_FILE), 'EXP-2.html'), path.resolve(__dirname, '..', 'exp2', 'EXP-2.html')].find(p => fs.existsSync(p)) || path.join(path.dirname(EXP2_FILE), 'EXP-2.html');
app.get(['/exp2', '/exp2/', '/exp2/EXP-2.html'], (req, res) => res.sendFile(EXP2_HTML, err => { if (err) res.status(404).send('EXP-2.html not found next to the Exp 2 data file'); }));
const EXP4_HTML = path.resolve(__dirname, '..', 'exp4', 'EXP-4.html');
app.get(['/exp4', '/exp4/', '/exp4/EXP-4.html'], (req, res) => res.sendFile(EXP4_HTML, err => { if (err) res.status(404).send('EXP-4.html not found in the exp4 folder'); }));
app.get('/', (req, res) => res.redirect('/exp-3.html'));
const bad = (res, errs, code = 400) => res.status(code).json({ error: errs[0], errors: errs });

app.get('/api/config', (req, res) => res.json({ exp2DataPath: EXP2_FILE, alterPath: ALTER_FILE }));

app.get('/api/customers', (req, res) => { res.set('Cache-Control', 'no-store'); res.json(readJson(EXP2_FILE).filter(validRecord)); });

app.get('/api/customers/:id', (req, res) => {
  const r = readJson(EXP2_FILE).find(x => x.id === req.params.id);
  r ? res.json(r) : res.status(404).json({ error: 'Record not found' });
});

// CREATE
app.post('/api/customers', wrap((req, res) => {
  const b = req.body || {}, errs = [];
  const c = b.customer || {};
  checkCustomer(c, errs, false);
  const room = b.room || {};
  if (!(room.width > 0 && room.height > 0 && room.depth > 0)) errs.push('Room width, height and depth must be positive.'); else checkRoom(room, errs);
  checkRacks(b.cupboards, b.shelvesPerCupboard, room, errs);
  if (!['open', 'closed', 'sliding', 'toplift'].includes(b.doorStyle)) errs.push('Unknown door style.');
  const comps = cleanComponents(b.components === undefined ? [] : b.components, errs);
  if (errs.length) return bad(res, errs);
  const list = readJson(Exp2());
  const rec = {
    id: newId(),
    customerId: customerIdFor(list, c.phone),
    customer: { name: String(c.name).trim(), phone: String(c.phone).trim(), email: String(c.email || '').trim(), address: String(c.address || '').trim() },
    cupboards: b.cupboards, shelvesPerCupboard: b.shelvesPerCupboard, doorStyle: b.doorStyle,
    room: { width: Number(room.width), height: Number(room.height), depth: Number(room.depth) },
    components: comps, acceptedAt: new Date().toISOString(), variation: Number(b.variation) || 1
  };
  list.unshift(rec); writeJson(EXP2_FILE, list);
  res.status(201).json(rec);
}));
function Exp2() { return EXP2_FILE; }

// UPDATE: phone, email, racks, shelves
app.patch('/api/customers/:id', wrap((req, res) => {
  const list = readJson(EXP2_FILE);
  const rec = list.find(x => x.id === req.params.id);
  if (!rec) return res.status(404).json({ error: 'Record not found' });
  const b = req.body || {}, errs = [];
  const allowed = ['phone', 'email', 'cupboards', 'shelvesPerCupboard'];
  if (!allowed.some(k => b[k] !== undefined)) return bad(res, ['Send at least one of: ' + allowed.join(', ')]);
  checkCustomer({ phone: b.phone, email: b.email }, errs, true);
  const cup = b.cupboards !== undefined ? b.cupboards : rec.cupboards;
  const shl = b.shelvesPerCupboard !== undefined ? b.shelvesPerCupboard : rec.shelvesPerCupboard;
  if (b.cupboards !== undefined || b.shelvesPerCupboard !== undefined) checkRacks(cup, shl, rec.room, errs);
  if (b.phone !== undefined) {
    const k = normPhone(b.phone);
    if (list.some(x => x.customerId !== rec.customerId && normPhone(x.customer.phone) === k)) errs.push('That phone number already belongs to another customer.');
  }
  if (errs.length) return bad(res, errs, errs[0].includes('another customer') ? 409 : 400);
  const before = { ...rec, customer: { ...rec.customer } };
  // phone and email belong to the customer, so every design of this customer gets the new value
  list.filter(x => x.customerId === rec.customerId).forEach(x => {
    if (b.phone !== undefined) x.customer.phone = String(b.phone).trim();
    if (b.email !== undefined) x.customer.email = String(b.email).trim();
  });
  rec.cupboards = cup; rec.shelvesPerCupboard = shl;
  const ch = { ...diff(before.customer, rec.customer, ['phone', 'email']), ...diff(before, rec, ['cupboards', 'shelvesPerCupboard']) };
  if (!Object.keys(ch).length) return res.json({ record: rec, changed: false });
  writeJson(EXP2_FILE, list);
  logAlteration([{ alterId: newId(), type: 'update', recordId: rec.id, customerId: rec.customerId, at: new Date().toISOString(), changes: ch }]);
  res.json({ record: rec, changed: true, changes: ch });
}));

// ALTER: full customer + rack details (+ components)
app.put('/api/customers/:id', wrap((req, res) => {
  const list = readJson(EXP2_FILE);
  const rec = list.find(x => x.id === req.params.id);
  if (!rec) return res.status(404).json({ error: 'Record not found' });
  const b = req.body || {}, errs = [];
  const c = b.customer || rec.customer;
  checkCustomer(c, errs, false);
  const room = b.room || rec.room;
  if (!(room.width > 0 && room.height > 0 && room.depth > 0)) errs.push('Room width, height and depth must be positive.'); else checkRoom(room, errs);
  const cup = b.cupboards !== undefined ? b.cupboards : rec.cupboards;
  const shl = b.shelvesPerCupboard !== undefined ? b.shelvesPerCupboard : rec.shelvesPerCupboard;
  checkRacks(cup, shl, room, errs);
  const door = b.doorStyle || rec.doorStyle;
  if (!['open', 'closed', 'sliding', 'toplift'].includes(door)) errs.push('Unknown door style.');
  const comps = cleanComponents(b.components, errs);
  const k = normPhone(c.phone);
  if (list.some(x => x.customerId !== rec.customerId && normPhone(x.customer.phone) === k)) errs.push('That phone number already belongs to another customer.');
  if (errs.length) return bad(res, errs, errs[0].includes('another customer') ? 409 : 400);
  const before = JSON.parse(JSON.stringify(rec));
  const newCust = { name: String(c.name).trim(), phone: String(c.phone).trim(), email: String(c.email || '').trim(), address: String(c.address || '').trim() };
  list.filter(x => x.customerId === rec.customerId).forEach(x => { x.customer = { ...newCust }; });
  rec.cupboards = cup; rec.shelvesPerCupboard = shl; rec.doorStyle = door;
  rec.room = { width: Number(room.width), height: Number(room.height), depth: Number(room.depth) };
  if (comps !== undefined) rec.components = comps;
  if (b.variation !== undefined) rec.variation = Number(b.variation) || rec.variation;
  rec.alteredAt = new Date().toISOString();
  const ch = { ...diff(before.customer, rec.customer, CUSTOMER_KEYS), ...diff(before, rec, ['cupboards', 'shelvesPerCupboard', 'doorStyle', 'room', 'components']) };
  if (!Object.keys(ch).length) { delete rec.alteredAt; if (before.alteredAt) rec.alteredAt = before.alteredAt; return res.json({ record: rec, changed: false }); }
  writeJson(EXP2_FILE, list);
  logAlteration([{ alterId: newId(), type: 'alter', recordId: rec.id, customerId: rec.customerId, at: rec.alteredAt, changes: ch }]);
  res.json({ record: rec, changed: true, changes: ch });
}));

// COMPONENTS
app.post('/api/customers/:id/components', wrap((req, res) => {
  const list = readJson(EXP2_FILE);
  const rec = list.find(x => x.id === req.params.id);
  if (!rec) return res.status(404).json({ error: 'Record not found' });
  const errs = [];
  const one = cleanComponents([req.body || {}], errs);
  if (errs.length) return bad(res, errs);
  const before = (rec.components || []).slice();
  rec.components = before.concat(one);
  writeJson(EXP2_FILE, list);
  logAlteration([{ alterId: newId(), type: 'component-add', recordId: rec.id, customerId: rec.customerId, at: new Date().toISOString(), changes: { components: { from: before, to: rec.components } } }]);
  res.status(201).json(rec);
}));
app.delete('/api/customers/:id/components/:cid', wrap((req, res) => {
  const list = readJson(EXP2_FILE);
  const rec = list.find(x => x.id === req.params.id);
  if (!rec) return res.status(404).json({ error: 'Record not found' });
  const before = (rec.components || []).slice();
  if (!before.some(c => c.id === req.params.cid)) return res.status(404).json({ error: 'Component not found' });
  rec.components = before.filter(c => c.id !== req.params.cid);
  writeJson(EXP2_FILE, list);
  logAlteration([{ alterId: newId(), type: 'component-remove', recordId: rec.id, customerId: rec.customerId, at: new Date().toISOString(), changes: { components: { from: before, to: rec.components } } }]);
  res.json(rec);
}));

// DELETE one record (record id) or every record of a customer (CUST-0001). Purges alter.json too.
app.delete('/api/customers/:id', wrap((req, res) => {
  const list = readJson(EXP2_FILE);
  const key = req.params.id;
  const byCustomer = /^CUST-\d+$/i.test(key);
  const doomed = list.filter(r => byCustomer ? String(r.customerId).toUpperCase() === key.toUpperCase() : r.id === key);
  if (!doomed.length) return res.status(404).json({ error: 'Record not found' });
  const ids = new Set(doomed.map(r => r.id)), custIds = new Set(doomed.map(r => r.customerId));
  writeJson(EXP2_FILE, list.filter(r => !ids.has(r.id)));
  const remainingCust = new Set(readJson(EXP2_FILE).map(r => r.customerId));
  // drop log entries of the deleted records, and of any customer that has no record left
  const log = readJson(ALTER_FILE).filter(e => !ids.has(e.recordId) && !(custIds.has(e.customerId) && !remainingCust.has(e.customerId)));
  writeJson(ALTER_FILE, log);
  res.json({ ok: true, deleted: doomed.length, recordIds: [...ids] });
}));

app.get('/api/alterations', (req, res) => res.json(readJson(ALTER_FILE)));
app.get('/api/alterations/:id', (req, res) => res.json(readJson(ALTER_FILE).filter(e => e.recordId === req.params.id || e.customerId === req.params.id)));

app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
app.listen(PORT, () => {
  console.log(`Exp 3 running at http://localhost:${PORT}`);
  console.log(`Customer data (Exp 2 file): ${EXP2_FILE}`);
  console.log(`Alteration log:             ${ALTER_FILE}`);
});
