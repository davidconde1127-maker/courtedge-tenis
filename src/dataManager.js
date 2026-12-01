/**
 * Loads historical ATP/WTA CSV datasets, manages live ESPN scoreboard fetching,
 * refreshes archive CSVs on demand, and persists user slate + betting tracker state.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseCsv, sortMatchesChronologically } from './csv.js';
import { buildTourEngine } from './engine.js';

const YEARS = ['2024', '2025', '2026'];
const EXTENDED_YEARS = ['2020', '2021', '2022', '2023', '2024', '2025', '2026'];

const ARCHIVE_BASE = 'https://huggingface.co/datasets/Aneeshers/tennis-sackmann-archive/raw/main';

const ESPN_URLS = {
  ATP: 'https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard',
  WTA: 'https://site.api.espn.com/apis/site/v2/sports/tennis/wta/scoreboard',
};

const DEFAULT_USER_STATE = {
  bankroll: 1000,
  kellyFraction: 0.25,
  slate: [],
  bets: [],
};

export function createDataManager(rootDir) {
  const dataDir = path.join(rootDir, 'data');
  const stateFile = path.join(dataDir, 'user_state.json');

  const engines = {
    ATP: null,
    WTA: null,
  };
  let lastLoadedAt = null;

  function loadTourFromDisk(tour) {
    const prefix = tour.toLowerCase();
    const allRows = [];
    const seenKeys = new Set();

    // Build ordered file list: main tour files first (all years), then supplemental circuits
    // Order matters: main ATP/WTA → Challenger/ITF → Futures, all chronologically merged later
    let fileNames = [];

    if (tour === 'ATP') {
      // Main Tour 2024-2026
      fileNames = [
        ...YEARS.map((yr) => `atp_matches_${yr}.csv`),
        // Challenger + Qualifying: extended to 2020 for broader player coverage
        ...EXTENDED_YEARS.map((yr) => `atp_matches_qual_chall_${yr}.csv`),
        // ITF Futures: 2020-2026 (all active players worldwide)
        ...EXTENDED_YEARS.map((yr) => `atp_matches_futures_${yr}.csv`),
      ];
    } else {
      // WTA Main Tour
      fileNames = [
        ...YEARS.map((yr) => `wta_matches_${yr}.csv`),
        // WTA ITF/Qual: 2020-2026
        ...EXTENDED_YEARS.map((yr) => `wta_matches_qual_itf_${yr}.csv`),
      ];
    }

    for (const fileName of fileNames) {
      const filePath = path.join(dataDir, fileName);
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, 'utf8');
      const parsed = parseCsv(content);
      for (const row of parsed) {
        const dedupKey = `${row.tourney_id}|${row.match_num}|${row.winner_id}|${row.loser_id}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);
        allRows.push(row);
      }
    }
    const sorted = sortMatchesChronologically(allRows);
    engines[tour] = buildTourEngine(tour, sorted);
  }

  function loadAll() {
    fs.mkdirSync(dataDir, { recursive: true });
    loadTourFromDisk('ATP');
    loadTourFromDisk('WTA');
    lastLoadedAt = new Date().toISOString();
    return engines;
  }

  async function refreshRemoteDatasets() {
    fs.mkdirSync(dataDir, { recursive: true });
    const filesToFetch = [
      ...YEARS.map((yr) => ['atp', `atp_matches_${yr}.csv`]),
      ...EXTENDED_YEARS.map((yr) => ['atp', `atp_matches_qual_chall_${yr}.csv`]),
      ...EXTENDED_YEARS.map((yr) => ['atp', `atp_matches_futures_${yr}.csv`]),
      ...YEARS.map((yr) => ['wta', `wta_matches_${yr}.csv`]),
      ...EXTENDED_YEARS.map((yr) => ['wta', `wta_matches_qual_itf_${yr}.csv`]),
    ];
    const tasks = filesToFetch.map(([tour, filename]) => {
      const url = `${ARCHIVE_BASE}/${tour}/${filename}`;
      return fetch(url, { signal: AbortSignal.timeout(30000) }).then(async (res) => {
        if (!res.ok) throw new Error(`${filename}: HTTP ${res.status}`);
        const text = await res.text();
        if (text.length < 1000) throw new Error(`${filename}: archivo inesperado`);
        fs.writeFileSync(path.join(dataDir, filename), text, 'utf8');
        return { filename, bytes: Buffer.byteLength(text) };
      });
    });
    const updated = await Promise.all(tasks);
    loadAll();
    return { updated, lastLoadedAt };
  }

  function findPlayerByName(tour, rawName) {
    const engine = engines[tour];
    if (!engine || !rawName) return null;
    const norm = rawName.trim().toLowerCase();
    let best = null;
    for (const p of engine.players.values()) {
      const pName = p.name.toLowerCase();
      if (pName === norm) return p;
      if (pName.includes(norm) || norm.includes(pName)) {
        if (!best || p.matches > best.matches) best = p;
      }
    }
    return best;
  }

  async function fetchEspnSchedule() {
    const results = [];
    for (const tour of ['ATP', 'WTA']) {
      try {
        const res = await fetch(ESPN_URLS[tour], { signal: AbortSignal.timeout(8000) });
        if (!res.ok) continue;
        const json = await res.json();
        const events = json.events || [];
        for (const ev of events) {
          const eventName = ev.name || ev.shortName || tour;
          const eventDate = ev.date || null;
          const groupings = ev.groupings || [];
          const competitions = [
            ...(ev.competitions || []),
            ...groupings.flatMap((g) => g.competitions || []),
          ];

          if (competitions.length === 0) {
            results.push({
              tour,
              eventName,
              eventDate,
              status: ev.status?.type?.shortDetail || 'Programado',
              competitors: null,
              hasMatchups: false,
            });
            continue;
          }

          for (const comp of competitions) {
            const comps = comp.competitors || [];
            if (comps.length !== 2) continue;
            const nameA = comps[0]?.athlete?.displayName || comps[0]?.team?.displayName || '';
            const nameB = comps[1]?.athlete?.displayName || comps[1]?.team?.displayName || '';
            if (!nameA || !nameB) continue;

            const matchedA = findPlayerByName(tour, nameA);
            const matchedB = findPlayerByName(tour, nameB);
            results.push({
              tour,
              eventName,
              eventDate: comp.date || eventDate,
              status: comp.status?.type?.shortDetail || 'Programado',
              hasMatchups: true,
              playerAName: matchedA ? matchedA.name : nameA,
              playerAId: matchedA ? matchedA.id : null,
              playerBName: matchedB ? matchedB.name : nameB,
              playerBId: matchedB ? matchedB.id : null,
            });
          }
        }
      } catch (err) {
        results.push({
          tour,
          error: err.message,
          hasMatchups: false,
        });
      }
    }
    return results;
  }

  function readUserState() {
    if (!fs.existsSync(stateFile)) {
      return structuredClone(DEFAULT_USER_STATE);
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      return {
        bankroll: Number(parsed.bankroll) > 0 ? Number(parsed.bankroll) : 1000,
        kellyFraction: Number(parsed.kellyFraction) > 0 ? Number(parsed.kellyFraction) : 0.25,
        slate: Array.isArray(parsed.slate) ? parsed.slate : [],
        bets: Array.isArray(parsed.bets) ? parsed.bets : [],
      };
    } catch {
      return structuredClone(DEFAULT_USER_STATE);
    }
  }

  function writeUserState(nextState) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(nextState, null, 2), 'utf8');
    return nextState;
  }

  async function ensureDatasets() {
    fs.mkdirSync(dataDir, { recursive: true });
    const required = ['atp_matches_2026.csv', 'atp_matches_qual_chall_2026.csv', 'atp_matches_futures_2026.csv', 'wta_matches_2026.csv'];
    const missing = required.some((f) => !fs.existsSync(path.join(dataDir, f)));
    if (missing) {
      console.log('Descargando bases ATP/Challenger/Futures/WTA para arranque inicial...');
      await refreshRemoteDatasets();
    } else {
      loadAll();
    }
    return engines;
  }

  return {
    getEngines: () => engines,
    getLastLoadedAt: () => lastLoadedAt,
    loadAll,
    ensureDatasets,
    refreshRemoteDatasets,
    fetchEspnSchedule,
    readUserState,
    writeUserState,
  };
}
