// SPDX-License-Identifier: Apache-2.0

import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { SITE_ID, siteOf } from "../site";
import type { ElementId, ModelState } from "../types";

/**
 * Discipline-neutral asynchronous analysis-run contract (permitzip/mutinybim#306).
 *
 * Keeps heavy, off-thread simulations (thermal/energy, daylighting, structural
 * FEA, hydraulic transients) completely outside the synchronous edit commit
 * path. Commit hooks perform an O(|changedIds|) staleness check in 0 ms solver
 * time and mark affected runs `"stale"` without invoking any solver.
 */

export type AnalysisRunStatus = "idle" | "queued" | "running" | "succeeded" | "failed" | "stale";

export type AnalysisDiagnosticSeverity = "info" | "warning" | "error";

export interface AnalysisDiagnostic {
  readonly code: string;
  readonly severity: AnalysisDiagnosticSeverity;
  readonly message: string;
  readonly elementIds?: readonly ElementId[];
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface AnalysisRunSpec {
  readonly id: string;
  readonly engine: string;
  readonly engineVersion: string;
  readonly inputFingerprint: string;
  readonly watchedElementIds: readonly ElementId[];
  readonly watchedKinds?: readonly string[];
  readonly modelRevision: number;
  readonly createdAt: string;
}

export interface AnalysisRunRecord<TMetrics = Readonly<Record<string, unknown>>> extends AnalysisRunSpec {
  readonly status: AnalysisRunStatus;
  readonly completedAt?: string;
  readonly durationMs?: number;
  readonly metrics?: TMetrics;
  readonly warnings: readonly string[];
  readonly diagnostics: readonly AnalysisDiagnostic[];
  readonly error?: string;
}

const watchedIdSetCache = new WeakMap<readonly ElementId[], ReadonlySet<string>>();
const watchedKindSetCache = new WeakMap<readonly string[], ReadonlySet<string>>();

function cachedIdSet(ids: readonly ElementId[]): ReadonlySet<string> {
  let set = watchedIdSetCache.get(ids);
  if (!set) {
    set = new Set<string>(ids);
    watchedIdSetCache.set(ids, set);
  }
  return set;
}

function cachedKindSet(kinds: readonly string[]): ReadonlySet<string> {
  let set = watchedKindSetCache.get(kinds);
  if (!set) {
    set = new Set<string>(kinds);
    watchedKindSetCache.set(kinds, set);
  }
  return set;
}

function byLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compute a deterministic SHA-256 fingerprint (`sha256:<hex>`) over the sorted
 * watched elements in `model`, the active site frame, and optional extra solver
 * parameters. Identical inputs always produce the exact same digest.
 */
export function computeAnalysisInputFingerprint(
  model: Pick<ModelState, "elements">,
  elementIds: readonly ElementId[],
  extra?: Readonly<Record<string, unknown>>,
): string {
  const uniqueIds = [...new Set<string>(elementIds)].sort(byLex);
  const elements = uniqueIds.map((id) => {
    const el = model.elements[id];
    if (!el) return { id, present: false };
    return {
      id,
      present: true,
      kind: el.kind,
      version: el.version,
      element: el,
    };
  });
  const payload: Record<string, unknown> = {
    elements,
    site: siteOf(model),
  };
  if (extra !== undefined) payload.extra = extra;
  return payloadDigest(canonicalBytes(payload));
}

/**
 * O(|changedIds|) incremental staleness check with 0 ms solver work on commit.
 *
 * Returns `true` when any changed id is in `run.watchedElementIds` or when
 * `model` is provided and the changed element's `kind` is listed in
 * `run.watchedKinds` (catching newly created spaces/walls/openings or site
 * edits that were not yet present when the run started).
 */
export function isAnalysisRunStale(
  run: AnalysisRunSpec,
  changedIds: ReadonlySet<string> | readonly string[],
  model?: Pick<ModelState, "elements">,
): boolean {
  const watchedIds = cachedIdSet(run.watchedElementIds);
  const watchedKinds = run.watchedKinds && run.watchedKinds.length > 0 ? cachedKindSet(run.watchedKinds) : null;

  for (const id of changedIds) {
    if (watchedIds.has(id)) return true;
    if (watchedKinds) {
      if (id === SITE_ID && watchedKinds.has("site")) return true;
      const el = model?.elements[id];
      if (el && watchedKinds.has(el.kind)) return true;
    }
  }
  return false;
}

/**
 * Pure state transition: marks `run` as `"stale"` when any changed id touches
 * its watched dependency set, or returns the exact same `run` reference when
 * untouched (or already `"stale"` / `"idle"`).
 */
export function markAnalysisRunStaleIfTouched<TMetrics = Readonly<Record<string, unknown>>>(
  run: AnalysisRunRecord<TMetrics>,
  changedIds: ReadonlySet<string> | readonly string[],
  model?: Pick<ModelState, "elements">,
): AnalysisRunRecord<TMetrics> {
  if (run.status === "stale" || run.status === "idle") return run;
  if (!isAnalysisRunStale(run, changedIds, model)) return run;
  return { ...run, status: "stale" };
}
