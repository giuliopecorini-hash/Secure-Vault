// Personal Secure Vault — interfaccia e flussi dell'applicazione.
import * as Store from './store.js';
import { toCsv, parseCsv } from './csv.js';

const APP_VERSION = '1.1.3';
const MIN_PASSWORD = 8;
const MIN_ANSWER = 3;

// ---------- Utilità DOM ----------
const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function icon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  return svg;
}

let toastTimer = null;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

function setError(form, message) {
  $('.form-error', form).textContent = message || '';
}

/** Disabilita il pulsante durante un'operazione lenta (derivazione della chiave). */
async function busy(button, label, fn) {
  const old = [...button.childNodes];
  button.disabled = true;
  button.textContent = label;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.replaceChildren(...old);
  }
}

/** Testo per la ricerca: minuscolo e senza accenti. */
function fold(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('it');
}

const collator = new Intl.Collator('it', { sensitivity: 'base', numeric: true });

// ---------- Stato ----------
let session = null;          // Store.Session quando l'archivio è aperto
let sortOrder = 'asc';
let currentView = null;
let currentId = null;        // record in consultazione
let editing = null;          // { id|null, title, notes } valori iniziali dell'editor
let lockoutTimer = null;

// ---------- Mostra / nascondi password ----------
function setPasswordVisible(input, visible) {
  input.type = visible ? 'text' : 'password';
  const btn = input.nextElementSibling;
  btn.replaceChildren(icon(visible ? 'i-eye-off' : 'i-eye'));
  btn.setAttribute('aria-label', visible ? 'Nascondi' : 'Mostra');
}

/** Aggiunge il pulsante "occhio" a ogni campo password non ancora attrezzato. */
function addPasswordToggles(root = document) {
  for (const input of root.querySelectorAll('input[type=password]:not([data-pw])')) {
    input.dataset.pw = '1';
    // Quando il testo è visibile, iOS non deve correggerlo né mettere la maiuscola.
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    input.spellcheck = false;
    const wrap = el('div', 'pw-wrap');
    input.replaceWith(wrap);
    const btn = el('button', 'pw-toggle');
    btn.type = 'button';
    wrap.append(input, btn);
    setPasswordVisible(input, false);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      setPasswordVisible(input, input.type === 'password');
      input.focus();
    });
  }
}

/** Torna a nascondere tutte le password (cambio schermata, blocco). */
function hidePasswords(root = document) {
  for (const input of root.querySelectorAll('input[data-pw]')) {
    if (input.type !== 'password') setPasswordVisible(input, false);
  }
}

function show(id) {
  hidePasswords();
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id;
  currentView = id;
  const c = $('#' + id + ' .content');
  if (c) c.scrollTop = 0;
}

function findRecord(id) {
  return session?.records.find(r => r.id === id) || null;
}

// ---------- Finestre modali ----------
const openModals = new Set();

function openModal(build) {
  return new Promise(resolve => {
    const overlay = el('div', 'modal-overlay');
    const box = el('div', 'modal');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    overlay.append(box);
    const close = (value) => {
      if (!openModals.has(close)) return;
      openModals.delete(close);
      overlay.remove();
      resolve(value);
    };
    openModals.add(close);
    build(box, close);
    $('#modal-root').append(overlay);
    const first = box.querySelector('input');
    if (first) setTimeout(() => first.focus(), 50);
  });
}

function closeAllModals() {
  for (const close of [...openModals]) close(null);
}

function modalButton(label, cls, onClick) {
  const b = el('button', 'btn block ' + (cls || ''), label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function confirmModal({ title, message, confirmLabel = 'Conferma', danger = false }) {
  return openModal((box, close) => {
    box.append(el('h3', null, title));
    if (message) box.append(el('p', null, message));
    const buttons = el('div', 'buttons');
    buttons.append(
      modalButton(confirmLabel, danger ? 'danger' : 'primary', () => close(true)),
      modalButton('Annulla', '', () => close(false)),
    );
    box.append(buttons);
  });
}

function alertModal({ title, message }) {
  return openModal((box, close) => {
    box.append(el('h3', null, title));
    if (message) box.append(el('p', null, message));
    const buttons = el('div', 'buttons');
    buttons.append(modalButton('OK', 'primary', () => close(true)));
    box.append(buttons);
  });
}

/**
 * Modulo in finestra modale.
 * fields: [{ name, label, type='password', value, autocomplete }]
 * onSubmit(values) -> messaggio di errore oppure null per chiudere.
 */
function formModal({ title, message, notice, fields, submitLabel, busyLabel = 'Attendere…', onSubmit }) {
  return openModal((box, close) => {
    const form = el('form');
    form.noValidate = true;
    form.className = 'modal-form';
    box.append(el('h3', null, title));
    if (message) box.append(el('p', null, message));
    if (notice) box.append(el('p', 'notice', notice));
    for (const f of fields) {
      const label = el('label', null, f.label);
      const input = el('input');
      input.type = f.type || 'password';
      input.name = f.name;
      input.autocomplete = f.autocomplete || 'off';
      input.setAttribute('autocapitalize', 'off');
      input.setAttribute('autocorrect', 'off');
      input.spellcheck = false;
      if (f.value) input.value = f.value;
      label.append(input);
      form.append(label);
    }
    addPasswordToggles(form);
    const error = el('p', 'form-error');
    error.setAttribute('role', 'alert');
    form.append(error);
    const buttons = el('div', 'buttons');
    const submit = el('button', 'btn block primary', submitLabel);
    submit.type = 'submit';
    buttons.append(submit, modalButton('Annulla', '', () => close(null)));
    form.append(buttons);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      const err = await busy(submit, busyLabel, () => onSubmit(values));
      if (err) error.textContent = err;
      else close(values);
    });
    box.append(form);
  });
}

// ---------- Blocco automatico ----------
// Durante la scelta di un file o la condivisione iOS mostra un pannello di sistema:
// in quel breve intervallo il blocco viene rimandato, e applicato al termine se l'app è ancora nascosta.
let externalActive = false;
let externalTimer = null;

function beginExternal() {
  externalActive = true;
  clearTimeout(externalTimer);
  externalTimer = setTimeout(endExternal, 3 * 60_000);
}

function endExternal() {
  if (!externalActive) return;
  externalActive = false;
  clearTimeout(externalTimer);
  if (document.hidden) lock();
}

function editorDirty() {
  if (currentView !== 'view-edit' || !editing) return false;
  return $('#edit-title').value !== editing.title || $('#edit-notes').value !== editing.notes;
}

function clearSensitiveUI() {
  closeAllModals();
  $('#record-list').replaceChildren();
  $('#detail-title').textContent = '';
  $('#detail-notes').textContent = '';
  $('#search').value = '';
  for (const f of document.querySelectorAll('form')) f.reset();
  for (const f of document.querySelectorAll('.form-error')) f.textContent = '';
  $('#file-import').value = '';
  currentId = null;
  editing = null;
}

async function lock() {
  if (!session) return;
  const s = session;
  session = null;
  // Una modifica in corso viene conservata (cifrata) e riproposta al prossimo accesso.
  let draft = null;
  if (editorDirty()) {
    draft = { id: editing.id, title: $('#edit-title').value, notes: $('#edit-notes').value };
  }
  clearSensitiveUI();
  showLogin();
  if (draft) {
    s.draft = draft;
    try { await s.save(); } catch { /* best effort */ }
  }
  s.close();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && !externalActive) lock();
});
window.addEventListener('pagehide', () => { if (!externalActive) lock(); });
window.addEventListener('pageshow', (e) => { if (e.persisted && !session) showLogin(); });

// ---------- Face ID (passkey WebAuthn con estensione PRF) ----------
// Safari richiede che ogni richiesta Face ID parta direttamente da un tocco:
// per questo nessuna operazione asincrona precede le chiamate a navigator.credentials.
const RP_NAME = 'Personal Secure Vault';
let bioSupported = false;  // il dispositivo può usare Face ID con PRF
let bioInfo = null;        // { credId, prfSalt } se Face ID è attivo

async function detectBio() {
  try {
    if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) return false;
    if (!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) return false;
    if (PublicKeyCredential.getClientCapabilities) {
      const caps = await PublicKeyCredential.getClientCapabilities();
      if (caps && caps['extension:prf'] === false) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function refreshBio() {
  bioSupported = await detectBio();
  bioInfo = await Store.getBio();
}

function prfFirst(credential) {
  const r = credential?.getClientExtensionResults?.().prf?.results?.first;
  return r ? new Uint8Array(r) : null;
}

function bioCreate(userId, prfSalt) {
  return navigator.credentials.create({
    publicKey: {
      rp: { name: RP_NAME, id: location.hostname },
      user: { id: userId, name: RP_NAME, displayName: RP_NAME },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
      timeout: 60_000,
      extensions: { prf: { eval: { first: prfSalt } } },
    },
  });
}

function bioGet(credId, prfSalt) {
  return navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: credId }],
      userVerification: 'required',
      timeout: 60_000,
      extensions: { prf: { eval: { first: prfSalt } } },
    },
  });
}

function bioErrorText(err) {
  if (err?.name === 'NotAllowedError') return 'Verifica PassKey annullata o non riuscita.';
  if (err?.name === 'SecurityError') return 'PassKey non disponibile da questo indirizzo.';
  return 'PassKey non disponibile su questo dispositivo.';
}

const NO_PRF = 'Questo dispositivo non supporta lo sblocco con PassKey (su iPhone serve iOS 18 o successivo con Portachiavi iCloud attivo).';

/** Finestra con un pulsante che avvia direttamente la richiesta Face ID. action() -> messaggio di errore o null. */
function bioStepModal({ title, message, buttonLabel, action }) {
  return openModal((box, close) => {
    box.append(el('h3', null, title), el('p', null, message));
    const error = el('p', 'form-error');
    error.setAttribute('role', 'alert');
    const buttons = el('div', 'buttons');
    const go = modalButton(buttonLabel, 'primary', async () => {
      error.textContent = '';
      go.disabled = true;
      beginExternal();
      let err = null;
      try { err = await action(); } finally { endExternal(); go.disabled = false; }
      if (err) error.textContent = err;
      else close(true);
    });
    go.prepend(icon('i-face'));
    buttons.append(go, modalButton('Annulla', '', () => close(null)));
    box.append(error, buttons);
  });
}

async function enableBio() {
  const s = session;
  const ok = await formModal({
    title: 'Sblocca con PassKey',
    message: 'Inserisci la password per attivare lo sblocco con PassKey.',
    fields: [{ name: 'current', label: 'Password di accesso', autocomplete: 'current-password' }],
    submitLabel: 'Continua',
    onSubmit: async (v) => ((await s.checkPassword(v.current)) ? null : 'Password errata.'),
  });
  if (!ok || session !== s) return;
  const userId = await Store.getBioUserId();
  const prfSalt = crypto.getRandomValues(new Uint8Array(32));
  let credId = null;
  let prf = null;

  const created = await bioStepModal({
    title: 'Attiva PassKey',
    message: 'Tocca "Attiva" e conferma con lo sblocco del dispositivo. Verrà salvata una PassKey nel portachiavi.',
    buttonLabel: 'Attiva',
    action: async () => {
      try {
        const cred = await bioCreate(userId, prfSalt);
        if (cred.getClientExtensionResults().prf?.enabled === false) return NO_PRF;
        credId = new Uint8Array(cred.rawId);
        prf = prfFirst(cred);
        return null;
      } catch (err) {
        return bioErrorText(err);
      }
    },
  });
  if (!created || session !== s) return;

  // Alcune versioni di iOS restituiscono il segreto solo in fase di accesso: serve una seconda conferma.
  if (!prf) {
    const confirmed = await bioStepModal({
      title: 'Ultimo passaggio',
      message: 'Conferma ancora una volta per completare l\'attivazione della PassKey.',
      buttonLabel: 'Conferma',
      action: async () => {
        try {
          prf = prfFirst(await bioGet(credId, prfSalt));
          return prf ? null : NO_PRF;
        } catch (err) {
          return bioErrorText(err);
        }
      },
    });
    if (!confirmed || session !== s) return;
  }

  await s.enableBio(credId, prfSalt, prf);
  await refreshBio();
  renderSettings();
  toast('PassKey attivata');
}

async function disableBio() {
  const s = session;
  const ok = await confirmModal({
    title: 'Disattivare la PassKey?',
    message: `Potrai accedere solo con la password. La PassKey resta salvata nel portachiavi del dispositivo (su iPhone: app Password, voce "${location.hostname}"): se vuoi, eliminala da lì.`,
    confirmLabel: 'Disattiva',
    danger: true,
  });
  if (!ok || session !== s) return;
  await s.disableBio();
  await refreshBio();
  renderSettings();
  toast('PassKey disattivata');
}

$('#btn-faceid').addEventListener('click', async () => {
  const button = $('#btn-faceid');
  const form = $('#form-login');
  if (!bioInfo || button.disabled) return;
  setError(form, '');
  let assertion;
  try {
    assertion = await bioGet(bioInfo.credId, bioInfo.prfSalt); // nessun await prima: serve il gesto diretto
  } catch (err) {
    setError(form, bioErrorText(err) + ' Puoi accedere con la password.');
    return;
  }
  const prf = prfFirst(assertion);
  if (!prf) return setError(form, NO_PRF);
  const opened = await busy(button, 'Apertura…', () => Store.unlockWithPrf(prf));
  if (!opened) return setError(form, 'Sblocco con PassKey non riuscito. Usa la password.');
  clearInterval(lockoutTimer);
  session = opened;
  form.reset();
  await enterVault();
});

// ---------- Configurazione iniziale ----------
$('#form-setup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const v = Object.fromEntries(new FormData(form));
  if (v.password.length < MIN_PASSWORD) return setError(form, `La password deve avere almeno ${MIN_PASSWORD} caratteri.`);
  if (v.password !== v.password2) return setError(form, 'Le due password non coincidono.');
  if (!v.question.trim()) return setError(form, 'Inserisci la domanda di recupero.');
  if (v.answer.trim().length < MIN_ANSWER) return setError(form, `La risposta deve avere almeno ${MIN_ANSWER} caratteri.`);
  if (v.answer.trim().replace(/\s+/g, ' ').toLowerCase() !== v.answer2.trim().replace(/\s+/g, ' ').toLowerCase()) {
    return setError(form, 'Le due risposte non coincidono.');
  }
  setError(form, '');
  await busy($('button[type=submit]', form), 'Creazione…', async () => {
    session = await Store.setup(v.password, v.question, v.answer);
  });
  Store.requestPersistence();
  form.reset();
  toast('Archivio creato');
  await enterVault();
});

// ---------- Accesso ----------
function formatWait(ms) {
  const s = Math.ceil(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`;
}

/** Mostra il conto alla rovescia dopo troppi tentativi errati. */
async function applyLockout(form) {
  clearInterval(lockoutTimer);
  const button = $('button[type=submit]', form);
  const tick = async () => {
    const ms = await Store.lockoutRemaining();
    if (ms > 0) {
      button.disabled = true;
      setError(form, `Troppi tentativi errati. Riprova tra ${formatWait(ms)}.`);
    } else {
      clearInterval(lockoutTimer);
      button.disabled = false;
      if ($('.form-error', form).textContent.startsWith('Troppi')) setError(form, '');
    }
  };
  await tick();
  lockoutTimer = setInterval(tick, 1000);
}

async function showLogin() {
  show('view-login');
  setError($('#form-login'), '');
  await refreshBio();
  $('#btn-faceid').hidden = !(bioSupported && bioInfo);
  await applyLockout($('#form-login'));
}

$('#form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const password = form.password.value;
  if (!password) return setError(form, 'Inserisci la password.');
  let opened = null;
  try {
    opened = await busy($('button[type=submit]', form), 'Verifica…', () => Store.unlock(password));
  } catch (err) {
    if (!(err instanceof Store.LockedOutError)) throw err;
  }
  if (!opened) {
    form.password.value = '';
    setError(form, 'Password errata.');
    await applyLockout(form);
    if (!$('.form-error', form).textContent) setError(form, 'Password errata.');
    return;
  }
  clearInterval(lockoutTimer);
  session = opened;
  form.reset();
  Store.requestPersistence();
  await enterVault();
});

$('#btn-forgot').addEventListener('click', async () => {
  const form = $('#form-recover');
  form.reset();
  setError(form, '');
  $('#recover-question').textContent = await Store.getRecoveryQuestion();
  show('view-recover');
  await applyLockout(form);
});

$('#btn-recover-back').addEventListener('click', () => {
  $('#form-recover').reset();
  showLogin();
});

$('#form-recover').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const v = Object.fromEntries(new FormData(form));
  if (!v.answer.trim()) return setError(form, 'Inserisci la risposta.');
  if (v.password.length < MIN_PASSWORD) return setError(form, `La nuova password deve avere almeno ${MIN_PASSWORD} caratteri.`);
  if (v.password !== v.password2) return setError(form, 'Le due password non coincidono.');
  let opened = null;
  try {
    opened = await busy($('button[type=submit]', form), 'Verifica…', () => Store.recover(v.answer, v.password));
  } catch (err) {
    if (!(err instanceof Store.LockedOutError)) throw err;
  }
  if (!opened) {
    form.answer.value = '';
    setError(form, 'Risposta errata.');
    await applyLockout(form);
    if (!$('.form-error', form).textContent) setError(form, 'Risposta errata.');
    return;
  }
  clearInterval(lockoutTimer);
  session = opened;
  form.reset();
  toast('Password reimpostata');
  await enterVault();
});

async function enterVault() {
  sortOrder = await Store.getSortOrder();
  if (session.draft) {
    const d = session.draft;
    openEditor(d.id && findRecord(d.id) ? d.id : null, d);
    toast('Modifica non salvata ripristinata');
    return;
  }
  renderList();
  show('view-list');
}

// ---------- Elenco ----------
function renderList() {
  if (!session) return;
  const q = fold($('#search').value.trim());
  const all = session.records;
  let items = q ? all.filter(r => fold(r.title).includes(q) || fold(r.notes).includes(q)) : all.slice();
  items.sort((a, b) => collator.compare(a.title, b.title));
  if (sortOrder === 'desc') items.reverse();

  const list = $('#record-list');
  list.replaceChildren(...items.map(r => {
    const li = el('li');
    const b = el('button', 'item');
    b.type = 'button';
    b.append(el('span', null, r.title), icon('i-chev'));
    b.addEventListener('click', () => openDetail(r.id));
    li.append(b);
    return li;
  }));

  const n = all.length;
  $('#list-count').textContent = q
    ? `${items.length} di ${n} record`
    : `${n} record`;
  const empty = $('#list-empty');
  empty.hidden = items.length > 0;
  empty.textContent = n === 0
    ? 'Nessun record. Tocca + per aggiungerne uno, oppure importa un CSV dalle Impostazioni.'
    : 'Nessun risultato.';
}

$('#search').addEventListener('input', renderList);
$('#btn-new').addEventListener('click', () => openEditor(null));
$('#btn-settings').addEventListener('click', openSettings);
$('#btn-lock').addEventListener('click', lock);

// ---------- Consultazione ----------
function openDetail(id) {
  const r = findRecord(id);
  if (!r) { renderList(); show('view-list'); return; }
  currentId = id;
  $('#detail-title').textContent = r.title;
  const notes = $('#detail-notes');
  notes.textContent = r.notes || 'Nessuna nota';
  notes.classList.toggle('muted', !r.notes);
  show('view-detail');
}

$('#btn-detail-back').addEventListener('click', () => {
  currentId = null;
  $('#detail-notes').textContent = '';
  renderList();
  show('view-list');
});

$('#btn-edit').addEventListener('click', () => openEditor(currentId));

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'sr-only';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

$('#btn-copy').addEventListener('click', async () => {
  const r = findRecord(currentId);
  if (!r) return;
  const selection = String(window.getSelection() || '');
  const notesEl = $('#detail-notes');
  const partial = selection && notesEl.contains(window.getSelection().anchorNode);
  const ok = await copyText(partial ? selection : r.notes);
  toast(ok ? (partial ? 'Selezione copiata' : 'Note copiate') : 'Copia non riuscita');
});

$('#btn-dup').addEventListener('click', async () => {
  const r = findRecord(currentId);
  if (!r) return;
  const now = Date.now();
  const copy = { id: Store.newId(), title: `${r.title} (copia)`, notes: r.notes, created: now, updated: now };
  session.records.push(copy);
  await session.save();
  openDetail(copy.id);
  toast('Record duplicato');
});

$('#btn-delete').addEventListener('click', async () => {
  const r = findRecord(currentId);
  if (!r) return;
  const ok = await confirmModal({
    title: 'Eliminare il record?',
    message: `"${r.title}" verrà eliminato definitivamente.`,
    confirmLabel: 'Elimina',
    danger: true,
  });
  if (!ok || !session) return;
  session.records = session.records.filter(x => x.id !== r.id);
  await session.save();
  currentId = null;
  renderList();
  show('view-list');
  toast('Record eliminato');
});

// ---------- Creazione / modifica ----------
function openEditor(id, draft = null) {
  const r = id ? findRecord(id) : null;
  editing = { id: r ? r.id : null, title: r ? r.title : '', notes: r ? r.notes : '' };
  $('#edit-heading').textContent = r ? 'Modifica' : 'Nuovo record';
  $('#edit-title').value = draft ? draft.title : editing.title;
  $('#edit-notes').value = draft ? draft.notes : editing.notes;
  setError($('#form-edit'), '');
  show('view-edit');
  if (!r && !draft) setTimeout(() => $('#edit-title').focus(), 50);
}

$('#form-edit').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!session || !editing) return;
  const title = $('#edit-title').value.trim();
  const notes = $('#edit-notes').value;
  if (!title) return setError(e.currentTarget, 'Il titolo è obbligatorio.');
  const now = Date.now();
  let id = editing.id;
  const existing = id ? findRecord(id) : null;
  if (existing) {
    existing.title = title;
    existing.notes = notes;
    existing.updated = now;
  } else {
    id = Store.newId();
    session.records.push({ id, title, notes, created: now, updated: now });
  }
  session.draft = null;
  await session.save();
  editing = null;
  openDetail(id);
  toast('Salvato');
});

$('#btn-edit-cancel').addEventListener('click', async () => {
  if (editorDirty()) {
    const ok = await confirmModal({ title: 'Annullare le modifiche?', message: 'Le modifiche non salvate andranno perse.', confirmLabel: 'Annulla modifiche', danger: true });
    if (!ok || !session) return;
  }
  const id = editing?.id;
  editing = null;
  if (session.draft) { session.draft = null; await session.save(); }
  if (id && findRecord(id)) openDetail(id);
  else { renderList(); show('view-list'); }
});

// ---------- Impostazioni ----------
function renderSettings() {
  for (const b of document.querySelectorAll('.segmented button')) {
    b.setAttribute('aria-checked', String(b.dataset.sort === sortOrder));
  }
  $('#btn-faceid-toggle').hidden = !(bioSupported || bioInfo);
  $('#faceid-state').textContent = bioInfo ? 'Attivo' : 'Non attivo';
  const n = session.records.length;
  $('#settings-info').textContent =
    `${n} record · Versione ${APP_VERSION}\nI dati sono cifrati e salvati solo su questo dispositivo.`;
}

async function openSettings() {
  await refreshBio();
  if (!session) return;
  renderSettings();
  show('view-settings');
}

$('#btn-faceid-toggle').addEventListener('click', () => (bioInfo ? disableBio() : enableBio()));

$('#btn-settings-back').addEventListener('click', () => { renderList(); show('view-list'); });
$('#btn-lock2').addEventListener('click', lock);

for (const b of document.querySelectorAll('.segmented button')) {
  b.addEventListener('click', async () => {
    sortOrder = b.dataset.sort;
    await Store.setSortOrder(sortOrder);
    renderSettings();
  });
}

$('#btn-change-pw').addEventListener('click', async () => {
  const s = session;
  const done = await formModal({
    title: 'Cambia password',
    fields: [
      { name: 'current', label: 'Password attuale', autocomplete: 'current-password' },
      { name: 'password', label: 'Nuova password', autocomplete: 'new-password' },
      { name: 'password2', label: 'Conferma nuova password', autocomplete: 'new-password' },
    ],
    submitLabel: 'Cambia password',
    onSubmit: async (v) => {
      if (v.password.length < MIN_PASSWORD) return `La nuova password deve avere almeno ${MIN_PASSWORD} caratteri.`;
      if (v.password !== v.password2) return 'Le due password non coincidono.';
      if (!(await s.checkPassword(v.current))) return 'La password attuale non è corretta.';
      await s.changePassword(v.password);
      return null;
    },
  });
  if (done) toast('Password cambiata');
});

$('#btn-change-rec').addEventListener('click', async () => {
  const s = session;
  const done = await formModal({
    title: 'Domanda di recupero',
    message: 'Imposta una nuova domanda e una nuova risposta.',
    fields: [
      { name: 'current', label: 'Password attuale', autocomplete: 'current-password' },
      { name: 'question', label: 'Domanda', type: 'text', value: await Store.getRecoveryQuestion() },
      { name: 'answer', label: 'Risposta' },
      { name: 'answer2', label: 'Conferma risposta' },
    ],
    submitLabel: 'Salva',
    onSubmit: async (v) => {
      if (!v.question.trim()) return 'Inserisci la domanda.';
      if (v.answer.trim().length < MIN_ANSWER) return `La risposta deve avere almeno ${MIN_ANSWER} caratteri.`;
      const norm = (x) => x.trim().replace(/\s+/g, ' ').toLowerCase();
      if (norm(v.answer) !== norm(v.answer2)) return 'Le due risposte non coincidono.';
      if (!(await s.checkPassword(v.current))) return 'La password attuale non è corretta.';
      await s.changeRecovery(v.question, v.answer);
      return null;
    },
  });
  if (done) toast('Domanda di recupero aggiornata');
});

// ---------- Importazione CSV ----------
const fileInput = $('#file-import');

$('#btn-import').addEventListener('click', () => {
  fileInput.value = '';
  beginExternal();
  fileInput.click();
});
fileInput.addEventListener('cancel', endExternal);
fileInput.addEventListener('change', async () => {
  endExternal();
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file || !session) return;
  await importFile(file);
});

/** Legge il file come UTF-8; se non valido, ripiega su Windows-1252 (vecchi CSV di Excel). */
async function readText(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

function askDuplicate(title) {
  return openModal((box, close) => {
    box.append(el('h3', null, 'Titolo già presente'));
    box.append(el('p', null, `"${title}" esiste già nell'archivio. Cosa vuoi fare?`));
    const label = el('label', 'check');
    const all = el('input');
    all.type = 'checkbox';
    label.append(all, document.createTextNode('Applica a tutti i duplicati successivi'));
    box.append(label);
    const buttons = el('div', 'buttons');
    const pick = (action) => () => close({ action, all: all.checked });
    buttons.append(
      modalButton('Mantieni entrambi', 'primary', pick('keep')),
      modalButton('Sostituisci esistente', '', pick('replace')),
      modalButton('Ignora importato', '', pick('skip')),
    );
    box.append(buttons);
  });
}

async function importFile(file) {
  let incoming;
  try {
    incoming = parseCsv(await readText(file));
  } catch (err) {
    await alertModal({ title: 'Importazione non riuscita', message: err.message || 'File non leggibile.' });
    return;
  }
  if (!incoming.length) {
    await alertModal({ title: 'Nessun record', message: 'Il file non contiene record da importare.' });
    return;
  }
  const ok = await confirmModal({
    title: 'Importa CSV',
    message: `Nel file "${file.name}" sono stati identificati ${incoming.length} record. Procedere con l'importazione?`,
    confirmLabel: `Importa ${incoming.length} record`,
  });
  if (!ok || !session) return;

  const s = session;
  const byTitle = new Map();
  for (const r of s.records) {
    const k = fold(r.title.trim());
    if (!byTitle.has(k)) byTitle.set(k, r);
  }
  let added = 0, replaced = 0, skipped = 0;
  let applyAll = null;
  const now = Date.now();
  const additions = [];
  for (const rec of incoming) {
    const existing = byTitle.get(fold(rec.title.trim()));
    let action = 'keep';
    if (existing) {
      if (applyAll) action = applyAll;
      else {
        const choice = await askDuplicate(rec.title);
        if (!choice || session !== s) return; // annullato (es. app bloccata): nessuna modifica salvata
        action = choice.action;
        if (choice.all) applyAll = action;
      }
    }
    if (action === 'replace') {
      existing.title = rec.title;
      existing.notes = rec.notes;
      existing.updated = now;
      replaced++;
    } else if (action === 'skip') {
      skipped++;
    } else {
      additions.push({ id: Store.newId(), title: rec.title, notes: rec.notes, created: now, updated: now });
      added++;
    }
  }
  s.records.push(...additions);
  await s.save();
  renderSettings();
  const parts = [`${added} aggiunti`];
  if (replaced) parts.push(`${replaced} sostituiti`);
  if (skipped) parts.push(`${skipped} ignorati`);
  await alertModal({ title: 'Importazione completata', message: parts.join(', ') + '.' });
}

// ---------- Esportazione CSV ----------
function exportFileName() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `PersonalSecureVault_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.csv`;
}

function download(file) {
  const url = URL.createObjectURL(file);
  const a = el('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function deliver(file) {
  const preferShare = navigator.canShare && matchMedia('(pointer: coarse)').matches && navigator.canShare({ files: [file] });
  if (preferShare) {
    beginExternal();
    try {
      await navigator.share({ files: [file], title: file.name });
      return true;
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
      download(file);
      return true;
    } finally {
      endExternal();
    }
  }
  download(file);
  return true;
}

$('#btn-export').addEventListener('click', async () => {
  const s = session;
  if (!s.records.length) {
    await alertModal({ title: 'Nessun record', message: "L'archivio è vuoto: non c'è nulla da esportare." });
    return;
  }
  const ok = await formModal({
    title: 'Esporta CSV',
    notice: 'Attenzione: il file CSV contiene tutte le informazioni in formato leggibile, senza cifratura. Conservalo in un luogo sicuro ed eliminalo quando non serve più.',
    fields: [{ name: 'current', label: 'Password di accesso', autocomplete: 'current-password' }],
    submitLabel: 'Continua',
    onSubmit: async (v) => ((await s.checkPassword(v.current)) ? null : 'Password errata.'),
  });
  if (!ok || session !== s) return;

  const sorted = s.records.slice().sort((a, b) => collator.compare(a.title, b.title));
  const file = new File([toCsv(sorted)], exportFileName(), { type: 'text/csv' });
  // Secondo tocco: iOS richiede un gesto diretto dell'utente per aprire "Condividi / Salva su File".
  await openModal((box, close) => {
    box.append(el('h3', null, 'File pronto'));
    box.append(el('p', null, `${sorted.length} record in "${file.name}". Scegli dove salvarlo (ad esempio File → iCloud Drive).`));
    const buttons = el('div', 'buttons');
    buttons.append(
      modalButton('Salva file', 'primary', async () => {
        const done = await deliver(file);
        if (done) { close(true); toast('Esportazione completata'); }
      }),
      modalButton('Chiudi', '', () => close(false)),
    );
    box.append(buttons);
  });
});

// ---------- Avvio ----------
async function init() {
  addPasswordToggles();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  try {
    if (await Store.isConfigured()) await showLogin();
    else show('view-setup');
  } catch {
    document.body.replaceChildren(el('p', 'empty', "Impossibile accedere all'archivio locale. Apri l'app da Safari (non in navigazione privata)."));
  }
}

init();
