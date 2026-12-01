/**
 * Lightweight RFC-4180 CSV parser and chronological tennis match sorter.
 */

const ROUND_ORDER = {
  Q1: -3,
  Q2: -2,
  Q3: -1,
  RR: 1,
  R128: 2,
  R64: 3,
  R32: 4,
  R16: 5,
  QF: 6,
  SF: 7,
  BR: 8,
  F: 9,
};

/**
 * Splits a single CSV line handling double-quoted fields and escaped quotes.
 * @param {string} line
 * @returns {string[]}
 */
export function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/**
 * Parses raw CSV text into an array of row objects keyed by header names.
 * @param {string} text
 * @returns {Array<Record<string, string>>}
 */
export function parseCsv(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]).map((h) => h.trim());
  const rows = [];

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    const values = parseCsvLine(line);
    const row = {};
    for (let j = 0; j < headers.length; j += 1) {
      row[headers[j]] = values[j] !== undefined ? values[j] : '';
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Sorts tennis match rows in strict chronological order so ELO updates
 * and out-of-sample 2026 backtesting have zero lookahead bias.
 * @param {Array<Record<string, string>>} matches
 */
export function sortMatchesChronologically(matches) {
  return [...matches].sort((a, b) => {
    const dateA = Number(a.tourney_date) || 0;
    const dateB = Number(b.tourney_date) || 0;
    if (dateA !== dateB) return dateA - dateB;

    const idA = a.tourney_id || '';
    const idB = b.tourney_id || '';
    if (idA !== idB) return idA.localeCompare(idB);

    const roundA = ROUND_ORDER[a.round] || 0;
    const roundB = ROUND_ORDER[b.round] || 0;
    if (roundA !== roundB) return roundA - roundB;

    return (Number(a.match_num) || 0) - (Number(b.match_num) || 0);
  });
}
