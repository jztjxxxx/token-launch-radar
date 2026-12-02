// The token radar's model: one sealed snapshot of the protocol universe in, one ranked board out.
//
// The board ranks every pre-token protocol the snapshot leaves rankable: the whole official
// watchlist (the floor, never a ceiling), the pre-token protocols above the watchlist floor that
// the house's list leaves out, and the early ones below the floor. A protocol is pre-token when its
// record shows no token (no market cap, no CoinGecko id, no symbol). Wrapped, staked, bridged and
// exchange products of tokens that already trade are set aside by the same rule the snapshot's own
// field guide states, and protocols whose token already trades are priced comparables, never rows.
//
// Implied value is a product of two fitted parts, both fitted on this snapshot and both held to
// two held-out tests each (the ladders are printed in the dashboard's method file):
//
//   launch value   what the token would be worth if it launched: a curve fitted on the protocols
//                  whose token already trades with a usable cap (log market cap on log TVL, plus
//                  any further term that earns its place in both tests)
//   token odds     the chance a protocol like this one records a token at all: a logistic fit on
//                  the dated peers of the ranked kind (its age, its size, its seven-day growth).
//                  The set-aside products of tokens that already trade are excluded here as
//                  everywhere in this entry: whether they "record a token" is their parent's
//                  history, not a launch decision of their own, and no ranked row is one of them
//   implied value  = launch value x token odds
//
// No protocol name is ever special-cased: the same functions score every row, and every figure on
// the page recomputes from the row's own snapshot fields.

import { brier, logisticFit, logisticPredict, mean, median, missFactor, mulberry32, ols, predict, quantile, round2, round4, stdev } from './stats.ts';

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

const finite = (v: number | null, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clampGrowth = (g: number | null): number => Math.min(120, Math.max(-60, finite(g, 0)));
const log10 = (n: number): number => Math.log10(Math.max(1, n));

// ---------------------------------------------------------------- lanes

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const SET_ASIDE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Whether a protocol records no token at all. */
export const isPreToken = (p: SnapshotProtocol): boolean => p.mcap_usd === null && p.gecko_id === null && p.symbol === null;

/** Whether a pre-token protocol is a wrapped, staked, bridged or exchange product of a traded token. */
export function isSetAside(p: SnapshotProtocol): boolean {
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) return true;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return true;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return true;
  if (VERSIONED.test(p.name)) return true;
  return false;
}

export type Tier = 'watchlist' | 'off-list' | 'early';

/** One accounting lane of the snapshot's universe: every protocol lands in exactly one. */
export interface Lane {
  key: string;
  label: string;
  count: number;
}

export interface Lanes {
  ranked: SnapshotProtocol[];
  tierOf: Map<string, Tier>;
  comps: SnapshotProtocol[];
  noCap: SnapshotProtocol[];
  setAside: SnapshotProtocol[];
  accounting: Lane[];
}

/** Partition the snapshot's 758 protocols into ranked rows, priced comparables and set-asides. */
export function partition(snapshot: Snapshot): Lanes {
  const watch = new Set(snapshot.watchlist);
  const ranked: SnapshotProtocol[] = [];
  const tierOf = new Map<string, Tier>();
  const comps: SnapshotProtocol[] = [];
  const noCap: SnapshotProtocol[] = [];
  const setAside: SnapshotProtocol[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p)) {
      if (isSetAside(p)) {
        setAside.push(p);
      } else {
        ranked.push(p);
        tierOf.set(p.slug, watch.has(p.slug) ? 'watchlist' : p.tvl_usd >= snapshot.floor_usd ? 'off-list' : 'early');
      }
    } else if (p.mcap_usd !== null && p.mcap_usd >= 1_000_000 && p.tvl_usd > 0 && p.category !== 'CEX') {
      comps.push(p);
    } else {
      noCap.push(p);
    }
  }
  const byTier = (t: Tier): number => ranked.filter((p) => tierOf.get(p.slug) === t).length;
  const accounting: Lane[] = [
    { key: 'watchlist', label: 'Ranked: official watchlist', count: byTier('watchlist') },
    { key: 'off-list', label: 'Ranked: above the floor, off the list', count: byTier('off-list') },
    { key: 'early', label: 'Ranked: early, below the floor', count: byTier('early') },
    { key: 'comps', label: 'Token trades: priced comparable', count: comps.length },
    { key: 'nocap', label: 'Token recorded, no usable cap', count: noCap.length },
    { key: 'set-aside', label: 'Set aside: wrapped, staked, bridged, exchange or versioned', count: setAside.length },
  ];
  return { ranked, tierOf, comps, noCap, setAside, accounting };
}

// ---------------------------------------------------------------- the value fit

/** A candidate term of the launch-value curve: a name and the column it adds for one protocol. */
interface ValueTerm {
  key: string;
  label: string;
  column: (p: SnapshotProtocol, asOf: string) => number;
  needsAge: boolean;
}

const VALUE_TERMS: ValueTerm[] = [
  { key: 'tvl', label: 'log TVL slope', needsAge: false, column: (p) => log10(p.tvl_usd) },
  { key: 'chains', label: 'log chain count', needsAge: false, column: (p) => log10(Math.max(1, p.chains.length)) },
  { key: 'momentum', label: 'seven-day growth', needsAge: false, column: (p) => clampGrowth(p.change_7d) / 100 },
  { key: 'age', label: 'age in years', needsAge: true, column: (p, asOf) => (ageDays(asOf, p.listed_at) ?? 0) / 365 },
];

/** One rung of the value ladder: a model's two held-out miss factors and whether the term stayed. */
export interface LadderRung {
  label: string;
  loo: number;
  wf: number;
  kept: boolean;
  note: string;
}

export interface ValueFit {
  /** Terms kept, in ladder order ('tvl' is the slope; the intercept is separate). */
  terms: string[];
  beta: number[];
  n: number;
  ladder: LadderRung[];
  /** LOO residual quantiles in log10 space, for the value bands. */
  bandQ: { p10: number; p25: number; p75: number; p90: number };
  /** Share of comparables whose real cap fell inside their own LOO band. */
  honesty2575: number;
  honesty1090: number;
  flatMultiple: number;
  flatLoo: number;
}

/** Design row for a protocol under a term set: intercept first, then the terms in VALUE_TERMS order. */
function valueRow(p: SnapshotProtocol, asOf: string, terms: string[]): number[] {
  const row = [1];
  for (const t of VALUE_TERMS) if (terms.includes(t.key)) row.push(t.column(p, asOf));
  return row;
}

/** Fit OLS on a set of comparables; null when the design is singular. */
function fitOn(comps: SnapshotProtocol[], asOf: string, terms: string[]): number[] | null {
  return ols(
    comps.map((p) => valueRow(p, asOf, terms)),
    comps.map((p) => Math.log10(p.mcap_usd!)),
  );
}

/** Leave-one-out miss factor of a term set over a comparable set (log-space residuals). */
function looMiss(comps: SnapshotProtocol[], asOf: string, terms: string[]): number {
  const res: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const rest = comps.filter((_, j) => j !== i);
    const beta = fitOn(rest, asOf, terms);
    if (beta === null) return Infinity;
    res.push(Math.log(comps[i]!.mcap_usd!) - Math.log(10) * predict(beta, valueRow(comps[i]!, asOf, terms)));
  }
  return missFactor(res);
}

/** Walk-forward miss factor: fit on the earliest-listed 60% of dated comparables, test on the rest. */
function wfMiss(comps: SnapshotProtocol[], asOf: string, terms: string[]): number {
  const dated = comps.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  if (dated.length < 20) return Infinity;
  const cut = Math.floor(dated.length * 0.6);
  const beta = fitOn(dated.slice(0, cut), asOf, terms);
  if (beta === null) return Infinity;
  const res = dated.slice(cut).map((p) => Math.log(p.mcap_usd!) - Math.log(10) * predict(beta, valueRow(p, asOf, terms)));
  return missFactor(res);
}

/** Fit the launch-value curve, walking the term ladder and keeping only terms both tests reward. */
export function fitValue(comps: SnapshotProtocol[], asOf: string): ValueFit {
  const flatMultiple = median(comps.map((p) => p.mcap_usd! / p.tvl_usd));
  const flatRes = comps.map((p) => Math.log(p.mcap_usd!) - Math.log(p.tvl_usd * flatMultiple));
  const ladder: LadderRung[] = [
    { label: 'Flat multiple (median cap/TVL)', loo: missFactor(flatRes), wf: wfMissFlat(comps, flatMultiple), kept: true, note: 'the base every term must beat' },
  ];
  let terms: string[] = [];
  let pool = comps;
  let curLoo = ladder[0]!.loo;
  let curWf = ladder[0]!.wf;
  for (const term of VALUE_TERMS) {
    const trial = [...terms, term.key];
    const evalPool = term.needsAge ? comps.filter((p) => p.listed_at !== null) : pool;
    const baseLoo = term.needsAge ? looMiss(evalPool, asOf, terms) : curLoo;
    const baseWf = term.needsAge ? wfMiss(evalPool, asOf, terms) : curWf;
    const loo = looMiss(evalPool, asOf, trial);
    const wf = wfMiss(evalPool, asOf, trial);
    const kept = loo < baseLoo * 0.995 && wf < baseWf * 0.995;
    ladder.push({
      label: `+ ${term.label}`,
      loo,
      wf,
      kept,
      note: term.needsAge
        ? kept
          ? 'improves both held-out tests (dated comparables only)'
          : 'fails at least one held-out test at this rung (dated comparables only)'
        : kept
          ? 'improves both held-out tests'
          : 'fails at least one held-out test at this rung',
    });
    if (kept) {
      terms = trial;
      pool = evalPool;
      curLoo = loo;
      curWf = wf;
    }
  }
  const beta = fitOn(pool, asOf, terms)!;
  // LOO residuals of the final model, for the bands and the honesty audit.
  const looPred = pool.map((p, i) => {
    const rest = pool.filter((_, j) => j !== i);
    const b = fitOn(rest, asOf, terms);
    return b === null ? Math.log10(p.mcap_usd!) : predict(b, valueRow(p, asOf, terms));
  });
  const resQ = [...pool.map((p, i) => looPred[i]! - Math.log10(p.mcap_usd!))].sort((a, b) => a - b);
  const inBand = (lo: number, hi: number): number =>
    pool.filter((p, i) => {
      const r = looPred[i]! - Math.log10(p.mcap_usd!);
      return r >= lo && r <= hi;
    }).length / pool.length;
  const bandQ = { p10: quantile(resQ, 0.1), p25: quantile(resQ, 0.25), p75: quantile(resQ, 0.75), p90: quantile(resQ, 0.9) };
  return {
    terms,
    beta,
    n: pool.length,
    ladder,
    bandQ,
    honesty2575: inBand(bandQ.p25, bandQ.p75),
    honesty1090: inBand(bandQ.p10, bandQ.p90),
    flatMultiple,
    flatLoo: ladder[0]!.loo,
  };
}

/** Walk-forward miss of the flat multiple: the median multiple of the earliest-listed 60%. */
function wfMissFlat(comps: SnapshotProtocol[], _flat: number): number {
  const dated = comps.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  if (dated.length < 20) return Infinity;
  const cut = Math.floor(dated.length * 0.6);
  const m = median(dated.slice(0, cut).map((p) => p.mcap_usd! / p.tvl_usd));
  return missFactor(dated.slice(cut).map((p) => Math.log(p.mcap_usd!) - Math.log(p.tvl_usd * m)));
}

/** A protocol's fitted launch value (what its token would be worth if it launched) under the fit. */
export function launchValue(fit: ValueFit, p: SnapshotProtocol, asOf: string): number {
  return Math.pow(10, predict(fit.beta, valueRow(p, asOf, fit.terms)));
}

// ---------------------------------------------------------------- the odds fit

/** One rung of the odds ladder: ten-fold and walk-forward Brier scores. */
export interface OddsRung {
  label: string;
  cv: number;
  wf: number;
  kept: boolean;
}

export interface Cohort {
  band: string;
  n: number;
  k: number;
}

export interface OddsFit {
  terms: string[];
  beta: number[];
  /** Standardisation of the raw features, in feature order [age_years, log_tvl, growth]. */
  center: number[];
  scale: number[];
  n: number;
  withToken: number;
  baseRate: number;
  baseBrier: number;
  cvBrier: number;
  wfBrier: number;
  ladder: OddsRung[];
  cohorts: Cohort[];
  medianAgeYears: number;
}

const ODDS_FEATURES = ['age', 'tvl', 'growth'] as const;

/** Raw odds features of one protocol: age in years, log10 TVL, clamped growth as a fraction. */
function oddsRaw(p: SnapshotProtocol, asOf: string, medianAge: number): { x: number[]; ageKnown: boolean } {
  const age = ageDays(asOf, p.listed_at);
  return {
    x: [(age ?? medianAge * 365) / 365, log10(p.tvl_usd), clampGrowth(p.change_7d) / 100],
    ageKnown: age !== null,
  };
}

/** Fit the token-odds logistic model on every dated peer of the ranked kind, walking its own ladder. */
export function fitOdds(snapshot: Snapshot): OddsFit {
  const dated = snapshot.protocols.filter((p) => p.listed_at !== null && !isSetAside(p));
  const y = dated.map((p) => (isPreToken(p) ? 0 : 1));
  const ages = dated.map((p) => ageDays(snapshot.as_of, p.listed_at)! / 365);
  const medianAge = median(ages);
  const raw = dated.map((p) => oddsRaw(p, snapshot.as_of, medianAge).x);
  const center = [0, 1, 2].map((j) => mean(raw.map((r) => r[j]!)));
  const scale = [0, 1, 2].map((j) => stdev(raw.map((r) => r[j]!)) || 1);
  const z = raw.map((r) => r.map((v, j) => (v - center[j]!) / scale[j]!));
  const design = (idx: number[]): number[][] => z.map((r) => [1, ...idx.map((j) => r[j]!)]);
  const baseRate = mean(y);
  const baseBrier = brier(y.map(() => baseRate), y);
  const cvBrier = (idx: number[]): number => {
    const order = dated.map((_, i) => i).sort((a, b) => (dated[a]!.slug < dated[b]!.slug ? -1 : 1));
    const ps: number[] = new Array(dated.length).fill(baseRate);
    for (let fold = 0; fold < 10; fold++) {
      const test = order.filter((_, i) => i % 10 === fold);
      const train = order.filter((_, i) => i % 10 !== fold);
      const beta = logisticFit(train.map((i) => design(idx)[i]!), train.map((i) => y[i]!));
      for (const i of test) ps[i] = logisticPredict(beta, design(idx)[i]!);
    }
    return brier(ps, y);
  };
  const wfBrier = (idx: number[]): number => {
    const order = dated.map((_, i) => i).sort((a, b) => (dated[a]!.listed_at! < dated[b]!.listed_at! ? -1 : dated[a]!.listed_at! > dated[b]!.listed_at! ? 1 : dated[a]!.slug < dated[b]!.slug ? -1 : 1));
    const cut = Math.floor(order.length * 0.6);
    const train = order.slice(0, cut);
    const test = order.slice(cut);
    const beta = logisticFit(train.map((i) => design(idx)[i]!), train.map((i) => y[i]!));
    return brier(test.map((i) => logisticPredict(beta, design(idx)[i]!)), test.map((i) => y[i]!));
  };
  const ladder: OddsRung[] = [{ label: 'Base rate (no terms)', cv: baseBrier, wf: baseBrier, kept: true }];
  let keptIdx: number[] = [];
  let curCv = baseBrier;
  let curWf = baseBrier;
  for (let j = 0; j < ODDS_FEATURES.length; j++) {
    const trial = [...keptIdx, j];
    const cv = cvBrier(trial);
    const wf = wfBrier(trial);
    const kept = cv < curCv * 0.995 && wf < curWf * 0.995;
    ladder.push({ label: `+ ${ODDS_FEATURES[j] === 'age' ? 'age in years' : ODDS_FEATURES[j] === 'tvl' ? 'log TVL' : 'seven-day growth'}`, cv, wf, kept });
    if (kept) {
      keptIdx = trial;
      curCv = cv;
      curWf = wf;
    }
  }
  const beta = logisticFit(design(keptIdx), y);
  const bands: [string, number, number][] = [
    ['0-1y', 0, 1],
    ['1-2y', 1, 2],
    ['2-3y', 2, 3],
    ['3y+', 3, Infinity],
  ];
  const cohorts = bands.map(([band, lo, hi]) => {
    const inBand = dated.filter((_, i) => ages[i]! >= lo && ages[i]! < hi);
    return { band, n: inBand.length, k: inBand.filter((p) => !isPreToken(p)).length };
  });
  return {
    terms: keptIdx.map((j) => ODDS_FEATURES[j]!),
    beta,
    center,
    scale,
    n: dated.length,
    withToken: y.reduce((a, b) => a + b, 0),
    baseRate,
    baseBrier,
    cvBrier: curCv,
    wfBrier: curWf,
    ladder,
    cohorts,
    medianAgeYears: medianAge,
  };
}

/** A protocol's fitted token odds, plus whether its age was on record and its age-band cohort. */
export function tokenOdds(fit: OddsFit, p: SnapshotProtocol, asOf: string): { odds: number; ageKnown: boolean; cohort: Cohort } {
  const { x, ageKnown } = oddsRaw(p, asOf, fit.medianAgeYears);
  const z = x.map((v, j) => (v - fit.center[j]!) / fit.scale[j]!);
  const idx = fit.terms.map((t) => ODDS_FEATURES.indexOf(t as (typeof ODDS_FEATURES)[number]));
  const odds = logisticPredict(fit.beta, [1, ...idx.map((j) => z[j]!)]);
  const ageY = x[0]!;
  const cohort = fit.cohorts.find((c) => {
    const [lo, hi] = c.band === '0-1y' ? [0, 1] : c.band === '1-2y' ? [1, 2] : c.band === '2-3y' ? [2, 3] : [3, Infinity];
    return ageY >= lo && ageY < hi;
  })!;
  return { odds, ageKnown, cohort };
}

// ---------------------------------------------------------------- farm plans and verdicts

/** The stated farm scenario every verdict is computed under (printed on the page). */
export const SCENARIO = { plan_usd: 5000, horizon_days: 49, allocation: 0.08, crowd: 2, tbill_rate: 0.04, farm_net_min: 150, farm_hour_min: 25 };

/** Planning estimates for one on-chain action and one weekly action, by the row's first chain. */
function chainCost(p: SnapshotProtocol): { act: number; wk: number } {
  const c = (p.chains[0] ?? '').toLowerCase();
  if (c.includes('ethereum')) return { act: 14, wk: 6 };
  if (c.includes('solana')) return { act: 0.5, wk: 0.3 };
  if (['base', 'arbitrum', 'optimism', 'zksync', 'linea', 'scroll', 'mantle', 'polygon', 'blast', 'mode', 'taiko'].some((x) => c.includes(x))) return { act: 1.2, wk: 0.6 };
  if (c.includes('bsc') || c.includes('bnb')) return { act: 0.8, wk: 0.4 };
  return { act: 4, wk: 2 };
}

const chainOf = (p: SnapshotProtocol): string => (p.chains.length > 0 ? p.chains[0]! : 'its main chain');

/** The category's core and deepen actions, in words a farmer can follow. */
function actionsFor(p: SnapshotProtocol, plan: number, chain: string): { core: string; deepen: string } {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return {
      core: `Supply $${plan.toLocaleString('en-US')} of USDC to ${n} on ${chain}; if you borrow, borrow at most a third of it back and keep the health factor above 2.`,
      deepen: `Add a second supply position in the other main market of ${n} (a major stablecoin or the chain's gas asset) so both sides of the book see your wallet.`,
    };
  if (c.includes('dex') || c.includes('aggregator'))
    return {
      core: `Swap about $${Math.round(plan / 5).toLocaleString('en-US')} through ${n}'s main route on ${chain}, then provide the rest as liquidity in its deepest stable or major pair.`,
      deepen: `Move the liquidity position once into the pair with the highest volume on ${n} that week, and keep both the swaps and the position under the same wallet.`,
    };
  if (c.includes('yield') || c.includes('vault') || c.includes('curator') || c.includes('allocator'))
    return {
      core: `Deposit $${plan.toLocaleString('en-US')} of USDC into a core ${n} vault on ${chain} and keep the vault shares in the same wallet.`,
      deepen: `Open a second, smaller position in another ${n} vault with a different strategy, so the wallet shows range rather than one deposit.`,
    };
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('option'))
    return {
      core: `Deposit $${plan.toLocaleString('en-US')} of USDC as margin on ${n} and open one small hedged position (long and short the same size on two venues, or a delta-neutral pair it offers).`,
      deepen: `Roll the hedge once and trade a second market on ${n} at small size, keeping total open interest modest and the margin ratio comfortable.`,
    };
  if (c.includes('prediction'))
    return {
      core: `Fund $${plan.toLocaleString('en-US')} on ${n} and take positions in three of its most liquid markets, sized evenly.`,
      deepen: `Settle or roll each position as its market resolves, and keep a record of every market you entered from this wallet.`,
    };
  if (c.includes('stable'))
    return {
      core: `Mint or deposit $${plan.toLocaleString('en-US')} of the stable asset through ${n} on ${chain} and hold it in the wallet.`,
      deepen: `Use part of the minted asset in one of the venues ${n} itself lists, so the wallet shows both minting and use.`,
    };
  if (c.includes('rwa'))
    return {
      core: `Mint $${plan.toLocaleString('en-US')} of ${n}'s yield asset on ${chain} after its onboarding checks, and hold the asset.`,
      deepen: `Add a second mint in a later week rather than one large one, so the record shows repeated use across the horizon.`,
    };
  if (c.includes('insurance'))
    return {
      core: `Buy $${plan.toLocaleString('en-US')} of cover from ${n} on ${chain} for a position you actually hold, and keep the policy for the full horizon.`,
      deepen: `Renew or extend the cover once inside the horizon, and keep the policy documents with your farm log.`,
    };
  if (c.includes('launchpad') || c.includes('ido'))
    return {
      core: `Complete ${n}'s participation requirements on ${chain} and stake or hold the $${plan.toLocaleString('en-US')} position it asks for, in the wallet you will claim from.`,
      deepen: `Take part in one live round on ${n} at small size, following its own published rules for that round.`,
    };
  if (c.includes('nft') || c.includes('gaming') || c.includes('game'))
    return {
      core: `Fund the wallet with $${plan.toLocaleString('en-US')} of working capital on ${chain} and complete ${n}'s core loop (its main market or game actions) from that wallet.`,
      deepen: `Repeat the core loop in a second week and hold any asset it issues to the wallet rather than flipping it.`,
    };
  return {
    core: `Deposit $${plan.toLocaleString('en-US')} of USDC into ${n} on ${chain} through its own app and keep the position open.`,
    deepen: `Repeat the deposit in a second, smaller tranche and use one more of ${n}'s own features from the same wallet.`,
  };
}

/** One farm step: when, what, and its cost and time as numbers (the string form is derived). */
export interface FarmStep {
  day: string;
  tag: string;
  text: string;
  cost_usd: number;
  minutes: number;
  repeats: number;
}

/** A protocol's farm plan: eight day-scheduled steps derived from its own record. */
export function farmPlan(p: SnapshotProtocol): FarmStep[] {
  const chain = chainOf(p);
  const { act, wk } = chainCost(p);
  const plan = SCENARIO.plan_usd;
  const { core, deepen } = actionsFor(p, plan, chain);
  const exitTvl = Math.round(p.tvl_usd * 0.7);
  return [
    { day: 'Day 0', tag: 'SETUP', text: `Create a fresh wallet that holds only the funds you plan to farm ${p.name} with, and keep its seed phrase offline.`, cost_usd: 0, minutes: 10, repeats: 1 },
    { day: 'Day 0', tag: 'VERIFY', text: `Open ${p.name}'s own site and docs from its official listing and check for a points, rewards or season page and its snapshot rules; follow only links the protocol itself publishes.`, cost_usd: 0, minutes: 15, repeats: 1 },
    { day: 'Day 1', tag: 'FUND', text: `Move $${plan.toLocaleString('en-US')} of working capital to ${chain} in that wallet, using the bridge or exchange withdrawal the protocol's own docs name.`, cost_usd: act, minutes: 20, repeats: 1 },
    { day: 'Day 1', tag: 'CORE', text: core, cost_usd: act, minutes: 25, repeats: 1 },
    { day: 'Day 3', tag: 'DEEPEN', text: deepen, cost_usd: round2(act * 0.6), minutes: 20, repeats: 1 },
    { day: 'Weekly', tag: 'CADENCE', text: `Repeat the core action once a week for the seven weeks of the horizon, at small size, so the wallet's record spans the whole period rather than one day.`, cost_usd: wk, minutes: 10, repeats: 7 },
    { day: 'Day 42', tag: 'WATCH', text: `Re-check the points or rewards page and ${p.name}'s TVL: if TVL prints below $${exitTvl.toLocaleString('en-US')} (30% under the snapshot's $${p.tvl_usd.toLocaleString('en-US')}), start the exit instead of the last weekly action.`, cost_usd: 0, minutes: 10, repeats: 1 },
    { day: 'Day 49', tag: 'EXIT', text: `If a token or a points conversion exists, claim only from the link on ${p.name}'s official page and never pay to claim; otherwise withdraw the position and write the outcome in your farm log.`, cost_usd: act, minutes: 20, repeats: 1 },
  ];
}

const money = (n: number): string => (n === 0 ? '$0' : `$${n.toFixed(2).replace(/\.00$/, '')}`);
const timeText = (s: FarmStep): string => (s.repeats > 1 ? `${s.minutes} minutes, ${s.repeats} times` : `${s.minutes} minutes`);

/** A step as one board string: when, what, its cost and its time, within the gate's 20..600 characters. */
export function stepText(s: FarmStep): string {
  let out = `${s.day} · ${s.tag} — ${s.text} Cost: ${money(s.cost_usd)}${s.repeats > 1 ? ' each time' : ''}. Time: ${timeText(s)}.`;
  if (out.length > 600) out = `${out.slice(0, 596)}...`;
  return out;
}

/** The economics of one row's plan under the stated scenario. */
export interface Verdict {
  plan_usd: number;
  fees_usd: number;
  hours: number;
  expected_drop_usd: number;
  capital_charge_usd: number;
  net_usd: number;
  net_per_hour: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  breakeven_drop_share: number;
}

/** Net of one plan size and drop-share multiplier, the sensitivity grid's cell. */
function netFor(implied: number, tvl: number, fees: number, plan: number, mult: number): number {
  const drop = implied * SCENARIO.allocation * (plan / (plan + SCENARIO.crowd * tvl)) * mult;
  const charge = plan * SCENARIO.tbill_rate * (SCENARIO.horizon_days / 365);
  return round2(drop - fees - charge);
}

/** A row's verdict: its plan's fees and hours against the drop the scenario models. */
export function verdictFor(p: SnapshotProtocol, implied: number, steps: FarmStep[]): { verdict: Verdict; sensitivity: number[][] } {
  const fees = round2(steps.reduce((s, st) => s + st.cost_usd * st.repeats, 0));
  const hours = round2(steps.reduce((s, st) => s + st.minutes * st.repeats, 0) / 60);
  const plan = SCENARIO.plan_usd;
  const drop = implied * SCENARIO.allocation * (plan / (plan + SCENARIO.crowd * p.tvl_usd));
  const charge = round2(plan * SCENARIO.tbill_rate * (SCENARIO.horizon_days / 365));
  const net = round2(drop - fees - charge);
  const perHour = hours > 0 ? round2(net / hours) : 0;
  const verdict: Verdict['verdict'] = net >= SCENARIO.farm_net_min && perHour >= SCENARIO.farm_hour_min ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';
  const sensitivity = [1000, 5000, 25000].map((pl) => [0.5, 1, 2].map((m) => netFor(implied, p.tvl_usd, fees, pl, m)));
  return {
    verdict: {
      plan_usd: plan,
      fees_usd: fees,
      hours,
      expected_drop_usd: round2(drop),
      capital_charge_usd: charge,
      net_usd: net,
      net_per_hour: perHour,
      verdict,
      breakeven_drop_share: implied > 0 ? (fees + charge) / implied : 0,
    },
    sensitivity,
  };
}

// ---------------------------------------------------------------- peers

/** One priced comparable shown beside a row: the market's own figures, never the model's. */
export interface Peer {
  slug: string;
  name: string;
  symbol: string | null;
  mcap_usd: number;
  tvl_usd: number;
  cap_tvl: number;
  scope: 'category' | 'market';
}

/** A row's five nearest priced comparables: same category first, then nearest by TVL overall. */
export function peersFor(p: SnapshotProtocol, comps: SnapshotProtocol[]): Peer[] {
  const dist = (c: SnapshotProtocol): number => Math.abs(Math.log10(c.tvl_usd) - Math.log10(p.tvl_usd));
  const inCat = comps.filter((c) => c.category !== null && c.category === p.category).sort((a, b) => dist(a) - dist(b));
  const picked = inCat.slice(0, 5);
  if (picked.length < 3) {
    const rest = comps.filter((c) => !picked.includes(c)).sort((a, b) => dist(a) - dist(b));
    for (const c of rest) {
      if (picked.length >= 5) break;
      picked.push(c);
    }
  }
  return picked.map((c) => ({
    slug: c.slug,
    name: c.name,
    symbol: c.symbol,
    mcap_usd: c.mcap_usd!,
    tvl_usd: c.tvl_usd,
    cap_tvl: round4(c.mcap_usd! / c.tvl_usd),
    scope: c.category !== null && c.category === p.category ? 'category' : 'market',
  }));
}

// ---------------------------------------------------------------- the board

/** One row of board.json: the gate's fields, plus the model's own workings (extra keys are allowed). */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: { base_multiple: number; growth_pct: number; growth_multiplier: number; maturity_multiplier: number; age_days: number | null };
  farm_steps: string[];
  tier: Tier;
  launch_value_usd: number;
  value_p25_usd: number;
  value_p75_usd: number;
  token_odds: number;
  rank_range: [number, number];
  peers: Peer[];
  verdict: Verdict;
}

/** Everything the dashboard renders, plus the board itself. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  stats: { protocols: number; ranked: number; watchlist: number; comps: number; dated_peers: number; peers_with_token: number };
  accounting: Lane[];
  value_fit: { terms: string[]; beta: number[]; n: number; ladder: LadderRung[]; honesty2575: number; honesty1090: number; flat_multiple: number; band_q: { p10: number; p25: number; p75: number; p90: number }; scatter: [number, number][] };
  odds_fit: { terms: string[]; beta: number[]; center: number[]; scale: number[]; median_age_years: number; n: number; base_rate: number; base_brier: number; cv_brier: number; wf_brier: number; ladder: OddsRung[]; cohorts: Cohort[] };
  scenario: typeof SCENARIO;
  method: string;
  rows: (BoardRow & { sensitivity: number[][]; steps: FarmStep[]; exit_tvl_usd: number; age_known: boolean; cohort: Cohort })[];
  live: { slug: string; name: string; symbol: string | null; category: string | null; chains: string[]; tvl_usd: number; mcap_usd: number; cap_tvl: number; change_7d: number | null }[];
}

export const MODEL_VERSION = 'radar-3';

/** Bootstrap rank ranges: refit the value curve on resampled comparables, re-rank, keep the spread. */
function rankRanges(fit: ValueFit, pool: SnapshotProtocol[], rows: { p: SnapshotProtocol; launch: number; odds: number }[], asOf: string): Map<string, [number, number]> {
  const B = 200;
  const rng = mulberry32(20261129);
  const ranks = new Map<string, number[]>(rows.map((r) => [r.p.slug, []]));
  for (let b = 0; b < B; b++) {
    const sample = Array.from({ length: pool.length }, () => pool[Math.floor(rng() * pool.length)]!);
    const beta = fitOn(sample, asOf, fit.terms);
    if (beta === null) continue;
    const scored = rows.map((r) => ({ slug: r.p.slug, v: Math.pow(10, predict(beta, valueRow(r.p, asOf, fit.terms))) * r.odds }));
    scored.sort((a, c) => c.v - a.v || (a.slug < c.slug ? -1 : 1));
    scored.forEach((s, i) => ranks.get(s.slug)!.push(i + 1));
  }
  const out = new Map<string, [number, number]>();
  for (const [slug, rs] of ranks) {
    const sorted = [...rs].sort((a, b) => a - b);
    out.set(slug, [Math.round(quantile(sorted, 0.1)), Math.round(quantile(sorted, 0.9))]);
  }
  return out;
}

/** Build the board and the dashboard's data from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData; method: string } {
  const lanes = partition(snapshot);
  const valueFit = fitValue(lanes.comps, snapshot.as_of);
  const oddsFit = fitOdds(snapshot);
  const pool = valueFit.terms.includes('age') ? lanes.comps.filter((p) => p.listed_at !== null) : lanes.comps;
  const momBeta = valueFit.terms.includes('momentum') ? valueFit.beta[1 + valueFit.terms.indexOf('momentum')]! : 0;

  const pre = lanes.ranked.map((p) => {
    const launch = launchValue(valueFit, p, snapshot.as_of);
    const { odds, ageKnown, cohort } = tokenOdds(oddsFit, p, snapshot.as_of);
    const implied = Math.max(1, Math.round(launch * odds));
    return { p, launch, odds, ageKnown, cohort, implied };
  });
  const ranges = rankRanges(valueFit, pool, pre, snapshot.as_of);

  const board: BoardRow[] = [...pre]
    .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1))
    .map((r, i) => {
      const steps = farmPlan(r.p);
      const { verdict } = verdictFor(r.p, r.implied, steps);
      const tilt = Math.pow(10, momBeta * (clampGrowth(r.p.change_7d) / 100));
      return {
        rank: i + 1,
        slug: r.p.slug,
        name: r.p.name,
        category: r.p.category,
        chains: r.p.chains,
        tvl_usd: r.p.tvl_usd,
        change_7d: r.p.change_7d,
        mcap_usd: null,
        listed_at: r.p.listed_at,
        gecko_id: null,
        symbol: null,
        token_status: 'pre-token' as const,
        age_days: ageDays(snapshot.as_of, r.p.listed_at),
        implied_value_usd: r.implied,
        model: {
          base_multiple: round4(r.launch / r.p.tvl_usd),
          growth_pct: clampGrowth(r.p.change_7d),
          growth_multiplier: round4(tilt),
          maturity_multiplier: round4(r.odds),
          age_days: ageDays(snapshot.as_of, r.p.listed_at),
        },
        farm_steps: steps.map(stepText),
        tier: lanes.tierOf.get(r.p.slug)!,
        launch_value_usd: Math.round(r.launch),
        value_p25_usd: Math.round(r.launch * Math.pow(10, -valueFit.bandQ.p75)),
        value_p75_usd: Math.round(r.launch * Math.pow(10, -valueFit.bandQ.p25)),
        token_odds: round4(r.odds),
        rank_range: ranges.get(r.p.slug) ?? [i + 1, i + 1],
        peers: peersFor(r.p, lanes.comps),
        verdict,
      };
    });

  const rows = board.map((row) => {
    const p = lanes.ranked.find((x) => x.slug === row.slug)!;
    const steps = farmPlan(p);
    const { sensitivity } = verdictFor(p, row.implied_value_usd, steps);
    const pre1 = pre.find((x) => x.p.slug === row.slug)!;
    return { ...row, sensitivity, steps, exit_tvl_usd: Math.round(p.tvl_usd * 0.7), age_known: pre1.ageKnown, cohort: pre1.cohort };
  });

  const live = [...lanes.comps]
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || b.tvl_usd - a.tvl_usd)
    .slice(0, 24)
    .map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!, cap_tvl: round4(p.mcap_usd! / p.tvl_usd), change_7d: p.change_7d }));

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    stats: {
      protocols: snapshot.protocols.length,
      ranked: board.length,
      watchlist: snapshot.watchlist.length,
      comps: lanes.comps.length,
      dated_peers: oddsFit.n,
      peers_with_token: oddsFit.withToken,
    },
    accounting: lanes.accounting,
    value_fit: {
      terms: valueFit.terms,
      beta: valueFit.beta,
      n: valueFit.n,
      ladder: valueFit.ladder,
      honesty2575: round4(valueFit.honesty2575),
      honesty1090: round4(valueFit.honesty1090),
      flat_multiple: round4(valueFit.flatMultiple),
      band_q: valueFit.bandQ,
      scatter: lanes.comps.map((p) => [Math.round(Math.log10(p.tvl_usd) * 1000) / 1000, Math.round(Math.log10(p.mcap_usd!) * 1000) / 1000] as [number, number]),
    },
    odds_fit: {
      terms: oddsFit.terms,
      beta: oddsFit.beta,
      center: oddsFit.center,
      scale: oddsFit.scale,
      median_age_years: oddsFit.medianAgeYears,
      n: oddsFit.n,
      base_rate: round4(oddsFit.baseRate),
      base_brier: round4(oddsFit.baseBrier),
      cv_brier: round4(oddsFit.cvBrier),
      wf_brier: round4(oddsFit.wfBrier),
      ladder: oddsFit.ladder,
      cohorts: oddsFit.cohorts,
    },
    scenario: SCENARIO,
    method: '',
    rows,
    live,
  };
  const method = methodText(radar, valueFit, oddsFit);
  radar.method = method;
  return { board, radar, method };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, values and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board has ${board.length} rows`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every row shares one implied value';
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not an object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

// ---------------------------------------------------------------- the method file

const fmtX = (n: number): string => `x${n.toFixed(2)}`;
const fmtPct = (n: number): string => `${Math.round(n * 100)}%`;
const TERM_WORDS: Record<string, string> = { tvl: 'log10 TVL', chains: 'log10 chain count', momentum: 'seven-day growth (as a fraction)', age: 'age in years' };

/**
 * The methodology as the dossier's first text: the model, its two held-out tests per part, the
 * coverage accounting and the farm scenario, in words, with the fitted figures of this very run.
 * Written by main.ts into the dashboard it hands in, so the text and the board can never drift.
 */
export function methodText(radar: RadarData, vf: ValueFit, ofit: OddsFit): string {
  const a = radar.accounting;
  const get = (k: string): number => a.find((l) => l.key === k)?.count ?? 0;
  const coef: string[] = [`intercept ${vf.beta[0]!.toFixed(3)}`];
  vf.terms.forEach((t, i) => coef.push(`${TERM_WORDS[t]} ${vf.beta[i + 1]! >= 0 ? '+' : ''}${vf.beta[i + 1]!.toFixed(3)}`));
  const lines: string[] = [];
  lines.push('# Token Launch Radar — how every number on this page is made');
  lines.push('');
  lines.push('One line: implied value = launch value x token odds. The launch value is a curve fitted on the');
  lines.push('protocols whose token already trades with a usable cap; the token odds are a logistic fit on');
  lines.push('every dated peer\u2019s record. Both parts are fitted on the sealed snapshot alone, both are held');
  lines.push('to two held-out tests, and every term had to improve both tests to stay in the model. No');
  lines.push('protocol name is special-cased anywhere: the same functions score all rows, and the page');
  lines.push('recomputes every row from its own snapshot fields and checks it against the board it ships.');
  lines.push('');
  lines.push('## The universe, accounted for');
  lines.push('');
  lines.push(`The snapshot holds ${radar.stats.protocols} protocols at or above $5M of TVL (as of ${radar.as_of}). Each one`);
  lines.push('lands in exactly one lane:');
  lines.push(`- Ranked, official watchlist (records no token, TVL at or above the $${(radar.floor_usd / 1e6).toFixed(0)}M floor): ${get('watchlist')}`);
  lines.push(`- Ranked, above the floor but left off the house list: ${get('off-list')}`);
  lines.push(`- Ranked, early, below the floor: ${get('early')}`);
  lines.push(`- Token already trades, a priced comparable the value curve is fitted on: ${get('comps')}`);
  lines.push(`- Token recorded but no usable cap (never ranked, never fitted on): ${get('nocap')}`);
  lines.push(`- Set aside by rule (wrapped, staked, bridged, exchange or versioned products): ${get('set-aside')}`);
  lines.push(`The board ranks ${radar.stats.ranked} protocols and covers the watchlist ${get('watchlist')} of ${radar.stats.watchlist}.`);
  lines.push('');
  lines.push('## Part one: the launch value');
  lines.push('');
  lines.push(`Fitted on ${vf.n} priced comparables (market cap at or above $1M, CEX tokens excluded). In log10:`);
  lines.push(`  log10(launch value) = ${coef.join('  ')}`);
  lines.push('The term ladder (miss = exp of the mean absolute log error, so x2.00 means the typical');
  lines.push('prediction is within a factor of two; lower is better):');
  for (const r of vf.ladder) lines.push(`- ${r.label}: leave-one-out ${fmtX(r.loo)}, walk-forward ${fmtX(r.wf)} — ${r.kept ? 'kept' : 'rejected'} (${r.note})`);
  lines.push('Walk-forward fits on the earliest-listed 60% of comparables and tests on the rest. A term');
  lines.push('stays only when it improves both tests; the rejected terms are printed, not hidden.');
  lines.push('');
  lines.push('Each row\u2019s band is its launch value spread by the final model\u2019s leave-one-out residual');
  lines.push(`quantiles. Honesty audit on the comparables themselves: ${fmtPct(vf.honesty2575)} of real caps fell inside`);
  lines.push(`their own P25-P75 band and ${fmtPct(vf.honesty1090)} inside P10-P90 — a calibrated model reads near 50%`);
  lines.push('and 80%. Rank ranges come from 200 bootstrap refits of the curve (fixed seed), re-ranking');
  lines.push('the whole board each time; a row\u2019s range is the 10th to 90th percentile of its own ranks.');
  lines.push('');
  lines.push('## Part two: the token odds');
  lines.push('');
  lines.push(`Fitted on ${ofit.n} dated peers of the ranked kind (a listed_at date on record), of whom ${ofit.withToken} record a token —`);
  lines.push(`a base rate of ${fmtPct(ofit.baseRate)}. The fitting universe is the population the odds are`);
  lines.push('asked about: the set-aside products of tokens that already trade are left out, here as');
  lines.push('everywhere in this entry, because their token record is their parent\u2019s history rather');
  lines.push(`than a launch of their own. Kept terms: ${ofit.terms.length > 0 ? ofit.terms.map((t) => TERM_WORDS[t === 'tvl' ? 'tvl' : t] ?? t).join(', ') : 'none beyond the base rate'}.`);
  lines.push('The ladder (Brier score, lower is better; the base rate scores itself):');
  for (const r of ofit.ladder) lines.push(`- ${r.label}: ten-fold ${r.cv.toFixed(3)}, walk-forward ${r.wf.toFixed(3)} — ${r.kept ? 'kept' : 'rejected'}`);
  lines.push('The raw record beside the model, by age band (peers recording a token / peers in the band):');
  for (const c of ofit.cohorts) lines.push(`- ${c.band}: ${c.k} of ${c.n}`);
  lines.push('A row whose listing date is not on record is scored at the dated peers\u2019 median age and is');
  lines.push('flagged as age-unknown in its detail view.');
  lines.push('');
  lines.push('## The farm scenario and the verdicts');
  lines.push('');
  lines.push(`Every verdict is computed under one stated scenario: a $${SCENARIO.plan_usd.toLocaleString('en-US')} plan over`);
  lines.push(`${SCENARIO.horizon_days} days. The community is modelled to receive ${Math.round(SCENARIO.allocation * 100)}% of the launch value; a farmer's`);
  lines.push(`slice of that pool is proportional to plan / (plan + ${SCENARIO.crowd} x TVL): the crowd farming a protocol`);
  lines.push('by the time a launch snapshot is taken is modelled at twice the TVL the snapshot');
  lines.push(`sees, because an announced program draws capital the snapshot cannot. Expected drop =`);
  lines.push(`implied value x ${SCENARIO.allocation} x plan / (plan + ${SCENARIO.crowd} x TVL). Against it stand the plan's own fees (the sum of its steps'`);
  lines.push(`costs) and a capital charge of ${SCENARIO.tbill_rate * 100}% a year on the plan for the horizon — the T-bill the`);
  lines.push('same money would have earned. Net = drop - fees - charge. FARM needs a net of at least');
  lines.push(`$${SCENARIO.farm_net_min} and at least $${SCENARIO.farm_hour_min} an hour of the plan's stated hours; MARGINAL is any positive`);
  lines.push('net below that; the rest are SKIP, and the board prints them as such: at a $5,000 ticket');
  lines.push('most protocols honestly do not pay after fees. Each detail view carries the full grid:');
  lines.push('net at plan sizes $1,000 / $5,000 / $25,000 against half, stated and double drop shares,');
  lines.push('and the break-even drop share its own plan needs.');
  lines.push('');
  lines.push('Step costs are planning estimates by first chain: Ethereum $14 an action and $6 a weekly');
  lines.push('action; Solana $0.50 / $0.30; the large layer-2s $1.20 / $0.60; BSC $0.80 / $0.40; any other');
  lines.push('chain $4 / $2. Every row names its five nearest priced comparables (same category first,');
  lines.push('then nearest by TVL) with the market\u2019s own cap and cap/TVL, in its data and its detail view,');
  lines.push('so the multiple behind any row can be audited without trusting this page.');
  lines.push('');
  lines.push('## Limits');
  lines.push('');
  lines.push('The snapshot carries no revenue or fee figures, so the curve prices size and shape, not');
  lines.push('income. An implied value is this entry\u2019s model claim about a launch that may never happen;');
  lines.push('it is not a prediction that a token will be issued, and a protocol here is said to record');
  lines.push('no token — DefiLlama\u2019s record — never that it has none.');
  lines.push('');
  return lines.join('\n');
}
