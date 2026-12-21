/** @jest-environment node */

import { codeOfRecordCalcBasis, supportedCodeOfRecordEditionOf } from "@permitzip/bim-calc";
import { codesOfRecord, projectJurisdiction } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

/**
 * Showcase › Project › Codes & Sign-off › Edit Codes of Record: the Showcase's
 * electrical, plumbing and fuel gas codes are editions MutinyBIM has tables
 * for, so the form shows each one as a listed option with the tables it uses.
 */
describe("Showcase electrical, plumbing and fuel gas Codes of Record", () => {
  it("are listed editions that the calculations resolve at the Showcase's place", () => {
    const model = createShowcaseDemoModel("calc-code-of-record-showcase");
    const place = projectJurisdiction(model.elements);
    expect(place).toMatchObject({ country: "US", subdivision: "US-VA" });
    const codes = codesOfRecord(model.elements);
    const expected = [
      ["electrical", "NFPA 70 (NEC) 2023", "nec", "2023"],
      ["plumbing", "IPC 2021", "ipc", "2021"],
      ["fuel_gas", "IFGC 2021", "ifgc", "2021"],
    ] as const;
    for (const [discipline, label, family, edition] of expected) {
      const code = codes.find((c) => c.discipline === discipline);
      expect(code).toBeDefined();
      if (!code) continue;
      expect(supportedCodeOfRecordEditionOf(code)?.label).toBe(label);
      expect(codeOfRecordCalcBasis(code, place)).toMatchObject({ runs: true, family, edition });
    }
  });
});
