/**
 * @jest-environment node
 *
 * A lint finding may say what it reviewed when that is not a model element
 * (`subject`, part of the finding's id). The compact report a script reads
 * carries it, so a script can tell two findings of one rule on one element
 * apart. A finding with no subject reads as it always did.
 *
 * Fails without the change: the compact finding has no subject.
 */
import type { Finding } from "@permitzip/bim-lint";
import { compactClashFinding } from "../src";

const finding: Finding = { id: "openings.egress_review:door-1|subject:library_set:HW-1", rule: "openings.egress_review", severity: "warning", elementIds: ["door-1"], subject: "library_set:HW-1", at: { level: "Level 1", x_ft: 1, y_ft: 2, z_ft: 0 }, message: "Review the hardware set on this exit door" };

describe("the compact clash report says what a finding reviewed", () => {
  it("carries the subject", () => {
    expect(compactClashFinding(finding)).toEqual({ rule: "openings.egress_review", severity: "warning", elements: ["door-1"], level: "Level 1", message: "Review the hardware set on this exit door", subject: "library_set:HW-1" });
  });

  it("leaves it out when the finding has none", () => {
    const { subject: _subject, ...plain } = finding;
    expect(compactClashFinding({ ...plain, id: "openings.egress_review:door-1" })).toEqual({ rule: "openings.egress_review", severity: "warning", elements: ["door-1"], level: "Level 1", message: "Review the hardware set on this exit door" });
  });
});
