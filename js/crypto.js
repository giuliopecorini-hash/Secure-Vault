// Cifratura dell'archivio.
//
// Schema ("envelope encryption"):
//  - Una chiave casuale AES-256 (DEK) cifra tutti i record.
//  - La DEK viene salvata due volte, cifrata ("avvolta"):
//      1) con una chiave derivata dalla password di accesso;
//      2) con una chiave derivata dalla risposta di recupero.
//  - Le chiavi derivate si ottengono con PBKDF2-SHA256 (600.000 iterazioni).
// Né la password né la risposta vengono mai memorizzate, in chiaro o in altra forma:
// la loro correttezza si verifica solo riuscendo a decifrare la DEK (AES-GCM autenticato).

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const KDF_ITERATIONS = 600000;

export function randomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

/** Normalizza la risposta di recupero: ignora maiuscole, accenti composti diversamente e spazi in eccesso. */
export function normalizeAnswer(answer) {
  return String(answer).normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('it');
}

async function deriveKek(secret, salt, iterations) {
  const base = await subtle.importKey('raw', enc.encode(String(secret).normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey']
  );
}

export async function generateDek() {
  return subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

/** Avvolge la DEK con un segreto (password o risposta). Restituisce un oggetto serializzabile in IndexedDB. */
export async function wrapDek(dek, secret, iterations = KDF_ITERATIONS) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kek = await deriveKek(secret, salt, iterations);
  const wrapped = new Uint8Array(await subtle.wrapKey('raw', dek, kek, { name: 'AES-GCM', iv }));
  return { salt, iv, wrapped, iterations };
}

/** Restituisce la DEK oppure null se il segreto è errato. */
export async function unwrapDek(box, secret) {
  try {
    const kek = await deriveKek(secret, box.salt, box.iterations);
    return await subtle.unwrapKey(
      'raw', box.wrapped, kek, { name: 'AES-GCM', iv: box.iv },
      { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']
    );
  } catch {
    return null;
  }
}

// ---------- Face ID (passkey con estensione PRF) ----------
// La passkey, dopo il riconoscimento, restituisce un segreto di 32 byte (PRF).
// Da questo si deriva con HKDF una chiave che avvolge la stessa DEK.

export async function kekFromPrf(prfOutput, salt) {
  const base = await subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('psv-faceid-v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey']
  );
}

export async function wrapDekWithKek(dek, kek) {
  const iv = randomBytes(12);
  const wrapped = new Uint8Array(await subtle.wrapKey('raw', dek, kek, { name: 'AES-GCM', iv }));
  return { iv, wrapped };
}

export async function unwrapDekWithKek(box, kek) {
  try {
    return await subtle.unwrapKey(
      'raw', box.wrapped, kek, { name: 'AES-GCM', iv: box.iv },
      { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']
    );
  } catch {
    return null;
  }
}

export async function encryptJson(dek, value) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, dek, enc.encode(JSON.stringify(value))));
  return { iv, ct };
}

export async function decryptJson(dek, box) {
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: box.iv }, dek, box.ct);
  return JSON.parse(dec.decode(pt));
}
