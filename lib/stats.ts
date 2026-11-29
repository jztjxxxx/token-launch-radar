// Small statistics toolkit for the token radar's model fitting (Node 22, standard library only).
// Everything here is deterministic: the only randomness is a seeded PRNG, so the program's two
// grading runs produce byte-identical output.

/** mulberry32: a tiny seeded PRNG, stable across platforms and Node versions. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The q-quantile of an ascending-sorted array, linear interpolation (type 7). */
export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0]!;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/** Median of an unsorted array (does not mutate the input). */
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return quantile(s, 0.5);
}

/** Arithmetic mean. */
export function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Sample standard deviation. */
export function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1));
}

/**
 * Ordinary least squares for y ~ X (X rows carry their own intercept column when wanted).
 * Solves the normal equations by Gauss-Jordan with partial pivoting; returns null when singular.
 */
export function ols(X: number[][], y: number[]): number[] | null {
  const n = X.length;
  const k = X[0]!.length;
  const a: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const b: number[] = new Array<number>(k).fill(0);
  for (let i = 0; i < n; i++) {
    const xi = X[i]!;
    for (let r = 0; r < k; r++) {
      b[r] += xi[r]! * y[i]!;
      for (let c = 0; c < k; c++) a[r]![c] += xi[r]! * xi[c]!;
    }
  }
  // Tiny ridge for numerical stability; far too small to move any coefficient that matters.
  for (let r = 0; r < k; r++) a[r]![r] += 1e-10;
  for (let col = 0, row = 0; col < k && row < k; col++, row++) {
    let piv = row;
    for (let i = row + 1; i < k; i++) if (Math.abs(a[i]![col]!) > Math.abs(a[piv]![col]!)) piv = i;
    if (Math.abs(a[piv]![col]!) < 1e-12) return null;
    [a[row], a[piv]] = [a[piv]!, a[row]!];
    [b[row], b[piv]] = [b[piv]!, b[row]!];
    const d = a[row]![col]!;
    for (let j = col; j < k; j++) a[row]![j]! /= d;
    b[row]! /= d;
    for (let i = 0; i < k; i++) {
      if (i === row) continue;
      const f = a[i]![col]!;
      if (f === 0) continue;
      for (let j = col; j < k; j++) a[i]![j]! -= f * a[row]![j]!;
      b[i]! -= f * b[row]!;
    }
  }
  return b;
}

/** Predict one row with an OLS coefficient vector. */
export function predict(beta: number[], x: number[]): number {
  return beta.reduce((s, b, i) => s + b * x[i]!, 0);
}

/**
 * Logistic regression by IRLS (Newton) with a small L2 penalty, for a binary outcome.
 * Features are used as given (the caller standardises). Returns coefficients, intercept first.
 */
export function logisticFit(X: number[][], y: number[], ridge = 1e-4, iters = 60): number[] {
  const k = X[0]!.length;
  let beta: number[] = new Array<number>(k).fill(0);
  const sigmoid = (z: number): number => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
  for (let it = 0; it < iters; it++) {
    const g: number[] = new Array<number>(k).fill(0);
    const H: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (let i = 0; i < X.length; i++) {
      const xi = X[i]!;
      const p = sigmoid(predict(beta, xi));
      const w = Math.max(p * (1 - p), 1e-9);
      const r = y[i]! - p;
      for (let a = 0; a < k; a++) {
        g[a] += xi[a]! * r - ridge * beta[a]!;
        for (let c = 0; c < k; c++) H[a]![c] += xi[a]! * xi[c]! * w + (a === c ? ridge : 0);
      }
    }
    const step = solveLinear(H, g);
    if (step === null) break;
    let moved = 0;
    beta = beta.map((v, i) => {
      const nv = v + step[i]!;
      moved = Math.max(moved, Math.abs(step[i]!));
      return nv;
    });
    if (moved < 1e-9) break;
  }
  return beta;
}

/** Solve A x = b for a small dense system; null when singular. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const k = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0, row = 0; col < k && row < k; col++, row++) {
    let piv = row;
    for (let i = row + 1; i < k; i++) if (Math.abs(M[i]![col]!) > Math.abs(M[piv]![col]!)) piv = i;
    if (Math.abs(M[piv]![col]!) < 1e-12) return null;
    [M[row], M[piv]] = [M[piv]!, M[row]!];
    const d = M[row]![col]!;
    for (let j = col; j <= k; j++) M[row]![j]! /= d;
    for (let i = 0; i < k; i++) {
      if (i === row) continue;
      const f = M[i]![col]!;
      if (f === 0) continue;
      for (let j = col; j <= k; j++) M[i]![j]! -= f * M[row]![j]!;
    }
  }
  return M.map((row) => row[k]!);
}

/** Logistic probability for one row. */
export function logisticPredict(beta: number[], x: number[]): number {
  const z = predict(beta, x);
  return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));
}

/** Brier score of probabilistic predictions against 0/1 outcomes. */
export function brier(ps: number[], y: number[]): number {
  return mean(ps.map((p, i) => (p - y[i]!) * (p - y[i]!)));
}

/** The miss factor of log-space predictions: exp(mean |ln(pred/actual)|), printed as "x2.53". */
export function missFactor(residualsLn: number[]): number {
  return Math.exp(mean(residualsLn.map((r) => Math.abs(r))));
}

/** Round to 4 decimal places, the board's display precision. */
export const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Round to 2 decimal places (money in the dashboard's detail data). */
export const round2 = (n: number): number => Math.round(n * 100) / 100;
