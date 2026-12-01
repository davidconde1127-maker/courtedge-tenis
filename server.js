import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDataManager } from './src/dataManager.js';
import {
  estimateMatchProbability,
  evaluateBettingEdge,
  getBlendedElo,
  normalizeSurface,
  serializePlayerSummary,
} from './src/engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3030;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const dataManager = createDataManager(__dirname);

const isDirectRunForInit = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (!isDirectRunForInit) {
  dataManager.loadAll();
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Payload demasiado grande'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

function getEngineOrThrow(tourRaw) {
  const tour = String(tourRaw || 'ATP').toUpperCase() === 'WTA' ? 'WTA' : 'ATP';
  const engine = dataManager.getEngines()[tour];
  if (!engine) throw new Error(`Motor ${tour} no disponible`);
  return { tour, engine };
}

function buildMatchAnalysis(engine, playerA, playerB, params) {
  const surface = normalizeSurface(params.surface);
  const bestOf = Number(params.bestOf) === 5 ? 5 : 3;
  const pred = estimateMatchProbability(playerA, playerB, engine.h2h, { surface, bestOf });
  const betting = evaluateBettingEdge(pred, {
    nameA: playerA.name,
    nameB: playerB.name,
    oddsA: params.oddsA,
    oddsB: params.oddsB,
    bankroll: params.bankroll,
    kellyFraction: params.kellyFraction,
  });

  return {
    tour: engine.tour,
    surface,
    bestOf,
    playerA: serializePlayerSummary(playerA, surface),
    playerB: serializePlayerSummary(playerB, surface),
    prediction: {
      probA: pred.probA,
      probB: pred.probB,
      eloA: pred.eloA,
      eloB: pred.eloB,
      formA: Number((pred.formA * 100).toFixed(1)),
      formB: Number((pred.formB * 100).toFixed(1)),
      confidence: pred.confidence,
      agreedSignals: pred.agreedSignals,
      h2h: pred.h2h,
      factors: pred.factors,
    },
    betting,
  };
}

function computeBetStats(state) {
  const bets = state.bets || [];
  let wins = 0;
  let losses = 0;
  let voidCount = 0;
  let pending = 0;
  let totalStaked = 0;
  let netProfit = 0;

  for (const b of bets) {
    const stake = Number(b.stake) || 0;
    const odds = Number(b.odds) || 0;
    if (b.status === 'won') {
      wins += 1;
      totalStaked += stake;
      netProfit += stake * (odds - 1);
    } else if (b.status === 'lost') {
      losses += 1;
      totalStaked += stake;
      netProfit -= stake;
    } else if (b.status === 'void') {
      voidCount += 1;
    } else {
      pending += 1;
    }
  }

  const settled = wins + losses;
  const hitRatePct = settled > 0 ? Number(((wins / settled) * 100).toFixed(1)) : 0;
  const roiPct = totalStaked > 0 ? Number(((netProfit / totalStaked) * 100).toFixed(1)) : 0;

  return {
    totalBets: bets.length,
    wins,
    losses,
    voidCount,
    pending,
    totalStaked: Number(totalStaked.toFixed(2)),
    netProfit: Number(netProfit.toFixed(2)),
    hitRatePct,
    roiPct,
    effectiveBankroll: Number((state.bankroll + netProfit).toFixed(2)),
  };
}

function getTopPlayers(engine, surface, limit = 20, onlyChallenger = false) {
  const s = normalizeSurface(surface);
  return [...engine.players.values()]
    .filter((p) => {
      if (onlyChallenger) return (p.challengerMatches || 0) >= 8;
      return p.matches >= 12;
    })
    .sort((a, b) => getBlendedElo(b, s) - getBlendedElo(a, s))
    .slice(0, limit)
    .map((p) => serializePlayerSummary(p, s));
}

function buildRadarMatchups(engine, surface, state) {
  const s = normalizeSurface(surface);
  const top = [...engine.players.values()]
    .filter((p) => p.matches >= 15)
    .sort((a, b) => getBlendedElo(b, s) - getBlendedElo(a, s))
    .slice(0, 32);

  if (top.length < 16) return [];
  // Representative cross-tier realistic tour matchups (seeds vs qualifiers/mid-tier)
  const pairs = [
    [0, 12, 1.32, 3.55],
    [1, 18, 1.25, 4.10],
    [2, 9, 1.48, 2.70],
    [3, 22, 1.20, 4.60],
    [4, 7, 1.72, 2.15],
    [5, 25, 1.28, 3.80],
    [6, 15, 1.55, 2.48],
    [8, 29, 1.34, 3.30],
  ];

  const results = [];
  for (const [idxA, idxB, oddsA, oddsB] of pairs) {
    const pA = top[idxA];
    const pB = top[idxB];
    if (!pA || !pB) continue;
    results.push(
      buildMatchAnalysis(engine, pA, pB, {
        surface: s,
        bestOf: 3,
        oddsA,
        oddsB,
        bankroll: state.bankroll,
        kellyFraction: state.kellyFraction,
      })
    );
  }
  return results;
}

function serveStatic(reqPath, res) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Prohibido');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404);
    res.end('No encontrado');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
}

export function createAppServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      if (pathname === '/api/overview' && req.method === 'GET') {
        const { tour, engine } = getEngineOrThrow(url.searchParams.get('tour'));
        const surface = normalizeSurface(url.searchParams.get('surface'));
        const state = dataManager.readUserState();
        const engines = dataManager.getEngines();

        return sendJson(res, 200, {
          tour,
          surface,
          lastLoadedAt: dataManager.getLastLoadedAt(),
          tours: {
            ATP: {
              totalMatches: engines.ATP.totalMatchesProcessed,
              playersCount: engines.ATP.players.size,
              challengerPlayersCount: [...engines.ATP.players.values()].filter(p => (p.challengerMatches || 0) >= 5).length,
              latestDate: engines.ATP.latestDate,
              backtest: engines.ATP.backtest,
            },
            WTA: {
              totalMatches: engines.WTA.totalMatchesProcessed,
              playersCount: engines.WTA.players.size,
              challengerPlayersCount: 0,
              latestDate: engines.WTA.latestDate,
              backtest: engines.WTA.backtest,
            },
          },
          topPlayers: getTopPlayers(engine, surface, 20, url.searchParams.get('challenger') === '1'),
          settings: {
            bankroll: state.bankroll,
            kellyFraction: state.kellyFraction,
          },
          betStats: computeBetStats(state),
        });
      }

      if (pathname === '/api/players' && req.method === 'GET') {
        const { engine } = getEngineOrThrow(url.searchParams.get('tour'));
        const surface = normalizeSurface(url.searchParams.get('surface'));
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 25));

        const list = [...engine.players.values()]
          .filter((p) => {
            const challOnly = url.searchParams.get('challenger') === '1';
            if (challOnly) {
              if ((p.challengerMatches || 0) < 3) return false;
            } else {
              if (p.matches < 3) return false;
            }
            if (!q) return challOnly ? (p.challengerMatches || 0) >= 8 : p.matches >= 10;
            return p.name.toLowerCase().includes(q) || (p.ioc && p.ioc.toLowerCase().includes(q));
          })
          .sort((a, b) => {
            if (q) {
              const aStarts = a.name.toLowerCase().startsWith(q) ? 1 : 0;
              const bStarts = b.name.toLowerCase().startsWith(q) ? 1 : 0;
              if (aStarts !== bStarts) return bStarts - aStarts;
            }
            return getBlendedElo(b, surface) - getBlendedElo(a, surface);
          })
          .slice(0, limit)
          .map((p) => serializePlayerSummary(p, surface));

        return sendJson(res, 200, { players: list });
      }

      if (pathname === '/api/player' && req.method === 'GET') {
        const { engine } = getEngineOrThrow(url.searchParams.get('tour'));
        const id = url.searchParams.get('id');
        const surface = normalizeSurface(url.searchParams.get('surface'));
        const player = engine.players.get(String(id));
        if (!player) return sendJson(res, 404, { error: 'Jugador no encontrado' });
        return sendJson(res, 200, { player: serializePlayerSummary(player, surface) });
      }

      if (pathname === '/api/predict' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { engine } = getEngineOrThrow(body.tour);
        const playerA = engine.players.get(String(body.playerAId));
        const playerB = engine.players.get(String(body.playerBId));
        if (!playerA || !playerB) {
          return sendJson(res, 400, { error: 'Selecciona ambos jugadores válidos.' });
        }
        if (playerA.id === playerB.id) {
          return sendJson(res, 400, { error: 'Debes elegir dos jugadores diferentes.' });
        }
        const state = dataManager.readUserState();
        const result = buildMatchAnalysis(engine, playerA, playerB, {
          surface: body.surface,
          bestOf: body.bestOf,
          oddsA: body.oddsA,
          oddsB: body.oddsB,
          bankroll: body.bankroll || state.bankroll,
          kellyFraction: body.kellyFraction || state.kellyFraction,
        });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/radar' && req.method === 'GET') {
        const { engine } = getEngineOrThrow(url.searchParams.get('tour'));
        const surface = normalizeSurface(url.searchParams.get('surface'));
        const state = dataManager.readUserState();
        return sendJson(res, 200, {
          matchups: buildRadarMatchups(engine, surface, state),
        });
      }

      if (pathname === '/api/slate' && req.method === 'GET') {
        const state = dataManager.readUserState();
        const engines = dataManager.getEngines();
        const analyzed = [];
        for (const item of state.slate) {
          const eng = engines[item.tour === 'WTA' ? 'WTA' : 'ATP'];
          const pA = eng?.players.get(String(item.playerAId));
          const pB = eng?.players.get(String(item.playerBId));
          if (!pA || !pB) continue;
          const analysis = buildMatchAnalysis(eng, pA, pB, {
            surface: item.surface,
            bestOf: item.bestOf,
            oddsA: item.oddsA,
            oddsB: item.oddsB,
            bankroll: state.bankroll,
            kellyFraction: state.kellyFraction,
          });
          analyzed.push({ id: item.id, createdAt: item.createdAt, ...analysis });
        }
        return sendJson(res, 200, { slate: analyzed });
      }

      if (pathname === '/api/slate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const { tour, engine } = getEngineOrThrow(body.tour);
        const pA = engine.players.get(String(body.playerAId));
        const pB = engine.players.get(String(body.playerBId));
        if (!pA || !pB || pA.id === pB.id) {
          return sendJson(res, 400, { error: 'Enfrentamiento inválido para la cartelera.' });
        }
        const state = dataManager.readUserState();
        const entry = {
          id: `sl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          tour,
          playerAId: pA.id,
          playerBId: pB.id,
          surface: normalizeSurface(body.surface),
          bestOf: Number(body.bestOf) === 5 ? 5 : 3,
          oddsA: body.oddsA ? Number(body.oddsA) : null,
          oddsB: body.oddsB ? Number(body.oddsB) : null,
          createdAt: new Date().toISOString(),
        };
        state.slate.unshift(entry);
        dataManager.writeUserState(state);
        return sendJson(res, 201, { item: entry });
      }

      if (pathname === '/api/slate' && req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        const state = dataManager.readUserState();
        state.slate = state.slate.filter((item) => item.id !== id);
        dataManager.writeUserState(state);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/espn' && req.method === 'GET') {
        const events = await dataManager.fetchEspnSchedule();
        return sendJson(res, 200, { events });
      }

      if (pathname === '/api/bets' && req.method === 'GET') {
        const state = dataManager.readUserState();
        return sendJson(res, 200, {
          bets: state.bets,
          settings: {
            bankroll: state.bankroll,
            kellyFraction: state.kellyFraction,
          },
          stats: computeBetStats(state),
        });
      }

      if (pathname === '/api/bets' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const odds = Number(body.odds);
        const stake = Number(body.stake);
        if (!body.pickName || !body.matchLabel || !(odds > 1) || !(stake > 0)) {
          return sendJson(res, 400, { error: 'Datos de apuesta incompletos o inválidos.' });
        }
        const state = dataManager.readUserState();
        const bet = {
          id: `bet_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          tour: body.tour || 'ATP',
          surface: normalizeSurface(body.surface),
          matchLabel: String(body.matchLabel),
          pickName: String(body.pickName),
          modelProbPct: Number(body.modelProbPct) || null,
          odds: Number(odds.toFixed(2)),
          stake: Number(stake.toFixed(2)),
          evPct: body.evPct !== undefined && body.evPct !== null ? Number(body.evPct) : null,
          status: 'pending',
          createdAt: new Date().toISOString(),
        };
        state.bets.unshift(bet);
        dataManager.writeUserState(state);
        return sendJson(res, 201, { bet, stats: computeBetStats(state) });
      }

      if (pathname === '/api/bets' && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        const allowed = new Set(['pending', 'won', 'lost', 'void']);
        if (!body.id || !allowed.has(body.status)) {
          return sendJson(res, 400, { error: 'Estado de apuesta inválido.' });
        }
        const state = dataManager.readUserState();
        const target = state.bets.find((b) => b.id === body.id);
        if (!target) return sendJson(res, 404, { error: 'Apuesta no encontrada.' });
        target.status = body.status;
        dataManager.writeUserState(state);
        return sendJson(res, 200, { bet: target, stats: computeBetStats(state) });
      }

      if (pathname === '/api/bets' && req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        const state = dataManager.readUserState();
        state.bets = state.bets.filter((b) => b.id !== id);
        dataManager.writeUserState(state);
        return sendJson(res, 200, { ok: true, stats: computeBetStats(state) });
      }

      if (pathname === '/api/settings' && req.method === 'PUT') {
        const body = await readJsonBody(req);
        const state = dataManager.readUserState();
        if (Number(body.bankroll) > 0) state.bankroll = Number(body.bankroll);
        if (Number(body.kellyFraction) >= 0.05 && Number(body.kellyFraction) <= 1) {
          state.kellyFraction = Number(body.kellyFraction);
        }
        dataManager.writeUserState(state);
        return sendJson(res, 200, {
          settings: {
            bankroll: state.bankroll,
            kellyFraction: state.kellyFraction,
          },
          stats: computeBetStats(state),
        });
      }

      if (pathname === '/api/refresh' && req.method === 'POST') {
        const info = await dataManager.refreshRemoteDatasets();
        return sendJson(res, 200, info);
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'Endpoint no encontrado' });
      }

      return serveStatic(pathname, res);
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Error interno del servidor' });
    }
  });
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  dataManager.ensureDatasets().then(() => {
    const server = createAppServer();
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`Servidor CourtEdge Tenis activo en http://127.0.0.1:${PORT} (red local habilitada)`);
    });
  }).catch((err) => {
    console.error('Error al inicializar datos:', err);
    process.exit(1);
  });
}
