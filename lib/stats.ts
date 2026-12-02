// Survey statistics. Pure functions, unit-tested in stats.test.ts.
//
// Conventions
// - Proportions are 0..1.
// - Weighted samples are summarised by Kish's effective sample size
//   nEff = (Σw)² / Σw², which shrinks n by the design effect of weighting.
//   Using raw n for weighted data overstates confidence.
// - 95% confidence throughout (z = 1.96), matching Tracksuit's stated standard.

import type { Indicator } from "./domain.ts";

export const Z95 = 1.959964;
const Z80_POWER = 0.841621;

export function kishNeff(sumW: number, sumW2: number): number {
  return sumW2 > 0 ? (sumW * sumW) / sumW2 : 0;
}

/** Margin of error (half-width of the 95% normal interval). Defaults to worst case p = 0.5. */
export function marginOfError(nEff: number, p = 0.5): number {
  if (nEff <= 0) return 1;
  return Z95 * Math.sqrt((p * (1 - p)) / nEff);
}

/** Wilson score interval: well-behaved for small n and p near 0 or 1, unlike p ± MoE. */
export function wilson(p: number, nEff: number, z = Z95): [number, number] {
  if (nEff <= 0) return [0, 1];
  const z2 = z * z;
  const denom = 1 + z2 / nEff;
  const centre = (p + z2 / (2 * nEff)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / nEff + z2 / (4 * nEff * nEff))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/**
 * Sample indicator, using the thresholds in Tracksuit's API data dictionary
 * (docs/RESEARCH.md S8): RELIABLE 200+ respondents, DIRECTIONAL 100–199,
 * INSUFFICIENT under 100. These count raw respondents; the precision maths
 * below uses the (smaller) effective sample size, which accounts for weighting.
 */
export const RELIABLE_MIN_N = 200;
export const DIRECTIONAL_MIN_N = 100;

export function indicatorFor(n: number): Indicator {
  if (n >= RELIABLE_MIN_N) return "RELIABLE";
  if (n >= DIRECTIONAL_MIN_N) return "DIRECTIONAL";
  return "INSUFFICIENT";
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, |error| < 1.5e-7). */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

export interface ChangeTest {
  from: number;
  to: number;
  diff: number; // percentage points as proportion (to - from)
  z: number;
  pValue: number;
  significant: boolean;
}

/**
 * Two-proportion z-test between two *independent* samples (e.g. two
 * non-overlapping 3-month windows). Overlapping rolling windows share
 * respondents and must not be compared with this test.
 */
export function twoProportionTest(p1: number, n1: number, p2: number, n2: number, alpha = 0.05): ChangeTest {
  const se = Math.sqrt((p1 * (1 - p1)) / Math.max(n1, 1) + (p2 * (1 - p2)) / Math.max(n2, 1));
  const diff = p2 - p1;
  const z = se > 0 ? diff / se : 0;
  const pValue = 2 * (1 - normalCdf(Math.abs(z)));
  return { from: p1, to: p2, diff, z, pValue, significant: pValue < alpha && n1 > 0 && n2 > 0 };
}

/**
 * Minimum detectable change (two-sided α = 0.05, 80% power) between two
 * equal-sized independent samples of effective size nEff at baseline p.
 * "With this filter, a move smaller than X points can't be told apart from noise."
 */
export function minimumDetectableChange(p: number, nEff: number): number {
  if (nEff <= 0) return 1;
  const pp = Math.min(Math.max(p, 0.05), 0.95);
  return (Z95 + Z80_POWER) * Math.sqrt((2 * pp * (1 - pp)) / nEff);
}

/** Effective sample needed for a target margin of error at proportion p. */
export function requiredNeffForMoe(targetMoe: number, p = 0.5): number {
  return Math.ceil((Z95 * Z95 * p * (1 - p)) / (targetMoe * targetMoe));
}

/** Effective sample (per window, per group) needed to detect a change of `delta` with 80% power. */
export function requiredNeffForChange(delta: number, p: number): number {
  const pp = Math.min(Math.max(p, 0.05), 0.95);
  return Math.ceil((2 * pp * (1 - pp) * (Z95 + Z80_POWER) ** 2) / (delta * delta));
}
