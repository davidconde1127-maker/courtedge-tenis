/**
 * Tennis ELO, serve/return profile, H2H, out-of-sample backtest,
 * and calibrated matchup probability + value-betting engine.
 */

export const SURFACES = ['Hard', 'Clay', 'Grass'];

const LEVEL_K_FACTOR = {
  G: 38,  // Grand Slam
  F: 36,  // Tour Finals
  M: 32,  // Masters 1000 / WTA 1000
  PM: 32, // Premier Mandatory
  P: 28,  // Premier
  A: 26,  // ATP 500 / 250
  I: 26,  // International
  C: 22,  // ATP Challenger
  D: 20,  // Davis / BJK Cup
  Q: 18,  // Qualifying
  S: 18,  // Satellites / Entry
};

const BASE_ELO = 1500;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function logit(p) {
  const safe = clamp(p, 0.005, 0.995);
  return Math.log(safe / (1 - safe));
}

function sigmoid(z) {
  return 1 / (1 + Math.exp(-z));
}

export function normalizeSurface(raw) {
  if (!raw) return 'Hard';
  const s = raw.trim().toLowerCase();
  if (s === 'clay') return 'Clay';
  if (s === 'grass') return 'Grass';
  return 'Hard'; // Hard, Carpet, or blank fallback
}

function numOrNull(val) {
  if (val === '' || val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function isWalkover(score) {
  if (!score) return false;
  const upper = score.toUpperCase();
  return upper.includes('W/O') || upper.includes('DEF');
}

function createPlayer(id, name, hand, ioc, ht, age) {
  return {
    id,
    name,
    hand: hand || 'U',
    ioc: ioc || '',
    ht: numOrNull(ht),
    age: numOrNull(age),
    elo: BASE_ELO,
    surfaceElo: { Hard: BASE_ELO, Clay: BASE_ELO, Grass: BASE_ELO },
    matches: 0,
    wins: 0,
    challengerMatches: 0,
    surfaceMatches: { Hard: 0, Clay: 0, Grass: 0 },
    surfaceWins: { Hard: 0, Clay: 0, Grass: 0 },
    recent: [], // { won, surface, date, tourney, oppName, oppElo, score, round }
    serveAgg: { svpt: 0, firstIn: 0, firstWon: 0, secondWon: 0, bpSaved: 0, bpFaced: 0, ace: 0, df: 0, count: 0 },
    returnAgg: { oppSvpt: 0, oppFirstWon: 0, oppSecondWon: 0, bpConv: 0, bpChances: 0, count: 0 },
    rank: null,
    rankPoints: null,
    lastMatchDate: null,
  };
}

function ensurePlayer(playersMap, id, name, hand, ioc, ht, age) {
  let p = playersMap.get(id);
  if (!p) {
    p = createPlayer(id, name, hand, ioc, ht, age);
    playersMap.set(id, p);
  } else {
    if (name) p.name = name;
    if (hand && hand !== 'U') p.hand = hand;
    if (ioc) p.ioc = ioc;
    if (numOrNull(ht)) p.ht = numOrNull(ht);
    if (numOrNull(age)) p.age = numOrNull(age);
  }
  return p;
}

export function getBlendedElo(player, surface) {
  const s = normalizeSurface(surface);
  const sMatches = player.surfaceMatches[s] || 0;
  const weight = Math.min(0.65, sMatches / 22);
  return weight * player.surfaceElo[s] + (1 - weight) * player.elo;
}

function getRecentFormRate(player, surface) {
  const list = player.recent;
  if (list.length === 0) return 0.5;

  let weightedWins = 0;
  let totalWeight = 0;
  // Most recent matches weigh more; matching surface gets extra weight
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const idxFromEnd = list.length - 1 - i;
    if (idxFromEnd >= 12) break;
    const item = list[i];
    const recencyW = Math.exp(-idxFromEnd * 0.14);
    const surfW = item.surface === surface ? 1.35 : 0.9;
    // Slight quality adjustment based on opponent ELO
    const oppQuality = clamp(1 + (item.oppElo - BASE_ELO) / 600, 0.7, 1.35);
    const w = recencyW * surfW;
    totalWeight += w;
    if (item.won) weightedWins += w * oppQuality;
  }
  return totalWeight > 0 ? clamp(weightedWins / totalWeight, 0.08, 0.92) : 0.5;
}

export function getServeReturnStats(player) {
  const s = player.serveAgg;
  const r = player.returnAgg;

  const firstServeInPct = s.svpt > 0 ? s.firstIn / s.svpt : 0.61;
  const firstServeWonPct = s.firstIn > 0 ? s.firstWon / s.firstIn : 0.71;
  const secondPtTotal = s.svpt - s.firstIn;
  const secondServeWonPct = secondPtTotal > 0 ? s.secondWon / secondPtTotal : 0.50;
  const servePtsWonPct = s.svpt > 0 ? (s.firstWon + s.secondWon) / s.svpt : 0.625;
  const bpSavedPct = s.bpFaced > 0 ? s.bpSaved / s.bpFaced : 0.61;
  const acePerMatch = s.count > 0 ? s.ace / s.count : 0;
  const dfPerMatch = s.count > 0 ? s.df / s.count : 0;

  const returnPtsWonPct = r.oppSvpt > 0
    ? (r.oppSvpt - r.oppFirstWon - r.oppSecondWon) / r.oppSvpt
    : 0.375;
  const bpConvertPct = r.bpChances > 0 ? r.bpConv / r.bpChances : 0.39;

  return {
    sampleMatches: s.count,
    firstServeInPct,
    firstServeWonPct,
    secondServeWonPct,
    servePtsWonPct,
    bpSavedPct,
    acePerMatch,
    dfPerMatch,
    returnPtsWonPct,
    bpConvertPct,
    dominanceRatio: returnPtsWonPct > 0 && servePtsWonPct < 1
      ? returnPtsWonPct / (1 - servePtsWonPct)
      : 1.0,
  };
}

/**
 * Converts a Best-of-3 match win probability into a Best-of-5 match win probability
 * by inverting p3 = p^2 * (3 - 2p) to get implied set probability p,
 * then evaluating p5 = p^3 * (1 + 3(1-p) + 6(1-p)^2).
 */
export function convertBo3ToBo5(p3) {
  const target = clamp(p3, 0.005, 0.995);
  let lo = 0.001;
  let hi = 0.999;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    const f = mid * mid * (3 - 2 * mid);
    if (f < target) lo = mid;
    else hi = mid;
  }
  const pSet = (lo + hi) / 2;
  const q = 1 - pSet;
  return clamp(pSet * pSet * pSet * (1 + 3 * q + 6 * q * q), 0.005, 0.995);
}

function getH2HKey(idA, idB) {
  return idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`;
}

function getH2HRecord(h2hMap, idA, idB) {
  const key = getH2HKey(idA, idB);
  const rec = h2hMap.get(key);
  if (!rec) {
    return {
      winsA: 0,
      winsB: 0,
      surface: { Hard: [0, 0], Clay: [0, 0], Grass: [0, 0] },
    };
  }
  const aIsFirst = idA < idB;
  const winsA = aIsFirst ? rec.firstWins : rec.secondWins;
  const winsB = aIsFirst ? rec.secondWins : rec.firstWins;
  const surface = {};
  for (const s of SURFACES) {
    const [w1, w2] = rec.surface[s];
    surface[s] = aIsFirst ? [w1, w2] : [w2, w1];
  }
  return { winsA, winsB, surface };
}

function updateH2H(h2hMap, winnerId, loserId, surface) {
  const key = getH2HKey(winnerId, loserId);
  let rec = h2hMap.get(key);
  if (!rec) {
    rec = {
      firstWins: 0,
      secondWins: 0,
      surface: { Hard: [0, 0], Clay: [0, 0], Grass: [0, 0] },
    };
    h2hMap.set(key, rec);
  }
  if (winnerId < loserId) {
    rec.firstWins += 1;
    rec.surface[surface][0] += 1;
  } else {
    rec.secondWins += 1;
    rec.surface[surface][1] += 1;
  }
}

/**
 * Core probability estimator comparing playerA vs playerB using current state.
 * Exposed cleanly so both live predictions and zero-leakage 2026 backtesting use
 * the exact same math.
 */
export function estimateMatchProbability(playerA, playerB, h2hMap, options = {}) {
  const surface = normalizeSurface(options.surface);
  const bestOf = Number(options.bestOf) === 5 ? 5 : 3;

  const eloA = getBlendedElo(playerA, surface);
  const eloB = getBlendedElo(playerB, surface);
  const pElo = 1 / (1 + Math.pow(10, (eloB - eloA) / 400));

  const formA = getRecentFormRate(playerA, surface);
  const formB = getRecentFormRate(playerB, surface);
  const formDiff = logit(formA) - logit(formB);

  const statsA = getServeReturnStats(playerA);
  const statsB = getServeReturnStats(playerB);
  const serveEdgeA = statsA.servePtsWonPct + statsA.returnPtsWonPct - 1;
  const serveEdgeB = statsB.servePtsWonPct + statsB.returnPtsWonPct - 1;
  const serveDiff = clamp((serveEdgeA - serveEdgeB) * 6.5, -1.6, 1.6);

  const rankA = playerA.rank || 250;
  const rankB = playerB.rank || 250;
  const rankDiff = clamp(Math.log(rankB + 4) - Math.log(rankA + 4), -2.2, 2.2);

  const h2h = getH2HRecord(h2hMap, playerA.id, playerB.id);
  const totalH2H = h2h.winsA + h2h.winsB;
  // Laplace-smoothed H2H so small sample doesn't dominate
  const h2hRateA = (h2h.winsA + 2) / (totalH2H + 4);
  const h2hDiff = logit(h2hRateA);

  const combinedLogit =
    0.66 * logit(pElo) +
    0.15 * formDiff +
    0.10 * serveDiff +
    0.05 * rankDiff +
    0.04 * h2hDiff;

  let probA = sigmoid(combinedLogit);
  if (bestOf === 5) {
    probA = convertBo3ToBo5(probA);
  }
  probA = clamp(probA, 0.02, 0.98);
  const probB = 1 - probA;

  // Confidence Index (0-100): sample adequacy + signal agreement
  const minMatches = Math.min(playerA.matches, playerB.matches);
  const minSurfMatches = Math.min(
    playerA.surfaceMatches[surface] || 0,
    playerB.surfaceMatches[surface] || 0
  );
  const sampleScore = clamp(minMatches / 22, 0, 1) * 45 + clamp(minSurfMatches / 10, 0, 1) * 20;

  const favIsA = probA >= 0.5;
  const signals = [
    favIsA ? eloA >= eloB : eloB >= eloA,
    favIsA ? formA >= formB : formB >= formA,
    favIsA ? rankA <= rankB : rankB <= rankA,
    favIsA ? serveEdgeA >= serveEdgeB : serveEdgeB >= serveEdgeA,
  ];
  const agreedCount = signals.filter(Boolean).length;
  const agreementScore = (agreedCount / 4) * 25;
  const marginScore = clamp((Math.abs(probA - 0.5) * 2) * 15, 0, 10);
  const confidence = Math.round(clamp(sampleScore + agreementScore + marginScore, 15, 98));

  return {
    probA,
    probB,
    eloA: Math.round(eloA),
    eloB: Math.round(eloB),
    pElo,
    formA,
    formB,
    statsA,
    statsB,
    h2h,
    confidence,
    agreedSignals: agreedCount,
    factors: {
      eloDiff: Math.round(eloA - eloB),
      formDiffPct: Math.round((formA - formB) * 100),
      serveEdgeDiffPct: Number(((serveEdgeA - serveEdgeB) * 100).toFixed(1)),
      rankA: playerA.rank,
      rankB: playerB.rank,
    },
  };
}

/**
 * Evaluates betting odds, implied probability, expected value (EV),
 * fractional Kelly sizing, and Spanish recommendation label.
 */
export function evaluateBettingEdge(prediction, options = {}) {
  const oddsA = numOrNull(options.oddsA);
  const oddsB = numOrNull(options.oddsB);
  const bankroll = Math.max(1, numOrNull(options.bankroll) || 1000);
  const kellyFraction = clamp(numOrNull(options.kellyFraction) ?? 0.25, 0.05, 1.0);

  const validOddsA = oddsA && oddsA > 1.01 ? oddsA : null;
  const validOddsB = oddsB && oddsB > 1.01 ? oddsB : null;

  const overround = validOddsA && validOddsB
    ? (1 / validOddsA + 1 / validOddsB) - 1
    : null;

  function analyzeSide(name, prob, odds, fairNoVig) {
    if (!odds) {
      return {
        name,
        prob,
        fairOdds: Number((1 / prob).toFixed(2)),
        odds: null,
        impliedProb: null,
        fairMarketProb: null,
        edge: null,
        ev: null,
        kellyFullPct: 0,
        recommendedStakePct: 0,
        recommendedStakeAmount: 0,
      };
    }
    const impliedProb = 1 / odds;
    const ev = prob * odds - 1;
    const edge = prob - impliedProb;
    const kellyFull = ev > 0 ? clamp(ev / (odds - 1), 0, 0.25) : 0;
    const recPct = ev > 0 ? clamp(kellyFull * kellyFraction, 0, 0.05) : 0;

    return {
      name,
      prob,
      fairOdds: Number((1 / prob).toFixed(2)),
      odds,
      impliedProb,
      fairMarketProb: fairNoVig,
      edge,
      ev,
      kellyFullPct: Number((kellyFull * 100).toFixed(2)),
      recommendedStakePct: Number((recPct * 100).toFixed(2)),
      recommendedStakeAmount: Number((bankroll * recPct).toFixed(2)),
    };
  }

  let fairMarketA = null;
  let fairMarketB = null;
  if (validOddsA && validOddsB) {
    const sumInv = 1 / validOddsA + 1 / validOddsB;
    fairMarketA = (1 / validOddsA) / sumInv;
    fairMarketB = (1 / validOddsB) / sumInv;
  }

  const sideA = analyzeSide(options.nameA || 'Jugador A', prediction.probA, validOddsA, fairMarketA);
  const sideB = analyzeSide(options.nameB || 'Jugador B', prediction.probB, validOddsB, fairMarketB);

  const favSide = sideA.prob >= sideB.prob ? sideA : sideB;
  const bestEvSide =
    sideA.ev !== null && sideB.ev !== null
      ? (sideA.ev >= sideB.ev ? sideA : sideB)
      : (sideA.ev !== null ? sideA : sideB.ev !== null ? sideB : favSide);

  let category = 'FAVORITO_SOLIDO';
  let categoryLabel = 'Solo análisis estadístico';
  let summary = `Favorito estadístico: ${favSide.name} (${Math.round(favSide.prob * 100)}%).`;
  let targetSide = favSide;

  if (validOddsA || validOddsB) {
    if (favSide.ev !== null && favSide.prob >= 0.65 && favSide.ev >= 0.015 && prediction.confidence >= 60) {
      category = 'ALTA_PROB_VALOR';
      categoryLabel = 'Alta Probabilidad + Valor';
      summary = `${favSide.name} tiene ${Math.round(favSide.prob * 100)}% de probabilidad real y EV positivo de +${(favSide.ev * 100).toFixed(1)}% a cuota ${favSide.odds}.`;
      targetSide = favSide;
    } else if (bestEvSide.ev !== null && bestEvSide.ev >= 0.04 && prediction.confidence >= 55) {
      category = 'VALUE_BET';
      categoryLabel = 'Apuesta de Valor (EV+)';
      summary = `La cuota ${bestEvSide.odds} para ${bestEvSide.name} supera su probabilidad implícita (EV +${(bestEvSide.ev * 100).toFixed(1)}%).`;
      targetSide = bestEvSide;
    } else if (favSide.prob >= 0.70) {
      category = 'FAVORITO_SOLIDO';
      categoryLabel = 'Favorito Sólido (Cuota ajustada)';
      summary = `${favSide.name} tiene alta probabilidad (${Math.round(favSide.prob * 100)}%), pero la cuota actual no deja margen matemático positivo claro (EV ${favSide.ev !== null ? (favSide.ev * 100).toFixed(1) + '%' : 'N/D'}).`;
      targetSide = favSide;
    } else {
      category = 'EVITAR';
      categoryLabel = 'Sin Ventaja / Evitar';
      summary = 'La relación entre probabilidad estimada y cuota no ofrece ventaja estadística suficiente.';
      targetSide = bestEvSide;
    }
  } else {
    if (favSide.prob >= 0.70 && prediction.confidence >= 65) {
      category = 'FAVORITO_SOLIDO';
      categoryLabel = `Alta Probabilidad (${Math.round(favSide.prob * 100)}%)`;
      summary = `Para que esta selección tenga valor positivo necesitas una cuota superior a ${favSide.fairOdds}.`;
    } else {
      category = 'EQUILIBRADO';
      categoryLabel = 'Partido Cerrado';
      summary = `Ingresa las cuotas de tu casa de apuestas para evaluar si hay valor esperado. Cuota justa para ${favSide.name}: ${favSide.fairOdds}.`;
    }
  }

  return {
    bankroll,
    kellyFraction,
    overroundPct: overround !== null ? Number((overround * 100).toFixed(2)) : null,
    sideA,
    sideB,
    recommendation: {
      category,
      categoryLabel,
      summary,
      pickName: targetSide.name,
      pickProb: targetSide.prob,
      pickOdds: targetSide.odds,
      pickFairOdds: targetSide.fairOdds,
      pickEv: targetSide.ev,
      stakePct: targetSide.recommendedStakePct,
      stakeAmount: targetSide.recommendedStakeAmount,
    },
  };
}

/**
 * Processes chronological matches for a tour ('ATP' or 'WTA') and builds
 * player ratings, stats, H2H, and 2026 out-of-sample backtest results.
 */
export function buildTourEngine(tour, sortedMatches) {
  const players = new Map();
  const h2h = new Map();

  const backtest = {
    total: 0,
    correct: 0,
    brierSum: 0,
    buckets: {
      '50-60': { total: 0, correct: 0 },
      '60-70': { total: 0, correct: 0 },
      '70-80': { total: 0, correct: 0 },
      '80+': { total: 0, correct: 0 },
    },
    thresholds: {
      60: { total: 0, correct: 0 },
      65: { total: 0, correct: 0 },
      70: { total: 0, correct: 0 },
      75: { total: 0, correct: 0 },
      80: { total: 0, correct: 0 },
    },
  };

  let latestDate = '';

  for (const m of sortedMatches) {
    if (!m.winner_id || !m.loser_id || !m.winner_name || !m.loser_name) continue;

    const surface = normalizeSurface(m.surface);
    const date = m.tourney_date || '';
    if (date > latestDate) latestDate = date;

    const winner = ensurePlayer(
      players,
      String(m.winner_id),
      m.winner_name,
      m.winner_hand,
      m.winner_ioc,
      m.winner_ht,
      m.winner_age
    );
    const loser = ensurePlayer(
      players,
      String(m.loser_id),
      m.loser_name,
      m.loser_hand,
      m.loser_ioc,
      m.loser_ht,
      m.loser_age
    );

    const wRank = numOrNull(m.winner_rank);
    const lRank = numOrNull(m.loser_rank);
    if (wRank) winner.rank = wRank;
    if (numOrNull(m.winner_rank_points)) winner.rankPoints = numOrNull(m.winner_rank_points);
    if (lRank) loser.rank = lRank;
    if (numOrNull(m.loser_rank_points)) loser.rankPoints = numOrNull(m.loser_rank_points);

    const walkover = isWalkover(m.score);

    // Out-of-sample evaluation on 2026 matches BEFORE updating ratings
    if (!walkover && date >= '20260101' && winner.matches >= 5 && loser.matches >= 5) {
      const pred = estimateMatchProbability(winner, loser, h2h, {
        surface,
        bestOf: m.best_of,
      });
      const pWin = pred.probA;
      const favIsWinner = pWin >= 0.5;
      const favProb = favIsWinner ? pWin : 1 - pWin;
      const favPct = favProb * 100;

      backtest.total += 1;
      if (favIsWinner) backtest.correct += 1;
      backtest.brierSum += Math.pow(1 - pWin, 2);

      if (favPct >= 80) {
        backtest.buckets['80+'].total += 1;
        if (favIsWinner) backtest.buckets['80+'].correct += 1;
      } else if (favPct >= 70) {
        backtest.buckets['70-80'].total += 1;
        if (favIsWinner) backtest.buckets['70-80'].correct += 1;
      } else if (favPct >= 60) {
        backtest.buckets['60-70'].total += 1;
        if (favIsWinner) backtest.buckets['60-70'].correct += 1;
      } else {
        backtest.buckets['50-60'].total += 1;
        if (favIsWinner) backtest.buckets['50-60'].correct += 1;
      }

      for (const th of [60, 65, 70, 75, 80]) {
        if (favPct >= th) {
          backtest.thresholds[th].total += 1;
          if (favIsWinner) backtest.thresholds[th].correct += 1;
        }
      }
    }

    if (walkover) continue;

    // Update overall & surface ELO
    const kBase = LEVEL_K_FACTOR[m.tourney_level] || 26;
    // Slightly higher K early on for players with fewer matches so ratings converge fast
    const kW = kBase * (winner.matches < 15 ? 1.25 : 1.0);
    const kL = kBase * (loser.matches < 15 ? 1.25 : 1.0);

    const expectedW = 1 / (1 + Math.pow(10, (loser.elo - winner.elo) / 400));
    winner.elo += kW * (1 - expectedW);
    loser.elo += kL * (0 - (1 - expectedW));

    const surfExpW = 1 / (1 + Math.pow(10, (loser.surfaceElo[surface] - winner.surfaceElo[surface]) / 400));
    const kSurfW = kBase * 0.9 * (winner.surfaceMatches[surface] < 10 ? 1.2 : 1.0);
    const kSurfL = kBase * 0.9 * (loser.surfaceMatches[surface] < 10 ? 1.2 : 1.0);
    winner.surfaceElo[surface] += kSurfW * (1 - surfExpW);
    loser.surfaceElo[surface] += kSurfL * (0 - (1 - surfExpW));

    const preWinnerElo = winner.elo;
    const preLoserElo = loser.elo;

    winner.matches += 1;
    winner.wins += 1;
    if (m.tourney_level === 'C') winner.challengerMatches = (winner.challengerMatches || 0) + 1;
    winner.surfaceMatches[surface] += 1;
    winner.surfaceWins[surface] += 1;
    winner.lastMatchDate = date;

    loser.matches += 1;
    if (m.tourney_level === 'C') loser.challengerMatches = (loser.challengerMatches || 0) + 1;
    loser.surfaceMatches[surface] += 1;
    loser.lastMatchDate = date;

    winner.recent.push({
      won: true,
      surface,
      date,
      tourney: m.tourney_name || '',
      round: m.round || '',
      oppName: loser.name,
      oppElo: Math.round(preLoserElo),
      score: m.score || '',
    });
    if (winner.recent.length > 20) winner.recent.shift();

    loser.recent.push({
      won: false,
      surface,
      date,
      tourney: m.tourney_name || '',
      round: m.round || '',
      oppName: winner.name,
      oppElo: Math.round(preWinnerElo),
      score: m.score || '',
    });
    if (loser.recent.length > 20) loser.recent.shift();

    // Update serve & return stats if present
    const wSvpt = numOrNull(m.w_svpt);
    const lSvpt = numOrNull(m.l_svpt);
    if (wSvpt && wSvpt > 0 && lSvpt && lSvpt > 0) {
      const w1In = numOrNull(m.w_1stIn) || 0;
      const w1Won = numOrNull(m.w_1stWon) || 0;
      const w2Won = numOrNull(m.w_2ndWon) || 0;
      const wBpSaved = numOrNull(m.w_bpSaved) || 0;
      const wBpFaced = numOrNull(m.w_bpFaced) || 0;
      const wAce = numOrNull(m.w_ace) || 0;
      const wDf = numOrNull(m.w_df) || 0;

      const l1In = numOrNull(m.l_1stIn) || 0;
      const l1Won = numOrNull(m.l_1stWon) || 0;
      const l2Won = numOrNull(m.l_2ndWon) || 0;
      const lBpSaved = numOrNull(m.l_bpSaved) || 0;
      const lBpFaced = numOrNull(m.l_bpFaced) || 0;
      const lAce = numOrNull(m.l_ace) || 0;
      const lDf = numOrNull(m.l_df) || 0;

      winner.serveAgg.svpt += wSvpt;
      winner.serveAgg.firstIn += w1In;
      winner.serveAgg.firstWon += w1Won;
      winner.serveAgg.secondWon += w2Won;
      winner.serveAgg.bpSaved += wBpSaved;
      winner.serveAgg.bpFaced += wBpFaced;
      winner.serveAgg.ace += wAce;
      winner.serveAgg.df += wDf;
      winner.serveAgg.count += 1;

      winner.returnAgg.oppSvpt += lSvpt;
      winner.returnAgg.oppFirstWon += l1Won;
      winner.returnAgg.oppSecondWon += l2Won;
      winner.returnAgg.bpConv += Math.max(0, lBpFaced - lBpSaved);
      winner.returnAgg.bpChances += lBpFaced;
      winner.returnAgg.count += 1;

      loser.serveAgg.svpt += lSvpt;
      loser.serveAgg.firstIn += l1In;
      loser.serveAgg.firstWon += l1Won;
      loser.serveAgg.secondWon += l2Won;
      loser.serveAgg.bpSaved += lBpSaved;
      loser.serveAgg.bpFaced += lBpFaced;
      loser.serveAgg.ace += lAce;
      loser.serveAgg.df += lDf;
      loser.serveAgg.count += 1;

      loser.returnAgg.oppSvpt += wSvpt;
      loser.returnAgg.oppFirstWon += w1Won;
      loser.returnAgg.oppSecondWon += w2Won;
      loser.returnAgg.bpConv += Math.max(0, wBpFaced - wBpSaved);
      loser.returnAgg.bpChances += wBpFaced;
      loser.returnAgg.count += 1;
    }

    updateH2H(h2h, winner.id, loser.id, surface);
  }

  const backtestSummary = {
    totalMatches: backtest.total,
    accuracyPct: backtest.total > 0 ? Number(((backtest.correct / backtest.total) * 100).toFixed(1)) : 0,
    brierScore: backtest.total > 0 ? Number((backtest.brierSum / backtest.total).toFixed(4)) : 0,
    buckets: Object.fromEntries(
      Object.entries(backtest.buckets).map(([k, v]) => [
        k,
        {
          total: v.total,
          correct: v.correct,
          accuracyPct: v.total > 0 ? Number(((v.correct / v.total) * 100).toFixed(1)) : 0,
        },
      ])
    ),
    thresholds: Object.fromEntries(
      Object.entries(backtest.thresholds).map(([k, v]) => [
        k,
        {
          total: v.total,
          correct: v.correct,
          accuracyPct: v.total > 0 ? Number(((v.correct / v.total) * 100).toFixed(1)) : 0,
        },
      ])
    ),
  };

  return {
    tour,
    players,
    h2h,
    totalMatchesProcessed: sortedMatches.length,
    latestDate,
    backtest: backtestSummary,
  };
}

/**
 * Summarizes a player object cleanly for JSON API responses.
 */
export function serializePlayerSummary(p, surface = 'Hard') {
  const stats = getServeReturnStats(p);
  return {
    id: p.id,
    name: p.name,
    ioc: p.ioc,
    hand: p.hand,
    rank: p.rank,
    rankPoints: p.rankPoints,
    elo: Math.round(p.elo),
    blendedElo: Math.round(getBlendedElo(p, surface)),
    surfaceElo: {
      Hard: Math.round(p.surfaceElo.Hard),
      Clay: Math.round(p.surfaceElo.Clay),
      Grass: Math.round(p.surfaceElo.Grass),
    },
    matches: p.matches,
    wins: p.wins,
    challengerMatches: p.challengerMatches || 0,
    winRatePct: p.matches > 0 ? Number(((p.wins / p.matches) * 100).toFixed(1)) : 0,
    lastMatchDate: p.lastMatchDate,
    recentForm: [...p.recent].reverse().slice(0, 10),
    serveStats: {
      firstServeInPct: Number((stats.firstServeInPct * 100).toFixed(1)),
      firstServeWonPct: Number((stats.firstServeWonPct * 100).toFixed(1)),
      secondServeWonPct: Number((stats.secondServeWonPct * 100).toFixed(1)),
      servePtsWonPct: Number((stats.servePtsWonPct * 100).toFixed(1)),
      returnPtsWonPct: Number((stats.returnPtsWonPct * 100).toFixed(1)),
      bpSavedPct: Number((stats.bpSavedPct * 100).toFixed(1)),
      acePerMatch: Number(stats.acePerMatch.toFixed(1)),
      dfPerMatch: Number(stats.dfPerMatch.toFixed(1)),
    },
  };
}
