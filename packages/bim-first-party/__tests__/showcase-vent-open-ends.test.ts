/**
 * @jest-environment node
 *
 * Showcase P-119: four vents under one ceiling and one roof. The two that end
 * open below the roof are reported by vent-roof-review; the one through the
 * roof and the capped one are not.
 */
import { validateModel, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { analyzeVentLayout } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel } from "../src/seed";
import { VENT_END_ATTIC, VENT_END_ROOM, VENT_OPEN_ENDS_ELEVATION, VENT_OPEN_ENDS_SHEET, VENT_OPEN_ENDS_SYSTEM } from "../src/seed/showcase-vent-open-ends";

describe("Showcase P-119: vents that end open below the roof", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  it("reports the attic and room vents, and nothing else in the Showcase", () => {
    const engine = new LintEngine();
    engine.build(m);
    const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } });
    expect(findings.filter((f) => f.rule === "vent-roof-terminal")).toEqual([]);
    const found = findings.filter((f) => f.rule === "vent-roof-review");
    expect(found.map((f) => [f.severity, ...f.elementIds]).sort()).toEqual([["warning", `${VENT_END_ATTIC}-s1`], ["warning", `${VENT_END_ROOM}-s1`]]);
  });

  it("has no other venting finding on its own system, and its elements are valid", () => {
    expect([...new Set(analyzeVentLayout(m).findings.filter((f) => f.systemId === VENT_OPEN_ENDS_SYSTEM).map((f) => f.code))]).toEqual(["vent_pipe_open_below_roof"]);
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => id.startsWith("p119-")))).toEqual([]);
    expect(m.elements[VENT_OPEN_ENDS_SHEET]?.kind).toBe("sheet");
    expect(m.elements[VENT_OPEN_ENDS_ELEVATION]?.kind).toBe("view");
  });
});
