import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, sortMatchesChronologically } from '../src/csv.js';
import {
  convertBo3ToBo5,
  estimateMatchProbability,
  evaluateBettingEdge,
} from '../src/engine.js';
import { createDataManager } from '../src/dataManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('parseCsv handles quoted fields and chronological sort orders properly', () => {
  const sample = [
    'tourney_id,tourney_name,tourney_date,round,match_num,winner_name',
    '2026-01,"Tourney, Open",20260110,F,10,Player F',
    '2026-01,"Tourney, Open",20260110,SF,5,Player SF',
    '2025-99,Earlier,20251228,R32,1,Player Old',
  ].join('\n');

  const rows = parseCsv(sample);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].tourney_name, 'Tourney, Open');

  const sorted = sortMatchesChronologically(rows);
  assert.equal(sorted[0].winner_name, 'Player Old');
  assert.equal(sorted[1].winner_name, 'Player SF');
  assert.equal(sorted[2].winner_name, 'Player F');
});

test('convertBo3ToBo5 amplifies favorite edge and preserves 0.5 symmetry', () => {
  assert.ok(Math.abs(convertBo3ToBo5(0.5) - 0.5) < 1e-4);
  const favBo5 = convertBo3ToBo5(0.7);
  assert.ok(favBo5 > 0.7 && favBo5 < 0.85, `Expected >0.7, got ${favBo5}`);
  const dogBo5 = convertBo3ToBo5(0.3);
  assert.ok(dogBo5 < 0.3 && dogBo5 > 0.15, `Expected <0.3, got ${dogBo5}`);
});

test('Real ATP and WTA 2024-2026 datasets load and pass 2026 out-of-sample backtest', () => {
  const dm = createDataManager(ROOT_DIR);
  const engines = dm.loadAll();

  assert.ok(engines.ATP.totalMatchesProcessed > 7000);
  assert.ok(engines.WTA.totalMatchesProcessed > 6000);

  // Verify 2026 out-of-sample accuracy is meaningful and improves at >= 70% confidence threshold
  const atpBt = engines.ATP.backtest;
  const wtaBt = engines.WTA.backtest;
  assert.ok(atpBt.totalMatches > 1000, `ATP 2026 matches evaluated: ${atpBt.totalMatches}`);
  assert.ok(atpBt.accuracyPct > 64, `ATP 2026 accuracy too low: ${atpBt.accuracyPct}%`);
  assert.ok(
    atpBt.thresholds[70].accuracyPct > atpBt.accuracyPct,
    `Expected >=70% threshold (${atpBt.thresholds[70].accuracyPct}%) to outperform overall (${atpBt.accuracyPct}%)`
  );

  assert.ok(wtaBt.totalMatches > 900, `WTA 2026 matches evaluated: ${wtaBt.totalMatches}`);
  assert.ok(wtaBt.accuracyPct > 62, `WTA 2026 accuracy too low: ${wtaBt.accuracyPct}%`);

  // Check real top player lookup and matchup prediction
  const players = [...engines.ATP.players.values()];
  const sinner = players.find((p) => p.name === 'Jannik Sinner');
  const alcaraz = players.find((p) => p.name === 'Carlos Alcaraz');
  assert.ok(sinner && alcaraz, 'Expected Jannik Sinner and Carlos Alcaraz in ATP dataset');
  assert.ok(sinner.elo > 1700 && alcaraz.elo > 1700);

  const pred = estimateMatchProbability(sinner, alcaraz, engines.ATP.h2h, {
    surface: 'Hard',
    bestOf: 3,
  });
  assert.ok(pred.probA > 0.1 && pred.probA < 0.9);
  assert.ok(Math.abs(pred.probA + pred.probB - 1) < 1e-9);
});

test('evaluateBettingEdge classifies high-probability value and caps Kelly stake at 5%', () => {
  const highProbRes = evaluateBettingEdge(
    { probA: 0.74, probB: 0.26, confidence: 82 },
    { nameA: 'Favorito', nameB: 'Rival', oddsA: 1.50, oddsB: 2.75, bankroll: 1000, kellyFraction: 0.5 }
  );
  assert.equal(highProbRes.recommendation.category, 'ALTA_PROB_VALOR');
  assert.ok(highProbRes.recommendation.stakePct > 0 && highProbRes.recommendation.stakePct <= 5);

  const hugeEvCapped = evaluateBettingEdge(
    { probA: 0.85, probB: 0.15, confidence: 85 },
    { nameA: 'Favorito', nameB: 'Rival', oddsA: 2.20, oddsB: 1.80, bankroll: 2000, kellyFraction: 1.0 }
  );
  assert.equal(hugeEvCapped.recommendation.stakePct, 5);
  assert.equal(hugeEvCapped.recommendation.stakeAmount, 100);

  const badOdds = evaluateBettingEdge(
    { probA: 0.58, probB: 0.42, confidence: 70 },
    { nameA: 'A', nameB: 'B', oddsA: 1.40, oddsB: 2.10, bankroll: 1000, kellyFraction: 0.25 }
  );
  assert.equal(badOdds.recommendation.category, 'EVITAR');
  assert.equal(badOdds.recommendation.stakeAmount, 0);
});
