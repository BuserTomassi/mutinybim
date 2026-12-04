/**
 * @jest-environment node
 *
 * An acceptance covers a finding id. The id was the rule plus the elements
 * the finding names, so when a rule reviewed something that is not an element
 * (a saved table, a library code, a figure) and that thing changed, the id
 * stayed the same and the old acceptance went on hiding a finding about
 * something the person never looked at.
 *
 * A finding may now say what was reviewed in `subject`. It is part of the id.
 * A finding with no subject keeps the id it always had, so acceptances already
 * stored still match.
 *
 * Fails without the change: the id has no subject in it, the acceptance still
 * hides the finding after the reviewed table changes, and two findings of one
 * rule on one element collapse into one.
 */
import { catalogEntryOf, type Command } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, findingId, lintEdit, type RuleDef } from "../src";
import { Model } from "./fixtures";

const TABLE = "Reviewed template";
const LEVEL = "lvl-1";
const options = { config: DEFAULT_LINT_CONFIG };
const at = { level: "Level 1", x_ft: 0, y_ft: 0, z_ft: 0 };

/** A rule that reviews a level against a saved table and says which edition of the table it reviewed. */
const reviewsTable: RuleDef = {
  id: "fixture-review",
  version: 1,
  pack: "coordination",
  severity: "warning",
  title: "Review against a saved template",
  scope: "element",
  kinds: ["level"],
  reads: ["service_catalog"],
  run(ctx, el) {
    if (el.id !== LEVEL) return;
    const table = catalogEntryOf(ctx.model.elements, "circuit_template", TABLE);
    if (!table) return;
    ctx.emit({ rule: "fixture-review", severity: "warning", elementIds: [el.id], subject: table.description ?? "", at, message: `Reviewed against ${table.description}` });
  },
};

/** The same review with nothing said about what was reviewed: today's findings. */
const reviewsNothingNamed: RuleDef = {
  ...reviewsTable,
  id: "fixture-plain",
  run(ctx, el) {
    if (el.id === LEVEL) ctx.emit({ rule: "fixture-plain", severity: "warning", elementIds: [el.id], at, message: "Reviewed" });
  },
};

const save = (description: string): Command => ({ type: "save_catalog_entry", entry: { type: "circuit_template", name: TABLE, description, rules: [{ room: "bedroom", devices: "receptacles" }] } });

function check(model: Model, rules: readonly RuleDef[], accepted: readonly string[] = []) {
  const engine = new LintEngine(rules);
  engine.build(model.head);
  return engine.check({ ...options, accepted: new Set(accepted) });
}

describe("a finding's subject is part of its id", () => {
  it("an acceptance stops covering the finding when what was reviewed changes", () => {
    const model = new Model();
    model.ok(save("edition A"));
    const [first] = check(model, [reviewsTable]);
    expect(first?.id).toBe(`fixture-review:${LEVEL}|subject:edition A`);
    expect(first?.subject).toBe("edition A");
    expect(first?.elementIds).toEqual([LEVEL]);
    const accepted = [first?.id ?? ""];
    expect(check(model, [reviewsTable], accepted)).toEqual([]);

    model.ok(save("edition B"));
    const after = check(model, [reviewsTable], accepted);
    expect(after.map((f) => f.id)).toEqual([`fixture-review:${LEVEL}|subject:edition B`]);

    // Back to what was accepted: the acceptance covers it again.
    model.ok(save("edition A"));
    expect(check(model, [reviewsTable], accepted)).toEqual([]);
  });

  it("a finding with no subject keeps the id it always had", () => {
    const model = new Model();
    const [plain] = check(model, [reviewsNothingNamed]);
    expect(plain?.id).toBe(`fixture-plain:${LEVEL}`);
    expect(plain && "subject" in plain).toBe(false);
    expect(check(model, [reviewsNothingNamed], [`fixture-plain:${LEVEL}`])).toEqual([]);
  });

  it("an edit that changes what was reviewed resolves the old finding and announces the new one", () => {
    const model = new Model();
    model.ok(save("edition A"));
    const before = model.head;
    const engine = new LintEngine([reviewsTable]);
    engine.build(before);
    const changedIds = model.ok(save("edition B"));
    const result = lintEdit(engine, { before, after: model.head, changedIds, options, budgetMs: Infinity });
    expect(result.status).toBe("ok");
    expect(result.resolved).toEqual([`fixture-review:${LEVEL}|subject:edition A`]);
    expect(result.new.map((f) => f.msg)).toEqual(["Reviewed against edition B"]);
  });

  it("one rule can say two things about one element when their subjects differ", () => {
    const two: RuleDef = {
      ...reviewsTable,
      id: "fixture-two",
      reads: [],
      run(ctx, el) {
        if (el.id !== LEVEL) return;
        for (const subject of ["width", "swing"]) ctx.emit({ rule: "fixture-two", severity: "warning", elementIds: [el.id], subject, at, message: `Check the ${subject}` });
      },
    };
    expect(check(new Model(), [two]).map((f) => f.id).sort()).toEqual([`fixture-two:${LEVEL}|subject:swing`, `fixture-two:${LEVEL}|subject:width`]);
  });
});

describe("findingId", () => {
  it("puts the subject last, after our ids and the linked ones", () => {
    expect(findingId("r", ["b", "a"])).toBe("r:a|b");
    expect(findingId("r", ["b", "a"], [], "HW-1")).toBe("r:a|b|subject:HW-1");
    expect(findingId("r", ["a"], [{ modelId: "m", globalId: "G", name: "n", ifcClass: "IfcWall" }], "HW-1")).toBe("r:a|linked:G|subject:HW-1");
  });

  it("treats an empty subject as none, and keeps a subject from reading as another part", () => {
    expect(findingId("r", ["a"], [], "")).toBe("r:a");
    expect(findingId("r", ["a"], [], "   ")).toBe("r:a");
    expect(findingId("r", ["a"], [], " HW-1 ")).toBe("r:a|subject:HW-1");
    expect(findingId("r", ["a"], [], "x|b")).toBe("r:a|subject:x%7Cb");
    expect(findingId("r", ["a"], [], "x%7Cb")).not.toBe(findingId("r", ["a"], [], "x|b"));
  });

  it("gives long ids that differ only in subject different short forms", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `element-with-a-long-id-${i}`);
    const one = findingId("r", ids, [], "edition A");
    const other = findingId("r", ids, [], "edition B");
    expect(one.length).toBeLessThanOrEqual(160);
    expect(one).not.toBe(other);
  });
});
