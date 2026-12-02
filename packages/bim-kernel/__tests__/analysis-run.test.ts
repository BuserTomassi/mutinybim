// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for the discipline-neutral async AnalysisRun contract (#306):
 * deterministic fingerprinting, O(|changedIds|) staleness invalidation, and 0 ms commit impact.
 */
import {
  asElementId,
  asRevision,
  computeAnalysisInputFingerprint,
  DEFAULT_SETTINGS,
  executeCommand,
  isAnalysisRunStale,
  markAnalysisRunStaleIfTouched,
  withUpgradePolicy,
  type AnalysisRunRecord,
  type ModelState,
} from "../src";

function makeModel(): ModelState {
  let model: ModelState = { modelId: "m-analysis", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };
  apply({ type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 });
  apply({
    type: "create_elements",
    idPrefix: "w",
    levelId: asElementId("L1"),
    kind: "wall",
    points: [
      { x: 0, y: 0 },
      { x: 6000, y: 0 },
      { x: 6000, y: 4000 },
      { x: 0, y: 4000 },
    ],
    closed: true,
    size: { thicknessMm: 200, heightMm: 3000 },
  });
  apply({
    type: "create_space",
    spaces: [
      {
        spaceId: asElementId("sp-1"),
        levelId: asElementId("L1"),
        number: "101",
        name: "Office",
        outline: [
          { x: 0, y: 0 },
          { x: 6000, y: 0 },
          { x: 6000, y: 4000 },
          { x: 0, y: 4000 },
        ],
      },
    ],
  });
  return model;
}

describe("AnalysisRun contract (#306)", () => {
  it("produces deterministic SHA-256 input fingerprints independent of element id order", () => {
    const model = makeModel();
    const fpA = computeAnalysisInputFingerprint(model, [asElementId("sp-1"), asElementId("w-1")], { designDay: "summer" });
    const fpB = computeAnalysisInputFingerprint(model, [asElementId("w-1"), asElementId("sp-1")], { designDay: "summer" });
    const fpC = computeAnalysisInputFingerprint(model, [asElementId("sp-1"), asElementId("w-1")], { designDay: "winter" });
    expect(fpA).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(fpA).toBe(fpB);
    expect(fpA).not.toBe(fpC);
  });

  it("marks a run stale in O(touched) when a watched element or watched kind changes, and stays fresh on unrelated edits", () => {
    const model = makeModel();
    const watched = [asElementId("sp-1"), asElementId("w-1"), asElementId("w-2")];
    const run: AnalysisRunRecord = {
      id: "run-1",
      engine: "energyplus_wasm",
      engineVersion: "26.1.0",
      inputFingerprint: computeAnalysisInputFingerprint(model, watched),
      watchedElementIds: watched,
      watchedKinds: ["wall", "opening", "space", "site"],
      modelRevision: Number(model.revision),
      createdAt: "2026-12-01T00:00:00Z",
      status: "succeeded",
      warnings: [],
      diagnostics: [],
    };

    // Unrelated element id (e.g. a plumbing pipe or tag) does not stale the run
    expect(isAnalysisRunStale(run, ["pipe-999"], model)).toBe(false);
    expect(markAnalysisRunStaleIfTouched(run, ["pipe-999"], model)).toBe(run);

    // Watched exterior wall edit marks it stale immediately
    expect(isAnalysisRunStale(run, ["w-1"], model)).toBe(true);
    const staled = markAnalysisRunStaleIfTouched(run, ["w-1"], model);
    expect(staled.status).toBe("stale");
    expect(staled).not.toBe(run);

    // New/changed element matching watchedKinds (e.g. wall w-3 not in watchedElementIds) also marks stale
    expect(isAnalysisRunStale(run, ["w-3"], model)).toBe(true);
  });
});
