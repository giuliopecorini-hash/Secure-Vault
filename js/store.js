// Archiviazione locale (IndexedDB) e logica del vault.
// Nulla viene mai inviato in rete.

import {
  generateDek, wrapDek, unwrapDek, encryptJson, decryptJson, normalizeAnswer,
  kekFromPrf, wrapDekWithKek, unwrapDekWithKek, randomBytes,
} from './crypto.js';

const DB_NAME = 'personal-secure-vault';
const STORE = 'kv';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbPromise = null;
function db() {
  if (!dbPromise) dbPromise = openDb();
  return dbPromise;
}

async function get(key) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putMany(entries) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    const os = tx.objectStore(STORE);
    for (const [k, v] of Object.entries(entries)) os.put(v, k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// ---------- Protezione dai tentativi ripetuti ----------
// Dopo 5 errori consecutivi: attesa di 30 s, che raddoppia a ogni ulteriore errore (max 15 min).
const FREE_ATTEMPTS = 5;
const BASE_DELAY = 30_000;
const MAX_DELAY = 15 * 60_000;

async function getMeta() {
  return (await get('meta')) || null;
}

export async function lockoutRemaining() {
  const meta = await getMeta();
  if (!meta || !meta.lockUntil) return 0;
  return Math.max(0, meta.lockUntil - Date.now());
}

async function registerFailure(meta) {
  meta.failCount = (meta.failCount || 0) + 1;
  if (meta.failCount >= FREE_ATTEMPTS) {
    const delay = Math.min(BASE_DELAY * 2 ** (meta.failCount - FREE_ATTEMPTS), MAX_DELAY);
    meta.lockUntil = Date.now() + delay;
  }
  await putMany({ meta });
}

async function registerSuccess(meta) {
  if (meta.failCount || meta.lockUntil) {
    meta.failCount = 0;
    meta.lockUntil = 0;
    await putMany({ meta });
  }
}

// ---------- API pubblica ----------

export async function isConfigured() {
  return !!(await getMeta());
}

export async function getRecoveryQuestion() {
  return (await getMeta())?.question ?? '';
}

export async function getSortOrder() {
  return (await getMeta())?.sort === 'desc' ? 'desc' : 'asc';
}

export async function setSortOrder(order) {
  const meta = await getMeta();
  meta.sort = order === 'desc' ? 'desc' : 'asc';
  await putMany({ meta });
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
  } catch { /* non supportato: si procede comunque */ }
}

/** Prima configurazione. Restituisce una sessione aperta. */
export async function setup(password, question, answer) {
  const dek = await generateDek();
  const meta = {
    version: 1,
    question: question.trim(),
    pw: await wrapDek(dek, password),
    rec: await wrapDek(dek, normalizeAnswer(answer)),
    sort: 'asc',
    failCount: 0,
    lockUntil: 0,
  };
  const vault = await encryptJson(dek, { records: [], draft: null });
  await putMany({ meta, vault });
  return new Session(dek, { records: [], draft: null });
}

export class LockedOutError extends Error {
  constructor(ms) { super('locked'); this.ms = ms; }
}

async function openWith(boxName, secret) {
  const meta = await getMeta();
  const wait = meta.lockUntil ? meta.lockUntil - Date.now() : 0;
  if (wait > 0) throw new LockedOutError(wait);
  const dek = await unwrapDek(meta[boxName], secret);
  if (!dek) {
    await registerFailure(meta);
    return null;
  }
  await registerSuccess(meta);
  const data = await decryptJson(dek, await get('vault'));
  return new Session(dek, data);
}

/** Accesso con password. null se errata; LockedOutError se in attesa. */
export function unlock(password) {
  return openWith('pw', password);
}

/** Recupero: verifica la risposta e imposta una nuova password. */
export async function recover(answer, newPassword) {
  const session = await openWith('rec', normalizeAnswer(answer));
  if (!session) return null;
  await session.changePassword(newPassword);
  return session;
}

// ---------- Face ID ----------

/** Dati pubblici della passkey (non segreti), o null se Face ID non è attivo. */
export async function getBio() {
  const meta = await getMeta();
  return meta?.bio ? { credId: meta.bio.credId, prfSalt: meta.bio.prfSalt } : null;
}

/** Identificativo stabile dell'utente per la passkey (così una riattivazione sostituisce la passkey precedente). */
export async function getBioUserId() {
  const meta = await getMeta();
  if (!meta.bioUserId) {
    meta.bioUserId = randomBytes(16);
    await putMany({ meta });
  }
  return meta.bioUserId;
}

/** Accesso con il segreto restituito dalla passkey dopo Face ID. null se non valido. */
export async function unlockWithPrf(prfOutput) {
  const meta = await getMeta();
  if (!meta?.bio) return null;
  const dek = await unwrapDekWithKek(meta.bio.box, await kekFromPrf(prfOutput, meta.bio.hkdfSalt));
  if (!dek) return null;
  await registerSuccess(meta);
  const data = await decryptJson(dek, await get('vault'));
  return new Session(dek, data);
}

/** Sessione aperta: tiene in memoria la chiave e i record decifrati. */
export class Session {
  constructor(dek, data) {
    this.dek = dek;
    this.records = Array.isArray(data.records) ? data.records : [];
    this.draft = data.draft || null;
  }

  async save() {
    const vault = await encryptJson(this.dek, { records: this.records, draft: this.draft });
    await putMany({ vault });
  }

  /** Verifica la password corrente senza modificare i contatori (utente già autenticato). */
  async checkPassword(password) {
    const meta = await getMeta();
    return !!(await unwrapDek(meta.pw, password));
  }

  async changePassword(newPassword) {
    const meta = await getMeta();
    meta.pw = await wrapDek(this.dek, newPassword);
    await putMany({ meta });
  }

  async changeRecovery(question, answer) {
    const meta = await getMeta();
    meta.question = question.trim();
    meta.rec = await wrapDek(this.dek, normalizeAnswer(answer));
    await putMany({ meta });
  }

  async enableBio(credId, prfSalt, prfOutput) {
    const meta = await getMeta();
    const hkdfSalt = randomBytes(16);
    const box = await wrapDekWithKek(this.dek, await kekFromPrf(prfOutput, hkdfSalt));
    meta.bio = { credId, prfSalt, hkdfSalt, box };
    await putMany({ meta });
  }

  async disableBio() {
    const meta = await getMeta();
    delete meta.bio;
    await putMany({ meta });
  }

  close() {
    this.dek = null;
    this.records = [];
    this.draft = null;
  }
}

export function newId() {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}
