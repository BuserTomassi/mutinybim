/**
 * @jest-environment node
 *
 * A finding id may end in `subject:<what was reviewed>` (bim-lint,
 * finding-subject.test.ts). The subject is not an element, so reading the
 * elements out of an id leaves it out, and accepting a finding by an id that
 * has a subject still finds the finding by the elements it names.
 *
 * Fails without the change: the subject is read as an element id.
 */
import { DEFAULT_LINT_CONFIG, LintEngine, type RuleDef } from "@permitzip/bim-lint";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { findingIdElementIds, lookupCurrentFinding } from "../src/coordination/lint";

describe("a finding id's subject is not one of its elements", () => {
  it("reads only the elements out of an id", () => {
    expect(findingIdElementIds("rule:a|b")).toEqual(["a", "b"]);
    expect(findingIdElementIds("rule:a|b|linked:G|subject:library_set:HW-1")).toEqual(["a", "b"]);
    expect(findingIdElementIds("rule:a|subject:x%7Cb")).toEqual(["a"]);
  });

  it("finds a finding by an id that has a subject", () => {
    const model = twoLevels().head;
    const level = Object.values(model.elements).find((el) => el.kind === "level");
    if (!level) throw new Error("the fixture has no level");
    const rule: RuleDef = {
      id: "fixture-review",
      version: 1,
      pack: "coordination",
      severity: "warning",
      title: "Review against a library set",
      scope: "element",
      kinds: ["level"],
      run(ctx, el) {
        if (el.id === level.id) ctx.emit({ rule: "fixture-review", severity: "warning", elementIds: [el.id], subject: "library_set:HW-1", at: { level: "Level 1", x_ft: 0, y_ft: 0, z_ft: 0 }, message: "Reviewed against HW-1" });
      },
    };
    const engine = new LintEngine([rule]);
    engine.build(model);
    const id = `fixture-review:${level.id}|subject:library_set:HW-1`;
    const looked = lookupCurrentFinding(engine, model, DEFAULT_LINT_CONFIG, id);
    expect(looked.status).toBe("found");
    expect(looked.status === "found" ? looked.finding.subject : null).toBe("library_set:HW-1");
    expect(lookupCurrentFinding(engine, model, DEFAULT_LINT_CONFIG, `fixture-review:${level.id}|subject:library_set:HW-2`).status).toBe("missing");
  });
});
