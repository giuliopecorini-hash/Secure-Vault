// Importazione / esportazione CSV (RFC 4180), colonne: Title, Notes.
// - UTF-8 con BOM in esportazione (Excel legge correttamente gli accenti).
// - Supporto per testi multilinea, virgole, virgolette, caratteri speciali.
// - In importazione accetta anche il punto e virgola come separatore
//   (Excel in italiano salva i CSV così).

const BOM = '﻿';

function quote(value) {
  return '"' + String(value ?? '').replace(/"/g, '""') + '"';
}

/** records: [{title, notes}] -> testo CSV */
export function toCsv(records) {
  const lines = ['Title,Notes'];
  for (const r of records) lines.push(quote(r.title) + ',' + quote(r.notes));
  return BOM + lines.join('\r\n') + '\r\n';
}

/** Suddivide il testo in righe di campi, rispettando le virgolette. */
function parseRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQuotes = true; i++; continue; }
    if (ch === delimiter) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
      if (ch === '\r' && text[i + 1] === '\n') i++;
      i++; continue;
    }
    field += ch; i++;
  }
  if (inQuotes) throw new Error('Il file contiene virgolette non chiuse.');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0];
  return firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
}

/**
 * testo CSV -> [{title, notes}]
 * Lancia un Error con messaggio leggibile se il formato non è valido.
 */
export function parseCsv(text) {
  if (text.startsWith(BOM)) text = text.slice(1);
  if (!text.trim()) throw new Error('Il file è vuoto.');
  const rows = parseRows(text, detectDelimiter(text));
  const header = rows.shift().map(h => h.trim().toLowerCase());
  const ti = header.indexOf('title');
  const ni = header.indexOf('notes');
  if (ti === -1 || ni === -1) {
    throw new Error('Intestazione non valida: la prima riga deve essere "Title,Notes".');
  }
  const out = [];
  for (const r of rows) {
    if (r.length === 1 && r[0].trim() === '') continue; // riga vuota
    const title = (r[ti] ?? '').trim();
    const notes = (r[ni] ?? '').replace(/\r\n?/g, '\n');
    if (!title && !notes.trim()) continue;
    out.push({ title: title || 'Senza titolo', notes });
  }
  return out;
}
