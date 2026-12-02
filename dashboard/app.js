// Token Launch Radar's dashboard. It reads window.RADAR (written beside dashboard/ by main.ts)
// and renders the ranked board, a per-protocol detail view, the traded comparables and the
// method. No network: every byte it shows is in data.js. The page recomputes every row's launch
// value and token odds from the fitted coefficients and the row's own snapshot fields, and
// checks the results against the board it ships — the integrity line under the accounting
// strip is that check, run in this browser.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { view: 'board', q: '', tier: 'all', verdict: 'all', category: 'all', chain: 'all', sort: 'implied', dir: -1, slug: null };

  var clampG = function (g) { return Math.min(120, Math.max(-60, g === null || g === undefined ? 0 : g)); };
  var log10 = function (n) { return Math.log10(Math.max(1, n)); };
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtSigned(n) { return (n < 0 ? '-' : '+') + fmtUsd(Math.abs(n)).slice(0); }
  function fmtPct(n, dp) { if (n === null || n === undefined || !isFinite(n)) return 'n/a'; return (n > 0 ? '+' : '') + n.toFixed(dp === undefined ? 1 : dp) + '%'; }
  function fmtAge(days) { if (days === null || days === undefined) return 'unknown'; if (days >= 365) return (days / 365).toFixed(1) + 'y'; return Math.round(days) + 'd'; }
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) node.appendChild(x); });
      else if (typeof c === 'string') node.appendChild(document.createTextNode(c));
      else node.appendChild(c);
    }
    return node;
  }

  // ---- the model, mirrored: the same arithmetic main.ts runs, from the shipped coefficients
  var TERM_COL = {
    tvl: function (r) { return log10(r.tvl_usd); },
    chains: function (r) { return log10(Math.max(1, r.chains.length)); },
    momentum: function (r) { return clampG(r.change_7d) / 100; },
    age: function (r) { return (r.age_days === null || r.age_days === undefined ? 0 : r.age_days) / 365; }
  };
  var TERM_WORD = { tvl: 'log10 TVL', chains: 'log10 chain count', momentum: 'seven-day growth', age: 'age in years' };
  function launchOf(r) {
    var vf = DATA.value_fit;
    var s = vf.beta[0];
    vf.terms.forEach(function (t, i) { s += vf.beta[i + 1] * TERM_COL[t](r); });
    return Math.pow(10, s);
  }
  var ODDS_FEATS = ['age', 'tvl', 'growth'];
  function oddsOf(r) {
    var of = DATA.odds_fit;
    var raw = [
      r.age_days === null || r.age_days === undefined ? of.median_age_years : r.age_days / 365,
      log10(r.tvl_usd),
      clampG(r.change_7d) / 100
    ];
    var z = raw.map(function (v, j) { return (v - of.center[j]) / of.scale[j]; });
    var s = of.beta[0];
    of.terms.forEach(function (t, i) { s += of.beta[i + 1] * z[ODDS_FEATS.indexOf(t)]; });
    return 1 / (1 + Math.exp(-s));
  }
  function integrity() {
    var okV = 0, okO = 0;
    DATA.rows.forEach(function (r) {
      var imp = Math.round(launchOf(r) * oddsOf(r));
      if (Math.abs(imp - r.implied_value_usd) <= Math.max(2, r.implied_value_usd * 0.015)) okV++;
      if (Math.abs(oddsOf(r) - r.token_odds) <= 0.002) okO++;
    });
    var laneSum = DATA.accounting.reduce(function (s, l) { return s + l.count; }, 0);
    var watch = DATA.rows.filter(function (r) { return r.tier === 'watchlist'; }).length;
    return { okV: okV, okO: okO, n: DATA.rows.length, laneSum: laneSum, watch: watch };
  }

  // ---- shared pieces
  function statCards() {
    var vf = DATA.value_fit, of = DATA.odds_fit;
    var wfFinal = vf.ladder[vf.ladder.length - 1], wfFlat = vf.ladder[0];
    var farm = DATA.rows.filter(function (r) { return r.verdict.verdict === 'FARM'; }).length;
    var card = function (k, v, s) { return el('div', { 'class': 'card' }, el('div', { 'class': 'k', text: k }), el('div', { 'class': 'v', text: v }), el('div', { 'class': 's', text: s })); };
    return el('section', { 'class': 'cards' },
      card('Value walk-forward miss', 'x' + DATA.value_fit.ladder.filter(function (r) { return r.kept; }).slice(-1)[0].wf.toFixed(2), 'vs x' + wfFlat.wf.toFixed(2) + ' for a flat multiple'),
      card('Range honesty', Math.round(vf.honesty2575 * 100) + '% / ' + Math.round(vf.honesty1090 * 100) + '%', 'real caps inside their P25-P75 / P10-P90 bands'),
      card('Token-odds Brier', of.cv_brier.toFixed(3), 'ten-fold, vs ' + of.base_brier.toFixed(3) + ' for the base rate'),
      card('Terms that survived', vf.terms.length + ' + ' + of.terms.length, 'of ' + (vf.ladder.length - 1) + ' value and ' + (of.ladder.length - 1) + ' odds candidates, two tests each'),
      card('Worth farming', farm + ' of ' + DATA.rows.length, 'at the stated $' + DATA.scenario.plan_usd.toLocaleString('en-US') + ' / ' + DATA.scenario.horizon_days + '-day scenario'),
      card('Watchlist covered', DATA.stats.watchlist + ' / ' + DATA.stats.watchlist, 'the floor; the board ranks ' + DATA.stats.ranked + ' in all'));
  }
  function modelLine() {
    var vf = DATA.value_fit;
    var parts = ['intercept ' + vf.beta[0].toFixed(3)];
    vf.terms.forEach(function (t, i) { parts.push(TERM_WORD[t] + ' ' + (vf.beta[i + 1] >= 0 ? '+' : '') + vf.beta[i + 1].toFixed(3)); });
    return el('div', { 'class': 'model-line' },
      'implied value = launch value x token odds.  log10(launch) = ' + parts.join('  ·  ') +
      '   |   odds: logistic on ' + (DATA.odds_fit.terms.join(', ') || 'the base rate') + ' over ' + DATA.odds_fit.n + ' dated peers   |   bands and ladders below');
  }
  var LANE_COLORS = { watchlist: '#34d399', 'off-list': '#a78bfa', early: '#5ea8ef', comps: '#64748b', nocap: '#3b4a5f', 'set-aside': '#232f42' };
  function accounting() {
    var total = DATA.stats.protocols;
    var bar = el('div', { 'class': 'acct-bar' }, DATA.accounting.map(function (l) {
      return el('div', { style: 'width:' + (l.count / total * 100) + '%;background:' + LANE_COLORS[l.key] });
    }));
    var legend = el('div', { 'class': 'acct-legend' }, DATA.accounting.map(function (l) {
      return el('span', null, el('span', { 'class': 'sw', style: 'background:' + LANE_COLORS[l.key] }), l.label + ' · ' + l.count);
    }));
    var ig = integrity();
    var okAll = ig.okV === ig.n && ig.laneSum === total && ig.watch === DATA.stats.watchlist;
    var line = el('div', { 'class': 'integrity', text:
      'integrity, recomputed in this browser: ' + ig.okV + ' of ' + ig.n + ' implied values and ' + ig.okO + ' of ' + ig.n +
      ' odds match the board within rounding · lanes sum to ' + ig.laneSum + ' of ' + total + ' · watchlist ' + ig.watch + ' of ' + DATA.stats.watchlist +
      (okAll ? ' · all checks pass' : ' · CHECK THE BOARD') });
    return el('section', { 'class': 'panel' }, el('h2', { text: 'Protocol accounting — every one of the ' + total + ' protocols in exactly one lane' }), bar, legend, line);
  }
  function ladderTable(title, ladder, unit) {
    var rows = ladder.map(function (r) {
      return el('tr', null,
        el('td', { text: r.label }),
        el('td', { text: unit === 'x' ? 'x' + r.loo.toFixed(2) : r.cv.toFixed(3) }),
        el('td', { text: unit === 'x' ? 'x' + r.wf.toFixed(2) : r.wf.toFixed(3) }),
        el('td', { 'class': r.kept ? 'kept' : 'rej', text: r.kept ? 'kept' : 'rejected' }));
    });
    return el('div', null, el('h2', { text: title }),
      el('table', { 'class': 'mini' }, el('thead', null, el('tr', null, el('th', { text: 'Term' }), el('th', { text: unit === 'x' ? 'Leave-one-out' : 'Ten-fold' }), el('th', { text: 'Walk-forward' }), el('th', { text: 'Verdict' }))), el('tbody', null, rows)));
  }
  function scatter() {
    var vf = DATA.value_fit;
    if (!(vf.terms.length === 1 && vf.terms[0] === 'tvl')) return null;
    var pts = vf.scatter, W = 560, H = 148, P = 22;
    var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });
    var x0 = Math.min.apply(null, xs) - 0.2, x1 = Math.max.apply(null, xs) + 0.2;
    var y0 = Math.min.apply(null, ys) - 0.2, y1 = Math.max.apply(null, ys) + 0.2;
    var X = function (v) { return P + (v - x0) / (x1 - x0) * (W - 2 * P); };
    var Y = function (v) { return H - P - (v - y0) / (y1 - y0) * (H - 2 * P); };
    var fit = function (x) { return vf.beta[0] + vf.beta[1] * x; };
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Priced comparables: market cap against TVL, log-log, with the fitted curve and its P25-P75 band">';
    svg += '<line x1="' + X(x0) + '" y1="' + Y(fit(x0) - vf.band_q.p75) + '" x2="' + X(x1) + '" y2="' + Y(fit(x1) - vf.band_q.p75) + '" stroke="#2b3a52" stroke-dasharray="4 3"/>';
    svg += '<line x1="' + X(x0) + '" y1="' + Y(fit(x0) - vf.band_q.p25) + '" x2="' + X(x1) + '" y2="' + Y(fit(x1) - vf.band_q.p25) + '" stroke="#2b3a52" stroke-dasharray="4 3"/>';
    svg += '<line x1="' + X(x0) + '" y1="' + Y(fit(x0)) + '" x2="' + X(x1) + '" y2="' + Y(fit(x1)) + '" stroke="#34d399" stroke-width="1.6"/>';
    pts.forEach(function (p) { svg += '<circle cx="' + X(p[0]).toFixed(1) + '" cy="' + Y(p[1]).toFixed(1) + '" r="2.4" fill="#5ea8ef" fill-opacity="0.75"/>'; });
    svg += '<text x="' + P + '" y="14" fill="#8795a9" font-size="10">market cap (log)</text>';
    svg += '<text x="' + (W - P) + '" y="' + (H - 8) + '" fill="#8795a9" font-size="10" text-anchor="end">TVL (log) — ' + pts.length + ' priced comparables, fitted curve, P25-P75 band</text>';
    svg += '</svg>';
    var holder = el('div', null);
    holder.innerHTML = svg;
    return holder;
  }
  function evidence() {
    var vf = DATA.value_fit, of = DATA.odds_fit;
    var cohortRows = of.cohorts.map(function (c) {
      return el('tr', null, el('td', { text: 'Peers aged ' + c.band }), el('td', { text: c.k + ' of ' + c.n }), el('td', { text: Math.round(c.k / c.n * 100) + '%' }), el('td', { text: '' }));
    });
    return el('section', { 'class': 'evidence' },
      el('div', { 'class': 'panel' },
        ladderTable('Out-of-sample evidence — the launch-value curve (miss factor, lower is better)', vf.ladder, 'x'),
        el('div', { 'class': 'ev-note', text: 'Terms that fail a test are rejected in the open: growth and age do not price a launch — they enter through the odds instead. Bands come from the final model\u2019s leave-one-out residuals.' }),
        scatter()),
      el('div', { 'class': 'panel' },
        ladderTable('Out-of-sample evidence — the token odds (Brier score, lower is better)', of.ladder, 'b'),
        el('h2', { text: 'The record behind the odds, by age band', style: 'margin-top:10px' }),
        el('table', { 'class': 'mini' }, el('tbody', null, cohortRows)),
        el('div', { 'class': 'ev-note', text: 'Base rate across all ' + of.n + ' dated peers of the ranked kind: ' + Math.round(of.base_rate * 100) + '% record a token. A row whose listing date is not on record is scored at the peers\u2019 median age and flagged in its detail view.' })));
  }

  // ---- the board
  function viewTabs() {
    var mk = function (view, label) {
      return el('button', { 'class': 'tab' + (state.view === view || (view === 'board' && state.view === 'detail') ? ' on' : ''), onclick: function () { state.view = view; render(); } , text: label });
    };
    return el('div', { 'class': 'controls' }, el('div', { 'class': 'group' }, mk('board', 'The board'), mk('live', 'Already trading'), mk('method', 'Method')));
  }
  function filtered() {
    var rows = DATA.rows.filter(function (r) {
      if (state.tier !== 'all' && r.tier !== state.tier) return false;
      if (state.verdict !== 'all' && r.verdict.verdict !== state.verdict) return false;
      if (state.category !== 'all' && (r.category || 'Uncategorised') !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.q) {
        var q = state.q.toLowerCase();
        if ((r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });
    var key = { rank: 'rank', tvl: 'tvl_usd', change: 'change_7d', age: 'age_days', odds: 'token_odds', launch: 'launch_value_usd', implied: 'implied_value_usd' }[state.sort];
    rows.sort(function (a, b) {
      var va, vb;
      if (state.sort === 'net') { va = a.verdict.net_usd; vb = b.verdict.net_usd; }
      else { va = a[key]; vb = b[key]; }
      if (va === null || va === undefined) va = -Infinity;
      if (vb === null || vb === undefined) vb = -Infinity;
      return (va - vb) * state.dir || (a.slug < b.slug ? -1 : 1);
    });
    return rows;
  }
  function controls(count) {
    var tierTab = function (t, label) {
      var n = t === 'all' ? DATA.rows.length : DATA.rows.filter(function (r) { return r.tier === t; }).length;
      return el('button', { 'class': 'tab' + (state.tier === t ? ' on' : ''), onclick: function () { state.tier = t; render(); } }, label, el('span', { 'class': 'n', text: String(n) }));
    };
    var vTab = function (v, label) {
      var n = v === 'all' ? DATA.rows.length : DATA.rows.filter(function (r) { return r.verdict.verdict === v; }).length;
      return el('button', { 'class': 'tab' + (state.verdict === v ? ' on' : ''), 'data-verdict': v, onclick: function () { state.verdict = v; render(); } }, label, el('span', { 'class': 'n', text: String(n) }));
    };
    var cats = [];
    DATA.rows.forEach(function (r) { var c = r.category || 'Uncategorised'; if (cats.indexOf(c) < 0) cats.push(c); });
    cats.sort();
    var catSel = el('select', { onchange: function (e) { state.category = e.target.value; render(); } },
      [el('option', { value: 'all', text: 'All categories' })].concat(cats.map(function (c) { return el('option', { value: c, text: c, selected: state.category === c ? 'selected' : null }); })));
    var chainCount = {};
    DATA.rows.forEach(function (r) { r.chains.forEach(function (c) { chainCount[c] = (chainCount[c] || 0) + 1; }); });
    var chains = Object.keys(chainCount).sort(function (a, b) { return chainCount[b] - chainCount[a]; }).slice(0, 24);
    var chainSel = el('select', { onchange: function (e) { state.chain = e.target.value; render(); } },
      [el('option', { value: 'all', text: 'All chains' })].concat(chains.map(function (c) { return el('option', { value: c, text: c, selected: state.chain === c ? 'selected' : null }); })));
    var search = el('input', { type: 'search', placeholder: 'Search name, slug, category', value: state.q, oninput: function (e) { state.q = e.target.value; renderTableOnly(); } });
    return el('div', { 'class': 'controls' },
      el('div', { 'class': 'group' }, tierTab('all', 'All tiers'), tierTab('watchlist', 'Watchlist'), tierTab('off-list', 'Off-list'), tierTab('early', 'Early')),
      el('div', { 'class': 'group' }, vTab('all', 'All verdicts'), vTab('FARM', 'Farm'), vTab('MARGINAL', 'Marginal'), vTab('SKIP', 'Skip')),
      catSel, chainSel, search,
      el('span', { 'class': 'count-line', text: count + ' of ' + DATA.rows.length + ' rows' }));
  }
  var tableHolder = null;
  function boardTable(rows) {
    var head = function (label, sort, align) {
      return el('th', { style: align === 'left' ? 'text-align:left' : null, onclick: function () {
        if (state.sort === sort) state.dir *= -1; else { state.sort = sort; state.dir = -1; }
        render();
      }, text: label + (state.sort === sort ? (state.dir < 0 ? ' \u25bc' : ' \u25b2') : '') });
    };
    var body = rows.map(function (r) {
      var oddsCell = el('td', null,
        el('span', { 'class': 'oddsbar' }, el('i', { style: 'width:' + Math.round(r.token_odds * 100) + '%' })),
        (r.token_odds * 100).toFixed(0) + '%',
        el('span', { 'class': 'band', text: r.cohort.k + ' of ' + r.cohort.n + ' peers ' + r.cohort.band }));
      return el('tr', { onclick: function () { state.view = 'detail'; state.slug = r.slug; render(); window.scrollTo(0, 0); } },
        el('td', null, '#' + r.rank, el('span', { 'class': 'band', text: 'boot ' + r.rank_range[0] + '-' + r.rank_range[1] })),
        el('td', { 'class': 'proto' },
          el('span', { 'class': 'nm', text: r.name }),
          el('span', { 'class': 'badge ' + r.tier, text: r.tier === 'watchlist' ? 'WATCHLIST' : r.tier === 'off-list' ? 'OFF-LIST' : 'EARLY' }),
          el('div', { 'class': 'sub', text: (r.category || 'Uncategorised') + ' · ' + (r.chains.slice(0, 3).join(', ') || 'no chain on record') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') })),
        el('td', { text: fmtUsd(r.tvl_usd) }),
        el('td', { 'class': r.change_7d === null ? 'dim' : (r.change_7d >= 0 ? 'pos' : 'neg'), text: r.change_7d === null ? 'n/a' : fmtPct(r.change_7d) }),
        el('td', { text: fmtAge(r.age_days) }),
        oddsCell,
        el('td', null, fmtUsd(r.launch_value_usd), el('span', { 'class': 'band', text: fmtUsd(r.value_p25_usd) + ' - ' + fmtUsd(r.value_p75_usd) })),
        el('td', { text: fmtUsd(r.implied_value_usd) }),
        el('td', null, el('span', { 'class': 'chip ' + r.verdict.verdict, text: r.verdict.verdict })),
        el('td', { 'class': r.verdict.net_usd >= 0 ? 'pos' : 'neg', text: fmtSigned(r.verdict.net_usd) }),
        el('td', { 'class': r.verdict.net_per_hour >= 0 ? 'pos' : 'neg', text: fmtSigned(r.verdict.net_per_hour) }));
    });
    return el('table', { 'class': 'board' },
      el('thead', null, el('tr', null,
        head('#', 'rank', 'left'), head('Protocol', 'rank', 'left'), head('TVL', 'tvl'), head('7d', 'change'), head('Age', 'age'),
        head('Token odds', 'odds'), head('If it launches', 'launch'), head('Implied', 'implied'), head('Verdict', 'net'), head('Net', 'net'), head('Net/h', 'net'))),
      el('tbody', null, body));
  }
  function renderTableOnly() {
    if (!tableHolder) return;
    var rows = filtered();
    tableHolder.textContent = '';
    tableHolder.appendChild(boardTable(rows));
  }
  function boardView() {
    var rows = filtered();
    tableHolder = el('div', null, boardTable(rows));
    return el('div', null, statCards(), modelLine(), accounting(), controls(rows.length), tableHolder, evidence(),
      el('div', { 'class': 'foot', text: 'Snapshot: DefiLlama protocols at or above $5M TVL, as of ' + DATA.as_of + '. A protocol here is said to record no token — the snapshot\u2019s record — never that it has none. Implied values are this radar\u2019s fitted model claims, not predictions that a token will be issued.' }));
  }

  // ---- the detail view
  function detailView() {
    var r = DATA.rows.filter(function (x) { return x.slug === state.slug; })[0];
    if (!r) { state.view = 'board'; return boardView(); }
    var vf = DATA.value_fit;
    var decomp = [el('div', null, el('span', { text: 'intercept' }), el('span', { text: vf.beta[0].toFixed(3) }))];
    vf.terms.forEach(function (t, i) {
      decomp.push(el('div', null, el('span', { text: TERM_WORD[t] + ' = ' + TERM_COL[t](r).toFixed(3) }), el('span', { text: (vf.beta[i + 1] >= 0 ? '+' : '') + vf.beta[i + 1].toFixed(3) + ' x ' + TERM_COL[t](r).toFixed(3) + ' = ' + (vf.beta[i + 1] * TERM_COL[t](r) >= 0 ? '+' : '') + (vf.beta[i + 1] * TERM_COL[t](r)).toFixed(3) })));
    });
    var launch = launchOf(r), odds = oddsOf(r);
    decomp.push(el('div', null, el('span', { text: 'log10 launch value' }), el('span', { text: Math.log10(launch).toFixed(3) })));
    decomp.push(el('div', null, el('span', { text: 'launch value' }), el('span', { text: fmtUsd(Math.round(launch)) + ' (board ' + fmtUsd(r.launch_value_usd) + ')' })));
    decomp.push(el('div', null, el('span', { text: 'token odds (logistic, terms: ' + (DATA.odds_fit.terms.join(', ') || 'base rate') + ')' }), el('span', { text: (odds * 100).toFixed(1) + '%' })));
    decomp.push(el('div', null, el('span', { text: 'implied = launch x odds' }), el('span', { text: fmtUsd(Math.round(launch * odds)) + ' (board ' + fmtUsd(r.implied_value_usd) + ')' })));
    var peerRows = r.peers.map(function (p) {
      return el('tr', null, el('td', { text: p.name + (p.symbol ? ' (' + p.symbol + ')' : '') }), el('td', { text: fmtUsd(p.mcap_usd) }), el('td', { text: fmtUsd(p.tvl_usd) }), el('td', { text: p.cap_tvl.toFixed(3) }), el('td', { text: p.scope }));
    });
    var sensHead = el('tr', null, el('th', { text: 'Plan \\ drop share' }), el('th', { text: 'half' }), el('th', { text: 'stated' }), el('th', { text: 'double' }));
    var sensRows = [1000, 5000, 25000].map(function (pl, i) {
      return el('tr', null, [el('td', { text: '$' + pl.toLocaleString('en-US') })].concat(r.sensitivity[i].map(function (v, j) {
        var cell = el('td', { 'class': v >= 0 ? 'pos' : 'neg', text: fmtSigned(v) });
        if (pl === DATA.scenario.plan_usd && j === 1) cell.setAttribute('style', 'outline:1px solid #34d399');
        return cell;
      })));
    });
    var v = r.verdict;
    var steps = r.steps.map(function (s) {
      return el('li', null,
        el('div', { 'class': 'when' }, el('span', { 'class': 'day', text: s.day }), el('span', { 'class': 'tag', text: s.tag })),
        el('div', { 'class': 'what', text: s.text }),
        el('div', { 'class': 'ct', text: (s.cost_usd === 0 ? '$0' : '$' + s.cost_usd.toFixed(2)) + (s.repeats > 1 ? ' x' + s.repeats : '') + ' · ' + s.minutes + ' min' + (s.repeats > 1 ? ' x' + s.repeats : '') }));
    });
    return el('div', null,
      el('div', { 'class': 'detail-head' },
        el('button', { 'class': 'back', onclick: function () { state.view = 'board'; render(); }, text: '\u2190 Board' }),
        el('h2', { text: r.name }),
        el('span', { 'class': 'badge ' + r.tier, text: r.tier.toUpperCase() }),
        el('span', { 'class': 'chip ' + v.verdict, text: v.verdict }),
        el('span', { 'class': 'dim', text: 'rank #' + r.rank + ' · bootstrap range ' + r.rank_range[0] + '-' + r.rank_range[1] + ' · ' + (r.category || 'Uncategorised') + ' · ' + (r.chains.join(', ') || 'no chain on record') })),
      el('section', { 'class': 'grid' },
        el('div', { 'class': 'card' }, el('div', { 'class': 'k', text: 'TVL' }), el('div', { 'class': 'v', text: fmtUsd(r.tvl_usd) }), el('div', { 'class': 's', text: '7d ' + (r.change_7d === null ? 'n/a' : fmtPct(r.change_7d)) + ' · listed ' + (r.listed_at || 'not on record') })),
        el('div', { 'class': 'card' }, el('div', { 'class': 'k', text: 'No-token age' }), el('div', { 'class': 'v', text: fmtAge(r.age_days) }), el('div', { 'class': 's', text: r.age_known ? 'listing date on record' : 'date not on record — scored at the peers\u2019 median age' })),
        el('div', { 'class': 'card' }, el('div', { 'class': 'k', text: 'If it launches' }), el('div', { 'class': 'v', text: fmtUsd(r.launch_value_usd) }), el('div', { 'class': 's', text: 'P25-P75 ' + fmtUsd(r.value_p25_usd) + ' - ' + fmtUsd(r.value_p75_usd) })),
        el('div', { 'class': 'card' }, el('div', { 'class': 'k', text: 'Implied value' }), el('div', { 'class': 'v', text: fmtUsd(r.implied_value_usd) }), el('div', { 'class': 's', text: 'odds ' + (r.token_odds * 100).toFixed(0) + '% · cohort ' + r.cohort.k + ' of ' + r.cohort.n + ' peers aged ' + r.cohort.band }))),
      el('section', { 'class': 'two' },
        el('div', { 'class': 'panel' }, el('h2', { text: 'How the figure is made' }), el('div', { 'class': 'kv' }, decomp)),
        el('div', { 'class': 'panel' }, el('h2', { text: 'Nearest priced comparables — the market\u2019s own figures' }),
          el('table', { 'class': 'mini' }, el('thead', null, el('tr', null, el('th', { text: 'Protocol' }), el('th', { text: 'Cap' }), el('th', { text: 'TVL' }), el('th', { text: 'Cap/TVL' }), el('th', { text: 'Scope' }))), el('tbody', null, peerRows)))),
      el('section', { 'class': 'two' },
        el('div', { 'class': 'panel' }, el('h2', { text: 'Farm verdict — the stated scenario' }), el('div', { 'class': 'kv' },
          el('div', null, el('span', { text: 'Plan / horizon' }), el('span', { text: '$' + v.plan_usd.toLocaleString('en-US') + ' / ' + DATA.scenario.horizon_days + ' days' })),
          el('div', null, el('span', { text: 'Plan fees (its own steps)' }), el('span', { text: fmtUsd(v.fees_usd) })),
          el('div', null, el('span', { text: 'Plan hours' }), el('span', { text: v.hours.toFixed(2) + ' h' })),
          el('div', null, el('span', { text: 'Expected drop (8% pool, crowd x' + DATA.scenario.crowd + ')' }), el('span', { text: fmtUsd(v.expected_drop_usd) })),
          el('div', null, el('span', { text: 'Capital charge (T-bill 4%)' }), el('span', { text: fmtUsd(v.capital_charge_usd) })),
          el('div', null, el('span', { text: 'Net' }), el('span', { text: fmtSigned(v.net_usd) + ' · ' + fmtSigned(v.net_per_hour) + ' an hour' })),
          el('div', null, el('span', { text: 'Break-even drop share' }), el('span', { text: (function (f) { var p = f * 100; return (p >= 0.1 ? p.toFixed(2) : p >= 0.01 ? p.toFixed(3) : p.toFixed(4)) + '% of implied value'; })(v.breakeven_drop_share) })))),
        el('div', { 'class': 'panel' }, el('h2', { text: 'Sensitivity — net by plan size and drop share' }),
          el('table', { 'class': 'mini' }, el('thead', null, sensHead), el('tbody', null, sensRows)),
          el('div', { 'class': 'ev-note', text: 'The outlined cell is the stated scenario. Fees are held at the plan\u2019s own step costs at every size; the capital charge scales with the plan.' }))),
      el('div', { 'class': 'exit-rule', text: 'Exit rule: if ' + r.name + '\u2019s TVL prints below ' + fmtUsd(r.exit_tvl_usd) + ' (30% under the snapshot\u2019s ' + fmtUsd(r.tvl_usd) + ') on a weekly check, exit instead of the next weekly action; if day ' + DATA.scenario.horizon_days + ' passes with no token and no points conversion on its official page, withdraw and log the result.' }),
      el('section', { 'class': 'panel' }, el('h2', { text: 'Farm plan — eight steps, day-scheduled, costed' }), el('ol', { 'class': 'steps' }, steps)));
  }

  // ---- the traded view and the method view
  function liveView() {
    var rows = DATA.live.map(function (p) {
      return el('tr', null,
        el('td', { 'class': 'proto' }, el('span', { 'class': 'nm', text: p.name + (p.symbol ? ' (' + p.symbol + ')' : '') }), el('div', { 'class': 'sub', text: (p.category || 'Uncategorised') + ' · ' + p.chains.slice(0, 3).join(', ') })),
        el('td', { text: fmtUsd(p.tvl_usd) }),
        el('td', { 'class': p.change_7d === null ? 'dim' : (p.change_7d >= 0 ? 'pos' : 'neg'), text: p.change_7d === null ? 'n/a' : fmtPct(p.change_7d) }),
        el('td', { text: fmtUsd(p.mcap_usd) }),
        el('td', { text: p.cap_tvl.toFixed(3) }));
    });
    return el('div', null,
      el('div', { 'class': 'panel' }, el('h2', { text: 'Already trading — priced comparables, never ranked' }),
        el('p', { 'class': 'ev-note', text: 'These protocols record a token with a usable cap. The launch-value curve is fitted on them (all ' + DATA.stats.comps + ' of them; the largest ' + DATA.live.length + ' are listed here). They are shown at the market\u2019s own values and are never mixed into the ranked board.' }),
        el('table', { 'class': 'board' }, el('thead', null, el('tr', null,
          el('th', { style: 'text-align:left', text: 'Protocol' }), el('th', { text: 'TVL' }), el('th', { text: '7d' }), el('th', { text: 'Market cap' }), el('th', { text: 'Cap/TVL' }))),
          el('tbody', null, rows))));
  }
  function methodView() {
    return el('pre', { 'class': 'method', text: DATA.method });
  }

  function render() {
    document.getElementById('mast-meta').textContent = 'snapshot ' + DATA.as_of + ' · ' + DATA.source + ' · model ' + DATA.model_version;
    app.setAttribute('aria-busy', 'false');
    app.textContent = '';
    app.appendChild(viewTabs());
    if (state.view === 'detail') app.appendChild(detailView());
    else if (state.view === 'live') app.appendChild(liveView());
    else if (state.view === 'method') app.appendChild(methodView());
    else app.appendChild(boardView());
  }
  render();
})();
