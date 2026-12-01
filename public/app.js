const SURFACE_LABELS = {
  Hard: 'Dura',
  Clay: 'Arcilla',
  Grass: 'Hierba',
};

const state = {
  tour: 'ATP',
  challMode: false,
  surface: 'Hard',
  overview: null,
  playerA: null,
  playerB: null,
  lastAnalysis: null,
  slateFilter: 'all',
  betsData: null,
};

function fmtMoney(val) {
  return `$${Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(prob) {
  return `${(Number(prob || 0) * 100).toFixed(1)}%`;
}

function fmtDate(yyyymmdd) {
  if (!yyyymmdd || yyyymmdd.length !== 8) return yyyymmdd || '—';
  return `${yyyymmdd.slice(6, 8)}/${yyyymmdd.slice(4, 6)}/${yyyymmdd.slice(0, 4)}`;
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => el.classList.add('hidden'), 3200);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `Error HTTP ${res.status}`);
  return json;
}

function setPlayerSelection(side, player) {
  if (side === 'A') {
    state.playerA = player;
    document.getElementById('searchPlayerA').value = player.name;
    document.getElementById('pillPlayerA').innerHTML =
      `<strong>${player.name}</strong> (${player.ioc || '—'}) · Rank #${player.rank || 'S/R'} · ELO ${SURFACE_LABELS[state.surface]}: <strong>${player.blendedElo}</strong>`;
  } else {
    state.playerB = player;
    document.getElementById('searchPlayerB').value = player.name;
    document.getElementById('pillPlayerB').innerHTML =
      `<strong>${player.name}</strong> (${player.ioc || '—'}) · Rank #${player.rank || 'S/R'} · ELO ${SURFACE_LABELS[state.surface]}: <strong>${player.blendedElo}</strong>`;
  }
}

function setupAutocomplete(inputId, listId, side) {
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  let debounceTimer = null;

  async function search(q) {
    try {
      const challParam = state.challMode ? '&challenger=1' : '';
      const res = await api(
        `/api/players?tour=${state.tour}&surface=${state.surface}&q=${encodeURIComponent(q)}&limit=15${challParam}`
      );
      if (!res.players.length) {
        list.innerHTML = '<div class="autocomplete-item"><span>Sin coincidencias</span></div>';
      } else {
        list.innerHTML = res.players
          .map(
            (p) => `
          <div class="autocomplete-item" data-id="${p.id}">
            <span><strong>${p.name}</strong> <small class="muted">(${p.ioc || '—'})</small></span>
            <span class="muted">Rank #${p.rank || '—'} · ELO ${p.blendedElo}</span>
          </div>`
          )
          .join('');
        list.querySelectorAll('.autocomplete-item[data-id]').forEach((el) => {
          el.addEventListener('mousedown', () => {
            const picked = res.players.find((p) => p.id === el.dataset.id);
            if (picked) {
              setPlayerSelection(side, picked);
              list.classList.add('hidden');
              runAnalysis();
            }
          });
        });
      }
      list.classList.remove('hidden');
    } catch (err) {
      showToast(err.message);
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => search(input.value), 160);
  });
  input.addEventListener('focus', () => search(input.value));
  input.addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 180));
}

function renderFormList(matches) {
  if (!matches || !matches.length) return '<li class="muted">Sin partidos recientes registrados.</li>';
  return matches
    .slice(0, 5)
    .map(
      (m) => `
      <li>
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <span class="wl-pill ${m.won ? 'win' : 'loss'}">${m.won ? 'G' : 'P'}</span>
          <span style="overflow:hidden;text-overflow:ellipsis;">vs <strong>${m.oppName}</strong> <small class="muted">(${SURFACE_LABELS[m.surface] || m.surface})</small></span>
        </div>
        <span class="muted">${m.score || '—'} · ${fmtDate(m.date)}</span>
      </li>`
    )
    .join('');
}

function renderAnalysis(data) {
  state.lastAnalysis = data;
  const { playerA, playerB, prediction, betting } = data;
  const rec = betting.recommendation;
  const pctA = (prediction.probA * 100).toFixed(1);
  const pctB = (prediction.probB * 100).toFixed(1);
  const evText = rec.pickEv !== null ? `${rec.pickEv >= 0 ? '+' : ''}${(rec.pickEv * 100).toFixed(1)}%` : 'N/D';
  const evClass = rec.pickEv !== null ? (rec.pickEv > 0 ? 'text-pos' : 'text-neg') : '';

  const h2hTotal = prediction.h2h.winsA + prediction.h2h.winsB;
  const h2hSurf = prediction.h2h.surface[data.surface] || [0, 0];

  const out = document.getElementById('analysisOutput');
  out.innerHTML = `
    <div class="card prob-hero">
      <div class="prob-header-row">
        <div>
          <div class="player-side-title">${playerA.name}</div>
          <div class="prob-big text-pos">${pctA}%</div>
          <div class="muted">Cuota justa: <strong>${betting.sideA.fairOdds}</strong> ${betting.sideA.odds ? `· Tu cuota: ${betting.sideA.odds}` : ''}</div>
        </div>
        <div style="text-align:center;">
          <div class="muted">Confianza del Modelo</div>
          <div class="prob-big">${prediction.confidence}<small class="muted">/100</small></div>
          <div class="muted">${prediction.agreedSignals}/4 señales alineadas · ${SURFACE_LABELS[data.surface]}</div>
        </div>
        <div style="text-align:right;">
          <div class="player-side-title">${playerB.name}</div>
          <div class="prob-big" style="color:var(--info);">${pctB}%</div>
          <div class="muted">Cuota justa: <strong>${betting.sideB.fairOdds}</strong> ${betting.sideB.odds ? `· Tu cuota: ${betting.sideB.odds}` : ''}</div>
        </div>
      </div>

      <div class="prob-bar-track">
        <div class="prob-bar-a" style="width:${pctA}%"></div>
        <div class="prob-bar-b" style="width:${pctB}%"></div>
      </div>

      <div class="verdict-box ${rec.category}">
        <div style="max-width:620px;">
          <span class="badge-tag badge-${rec.category}">${rec.categoryLabel}</span>
          <div style="font-weight:700;font-size:1.03rem;">Pick analizado: ${rec.pickName}</div>
          <p class="muted" style="margin-top:4px;color:var(--text);opacity:0.9;">${rec.summary}</p>
        </div>
        <div class="verdict-metrics">
          <div class="mini-stat">
            <span>Valor Esperado (EV)</span>
            <strong class="${evClass}">${evText}</strong>
          </div>
          <div class="mini-stat">
            <span>Stake Recomendado</span>
            <strong>${rec.stakeAmount > 0 ? `${fmtMoney(rec.stakeAmount)} (${rec.stakePct}%)` : 'No apostar ($0)'}</strong>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary btn-sm" id="btnAddToSlate">+ Guardar en Cartelera</button>
            <button type="button" class="btn btn-primary btn-sm" id="btnRecordBet">Registrar Apuesta</button>
          </div>
        </div>
      </div>
    </div>

    <div class="two-col-cards">
      <div class="card">
        <h3>Comparativa Estadística Real (${SURFACE_LABELS[data.surface]})</h3>
        <div class="factor-row">
          <div class="val-a">${prediction.eloA} <small class="muted">(Gral ${playerA.elo})</small></div>
          <div class="lbl">ELO Ponderado</div>
          <div class="val-b">${prediction.eloB} <small class="muted">(Gral ${playerB.elo})</small></div>
        </div>
        <div class="factor-row">
          <div class="val-a">${prediction.formA}%</div>
          <div class="lbl">Forma Reciente</div>
          <div class="val-b">${prediction.formB}%</div>
        </div>
        <div class="factor-row">
          <div class="val-a">#${playerA.rank || '—'}</div>
          <div class="lbl">Ranking Oficial</div>
          <div class="val-b">#${playerB.rank || '—'}</div>
        </div>
        <div class="factor-row">
          <div class="val-a">${playerA.serveStats.servePtsWonPct}% / ${playerA.serveStats.returnPtsWonPct}%</div>
          <div class="lbl">Pts Saque / Pts Resto</div>
          <div class="val-b">${playerB.serveStats.servePtsWonPct}% / ${playerB.serveStats.returnPtsWonPct}%</div>
        </div>
        <div class="factor-row">
          <div class="val-a">${playerA.serveStats.firstServeWonPct}% (${playerA.serveStats.acePerMatch} aces)</div>
          <div class="lbl">1er Saque Ganado</div>
          <div class="val-b">${playerB.serveStats.firstServeWonPct}% (${playerB.serveStats.acePerMatch} aces)</div>
        </div>
        <div class="factor-row">
          <div class="val-a">${prediction.h2h.winsA}</div>
          <div class="lbl">H2H (${h2hTotal} total · ${h2hSurf[0]}-${h2hSurf[1]} en ${SURFACE_LABELS[data.surface]})</div>
          <div class="val-b">${prediction.h2h.winsB}</div>
        </div>
      </div>

      <div class="card">
        <h3>Últimos 5 Partidos Reales</h3>
        <div style="margin-bottom:12px;">
          <div style="font-weight:700;font-size:0.86rem;margin-bottom:4px;color:var(--accent-bright);">${playerA.name}</div>
          <ul class="form-list">${renderFormList(playerA.recentForm)}</ul>
        </div>
        <div>
          <div style="font-weight:700;font-size:0.86rem;margin-bottom:4px;color:var(--info);">${playerB.name}</div>
          <ul class="form-list">${renderFormList(playerB.recentForm)}</ul>
        </div>
      </div>
    </div>
  `;

  document.getElementById('btnAddToSlate').addEventListener('click', addCurrentToSlate);
  document.getElementById('btnRecordBet').addEventListener('click', recordCurrentBet);
}

async function runAnalysis() {
  if (!state.playerA || !state.playerB) return;
  if (state.playerA.id === state.playerB.id) {
    showToast('Elige dos jugadores diferentes.');
    return;
  }
  const oddsA = document.getElementById('oddsA').value;
  const oddsB = document.getElementById('oddsB').value;
  const bestOf = document.getElementById('matchBestOf').value;
  try {
    const res = await api('/api/predict', {
      method: 'POST',
      body: JSON.stringify({
        tour: state.tour,
        playerAId: state.playerA.id,
        playerBId: state.playerB.id,
        surface: state.surface,
        bestOf,
        oddsA,
        oddsB,
      }),
    });
    renderAnalysis(res);
  } catch (err) {
    showToast(err.message);
  }
}

async function addCurrentToSlate() {
  if (!state.lastAnalysis) return;
  try {
    await api('/api/slate', {
      method: 'POST',
      body: JSON.stringify({
        tour: state.lastAnalysis.tour,
        playerAId: state.lastAnalysis.playerA.id,
        playerBId: state.lastAnalysis.playerB.id,
        surface: state.lastAnalysis.surface,
        bestOf: state.lastAnalysis.bestOf,
        oddsA: document.getElementById('oddsA').value || null,
        oddsB: document.getElementById('oddsB').value || null,
      }),
    });
    showToast('Partido guardado en Tu Cartelera del Día.');
    loadSlate();
  } catch (err) {
    showToast(err.message);
  }
}

async function recordCurrentBet() {
  if (!state.lastAnalysis) return;
  const rec = state.lastAnalysis.betting.recommendation;
  const pickSide = rec.pickName === state.lastAnalysis.playerB.name
    ? state.lastAnalysis.betting.sideB
    : state.lastAnalysis.betting.sideA;

  const odds = pickSide.odds || pickSide.fairOdds;
  const defaultStake = rec.stakeAmount > 0 ? rec.stakeAmount : Math.max(10, Math.round(state.overview.settings.bankroll * 0.01));

  try {
    await api('/api/bets', {
      method: 'POST',
      body: JSON.stringify({
        tour: state.lastAnalysis.tour,
        surface: state.lastAnalysis.surface,
        matchLabel: `${state.lastAnalysis.playerA.name} vs ${state.lastAnalysis.playerB.name}`,
        pickName: rec.pickName,
        modelProbPct: Number((rec.pickProb * 100).toFixed(1)),
        odds,
        stake: defaultStake,
        evPct: rec.pickEv !== null ? Number((rec.pickEv * 100).toFixed(1)) : null,
      }),
    });
    showToast(`Apuesta registrada: ${rec.pickName} (${fmtMoney(defaultStake)} @ ${odds})`);
    await loadOverview();
    await loadBets();
  } catch (err) {
    showToast(err.message);
  }
}

async function loadSlate() {
  const container = document.getElementById('slateContainer');
  try {
    const res = await api('/api/slate');
    let items = res.slate || [];
    if (state.slateFilter === 'high') {
      items = items.filter((x) => Math.max(x.prediction.probA, x.prediction.probB) >= 0.70);
    } else if (state.slateFilter === 'ev') {
      items = items.filter((x) => (x.betting.recommendation.pickEv || 0) > 0);
    }
    items.sort((a, b) => {
      const evA = a.betting.recommendation.pickEv ?? -1;
      const evB = b.betting.recommendation.pickEv ?? -1;
      if (evB !== evA) return evB - evA;
      return Math.max(b.prediction.probB, b.prediction.probA) - Math.max(a.prediction.probB, a.prediction.probA);
    });

    if (!items.length) {
      container.innerHTML = '<div class="empty-state">No hay partidos en tu cartelera con este filtro. Analiza un partido y pulsa <strong>+ Guardar en Cartelera</strong>.</div>';
      return;
    }

    container.innerHTML = items
      .map((m) => {
        const rec = m.betting.recommendation;
        const evTxt = rec.pickEv !== null ? `${rec.pickEv >= 0 ? '+' : ''}${(rec.pickEv * 100).toFixed(1)}%` : 'Sin cuotas';
        return `
        <div class="radar-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div>
              <span class="badge-tag badge-${rec.category}">${rec.categoryLabel}</span>
              <div style="font-weight:700;">${m.playerA.name} vs ${m.playerB.name} <small class="muted">(${m.tour} · ${SURFACE_LABELS[m.surface]})</small></div>
            </div>
            <div style="display:flex;gap:16px;align-items:center;">
              <div class="mini-stat"><span>Pick</span><strong>${rec.pickName} (${fmtPct(rec.pickProb)})</strong></div>
              <div class="mini-stat"><span>Cuota / EV</span><strong>${rec.pickOdds || '—'} · ${evTxt}</strong></div>
              <div class="mini-stat"><span>Stake</span><strong>${rec.stakeAmount > 0 ? fmtMoney(rec.stakeAmount) : '$0'}</strong></div>
              <button type="button" class="btn btn-secondary btn-sm" data-load-slate="${m.id}">Abrir</button>
              <button type="button" class="btn btn-ghost btn-sm" data-del-slate="${m.id}">✕</button>
            </div>
          </div>
        </div>`;
      })
      .join('');

    container.querySelectorAll('[data-del-slate]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/slate?id=${encodeURIComponent(btn.dataset.delSlate)}`, { method: 'DELETE' });
        loadSlate();
      });
    });

    container.querySelectorAll('[data-load-slate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = items.find((x) => x.id === btn.dataset.loadSlate);
        if (!m) return;
        loadMatchIntoAnalyzer(m.tour, m.surface, m.playerA, m.playerB, m.betting.sideA.odds, m.betting.sideB.odds);
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty-state">${err.message}</div>`;
  }
}

async function loadRadar() {
  const container = document.getElementById('radarContainer');
  try {
    const res = await api(`/api/radar?tour=${state.tour}&surface=${state.surface}`);
    const list = res.matchups || [];
    container.innerHTML = list
      .map((m, idx) => {
        const rec = m.betting.recommendation;
        const evTxt = rec.pickEv !== null ? `${rec.pickEv >= 0 ? '+' : ''}${(rec.pickEv * 100).toFixed(1)}%` : '—';
        return `
        <div class="radar-card">
          <div>
            <span class="badge-tag badge-${rec.category}">${rec.categoryLabel}</span>
            <div style="font-weight:700;">${m.playerA.name} vs ${m.playerB.name}</div>
            <div class="muted">${SURFACE_LABELS[m.surface]} · Confianza ${m.prediction.confidence}/100</div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:0.86rem;">
            <span>Probabilidad Pick: <strong>${fmtPct(rec.pickProb)}</strong></span>
            <span>EV: <strong>${evTxt}</strong></span>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-radar-idx="${idx}">Analizar con tus cuotas</button>
        </div>`;
      })
      .join('');

    container.querySelectorAll('[data-radar-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = list[Number(btn.dataset.radarIdx)];
        loadMatchIntoAnalyzer(m.tour, m.surface, m.playerA, m.playerB, m.betting.sideA.odds, m.betting.sideB.odds);
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty-state">${err.message}</div>`;
  }
}

async function loadEspn() {
  const box = document.getElementById('espnContainer');
  box.innerHTML = '<div class="empty-state">Consultando calendario ATP/WTA en ESPN...</div>';
  try {
    const res = await api('/api/espn');
    const events = res.events || [];
    if (!events.length) {
      box.innerHTML = '<div class="empty-state">No hay eventos activos en el scoreboard de ESPN ahora mismo.</div>';
      return;
    }
    box.innerHTML = events
      .map(
        (ev, idx) => `
      <div class="radar-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
          <div>
            <strong>${ev.tour} · ${ev.eventName || 'Torneo'}</strong>
            <div class="muted">${ev.hasMatchups ? `${ev.playerAName} vs ${ev.playerBName}` : 'Cuadro sin cruces individuales publicados aún'} · ${ev.status || ''}</div>
          </div>
          ${ev.hasMatchups && ev.playerAId && ev.playerBId ? `<button type="button" class="btn btn-primary btn-sm" data-espn-idx="${idx}">Analizar</button>` : ''}
        </div>
      </div>`
      )
      .join('');

    box.querySelectorAll('[data-espn-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ev = events[Number(btn.dataset.espnIdx)];
        const [pARes, pBRes] = await Promise.all([
          api(`/api/player?tour=${ev.tour}&id=${ev.playerAId}&surface=${state.surface}`),
          api(`/api/player?tour=${ev.tour}&id=${ev.playerBId}&surface=${state.surface}`),
        ]);
        loadMatchIntoAnalyzer(ev.tour, state.surface, pARes.player, pBRes.player, '', '');
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="empty-state">No se pudo conectar con ESPN (${err.message}).</div>`;
  }
}

function loadMatchIntoAnalyzer(tour, surface, pA, pB, oddsA, oddsB) {
  state.tour = tour;
  state.surface = surface;
  syncGlobalToggles();
  setPlayerSelection('A', pA);
  setPlayerSelection('B', pB);
  document.getElementById('oddsA').value = oddsA || '';
  document.getElementById('oddsB').value = oddsB || '';
  switchTab('analyzer');
  runAnalysis();
}

function renderBacktestAndTop(overview) {
  const tourInfo = overview.tours[state.tour];
  const bt = tourInfo.backtest;

  document.getElementById('backtestSummaryCard').innerHTML = `
    <h2>Validación Real 2026 (${state.tour}) — Sin fuga de datos</h2>
    <p class="muted">Cada partido real de 2026 se predijo usando únicamente los datos previos a ese encuentro.</p>
    <div class="bucket-grid">
      <div class="bucket-item">
        <div class="muted">Partidos Evaluados (2026)</div>
        <strong style="font-size:1.35rem;">${bt.totalMatches.toLocaleString('en-US')}</strong>
      </div>
      <div class="bucket-item">
        <div class="muted">Precisión Global</div>
        <strong style="font-size:1.35rem;" class="text-pos">${bt.accuracyPct}%</strong>
      </div>
      <div class="bucket-item">
        <div class="muted">Precisión cuando Prob. ≥ 70%</div>
        <strong style="font-size:1.35rem;" class="text-pos">${bt.thresholds['70'].accuracyPct}%</strong>
        <div class="muted">${bt.thresholds['70'].correct}/${bt.thresholds['70'].total} aciertos</div>
      </div>
      <div class="bucket-item">
        <div class="muted">Precisión cuando Prob. ≥ 75%</div>
        <strong style="font-size:1.35rem;" class="text-pos">${bt.thresholds['75'].accuracyPct}%</strong>
        <div class="muted">${bt.thresholds['75'].correct}/${bt.thresholds['75'].total} aciertos</div>
      </div>
      <div class="bucket-item">
        <div class="muted">Brier Score (calibración)</div>
        <strong style="font-size:1.35rem;">${bt.brierScore}</strong>
        <div class="muted">Más bajo = mejor calibrado</div>
      </div>
    </div>
  `;

  document.getElementById('topSurfaceLabel').textContent = SURFACE_LABELS[state.surface];
  const tbody = document.querySelector('#topPlayersTable tbody');
  tbody.innerHTML = overview.topPlayers
    .map(
      (p, i) => `
      <tr>
        <td>${i + 1}</td>
        <td><strong>${p.name}</strong> <small class="muted">(${p.ioc || '—'})</small></td>
        <td>#${p.rank || '—'}</td>
        <td><strong class="text-pos">${p.blendedElo}</strong></td>
        <td>${p.elo}</td>
        <td>${p.winRatePct}% (${p.wins}/${p.matches})</td>
        <td>${p.serveStats.firstServeWonPct}%</td>
        <td>${p.serveStats.servePtsWonPct}%</td>
        <td>${p.serveStats.returnPtsWonPct}%</td>
        <td><button type="button" class="btn btn-secondary btn-sm" data-pick-top="${p.id}">Analizar</button></td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-pick-top]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const chosen = overview.topPlayers.find((p) => p.id === btn.dataset.pickTop);
      if (chosen) {
        setPlayerSelection('A', chosen);
        switchTab('analyzer');
        runAnalysis();
      }
    });
  });
}

async function loadBets() {
  const res = await api('/api/bets');
  state.betsData = res;
  document.getElementById('inputBankroll').value = res.settings.bankroll;
  document.getElementById('inputKelly').value = String(res.settings.kellyFraction);

  const st = res.stats;
  document.getElementById('betSummaryText').textContent =
    `${st.totalBets} apuestas (${st.wins} G · ${st.losses} P · ${st.pending} pendientes) · Profit neto: ${fmtMoney(st.netProfit)}`;

  const tbody = document.querySelector('#betsTable tbody');
  if (!res.bets.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="muted">Aún no has registrado apuestas.</td></tr>';
    return;
  }

  const statusLabels = {
    pending: 'Pendiente',
    won: 'Ganada',
    lost: 'Perdida',
    void: 'Anulada',
  };

  tbody.innerHTML = res.bets
    .map(
      (b) => `
      <tr>
        <td>${new Date(b.createdAt).toLocaleDateString('es-ES')}</td>
        <td>${b.matchLabel} <small class="muted">(${SURFACE_LABELS[b.surface] || b.surface})</small></td>
        <td><strong>${b.pickName}</strong></td>
        <td>${b.modelProbPct ? `${b.modelProbPct}%` : '—'}</td>
        <td>${b.odds}</td>
        <td>${fmtMoney(b.stake)}</td>
        <td class="${(b.evPct || 0) > 0 ? 'text-pos' : ''}">${b.evPct !== null ? `${b.evPct > 0 ? '+' : ''}${b.evPct}%` : '—'}</td>
        <td>${statusLabels[b.status] || b.status}</td>
        <td>
          <button type="button" class="btn btn-secondary btn-sm" data-settle="${b.id}:won">G</button>
          <button type="button" class="btn btn-secondary btn-sm" data-settle="${b.id}:lost">P</button>
          <button type="button" class="btn btn-ghost btn-sm" data-settle="${b.id}:void">A</button>
          <button type="button" class="btn btn-ghost btn-sm" data-del-bet="${b.id}">✕</button>
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-settle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const [id, status] = btn.dataset.settle.split(':');
      await api('/api/bets', { method: 'PATCH', body: JSON.stringify({ id, status }) });
      await loadOverview();
      await loadBets();
    });
  });

  tbody.querySelectorAll('[data-del-bet]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/bets?id=${encodeURIComponent(btn.dataset.delBet)}`, { method: 'DELETE' });
      await loadOverview();
      await loadBets();
    });
  });
}

async function loadOverview() {
  const challParam = state.challMode ? '&challenger=1' : '';
  const overview = await api(`/api/overview?tour=${state.tour}&surface=${state.surface}${challParam}`);
  state.overview = overview;

  const tourStats = overview.tours[state.tour];
  document.getElementById('kpiBankroll').textContent = fmtMoney(overview.betStats.effectiveBankroll);
  document.getElementById('kpiHighProbAcc').textContent = `${tourStats.backtest.thresholds['70'].accuracyPct}%`;

  const roiEl = document.getElementById('kpiRoi');
  roiEl.textContent = `${overview.betStats.roiPct >= 0 ? '+' : ''}${overview.betStats.roiPct}%`;
  roiEl.className = `kpi-value ${overview.betStats.roiPct > 0 ? 'text-pos' : overview.betStats.roiPct < 0 ? 'text-neg' : ''}`;

  document.getElementById('kpiHitRate').textContent = `${overview.betStats.hitRatePct}%`;
  document.getElementById('kpiDatasetInfo').textContent =
    `${tourStats.totalMatches.toLocaleString('en-US')} partidos ${state.tour}`;

  const challEl = document.getElementById('kpiChallengersCount');
  if (challEl) {
    const challCount = overview.tours['ATP'].challengerPlayersCount || 0;
    challEl.textContent = challCount > 0 ? `${challCount.toLocaleString('en-US')} jugadores` : '—';
  }

  renderBacktestAndTop(overview);

  if (!state.playerA && overview.topPlayers.length >= 2) {
    setPlayerSelection('A', overview.topPlayers[0]);
    setPlayerSelection('B', overview.topPlayers[1]);
    await runAnalysis();
  }
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
}

function syncGlobalToggles() {
  document.querySelectorAll('#tourToggle button').forEach((b) => {
    const isChall = b.dataset.tour === 'ATP_CHALL';
    const isActive = isChall ? state.challMode : (!state.challMode && b.dataset.tour === state.tour);
    b.classList.toggle('active', isActive);
  });
  document.querySelectorAll('#surfaceToggle button').forEach((b) => b.classList.toggle('active', b.dataset.surface === state.surface));
}

function wireEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('#tourToggle button').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.challMode = btn.dataset.tour === 'ATP_CHALL';
      state.tour = state.challMode ? 'ATP' : btn.dataset.tour;
      state.playerA = null;
      state.playerB = null;
      syncGlobalToggles();
      await loadOverview();
      await loadRadar();
    });
  });

  document.querySelectorAll('#surfaceToggle button').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.surface = btn.dataset.surface;
      syncGlobalToggles();
      await loadOverview();
      await loadRadar();
      if (state.playerA && state.playerB) await runAnalysis();
    });
  });

  document.getElementById('analyzeBtn').addEventListener('click', runAnalysis);
  document.getElementById('swapPlayersBtn').addEventListener('click', () => {
    if (!state.playerA || !state.playerB) return;
    const tempA = state.playerA;
    const oddsA = document.getElementById('oddsA').value;
    setPlayerSelection('A', state.playerB);
    setPlayerSelection('B', tempA);
    document.getElementById('oddsA').value = document.getElementById('oddsB').value;
    document.getElementById('oddsB').value = oddsA;
    runAnalysis();
  });

  document.querySelectorAll('#slateFilters .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.slateFilter = btn.dataset.filter;
      document.querySelectorAll('#slateFilters .chip').forEach((c) => c.classList.toggle('active', c === btn));
      loadSlate();
    });
  });

  document.getElementById('loadEspnBtn').addEventListener('click', loadEspn);

  document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          bankroll: Number(document.getElementById('inputBankroll').value),
          kellyFraction: Number(document.getElementById('inputKelly').value),
        }),
      });
      showToast('Configuración de bankroll guardada.');
      await loadOverview();
      await loadSlate();
      if (state.playerA && state.playerB) await runAnalysis();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('refreshDataBtn').addEventListener('click', async () => {
    const btn = document.getElementById('refreshDataBtn');
    btn.disabled = true;
    btn.textContent = 'Actualizando...';
    try {
      await api('/api/refresh', { method: 'POST' });
      showToast('Bases ATP y WTA actualizadas correctamente.');
      await loadOverview();
      await loadRadar();
    } catch (err) {
      showToast(`No se pudo actualizar en línea: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ Actualizar Datos';
    }
  });

  setupAutocomplete('searchPlayerA', 'listPlayerA', 'A');
  setupAutocomplete('searchPlayerB', 'listPlayerB', 'B');
}

async function init() {
  wireEvents();
  await Promise.all([loadOverview(), loadSlate(), loadRadar(), loadBets()]);
}

init();
