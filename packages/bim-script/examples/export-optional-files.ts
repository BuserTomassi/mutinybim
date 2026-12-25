// SPDX-License-Identifier: Apache-2.0
/**
 * Several files in one run, keeping the finished ones when another fails.
 *
 * Without `optional`, one file that can't be made saves none of them. Here the
 * IFC is required, and each sheet PDF is `optional`: if a sheet can't be
 * printed, the IFC and the other sheets are still saved. `exported_files`
 * lists what was saved and `failed_files` what wasn't, with the reason.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- export-optional-files --showcase`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["sheet"] },
  parameters: {},
  run(ctx) {
    if (ctx.model.ofKind("level").length === 0) {
      ctx.report("File set", "Save at least one level to try this example.");
      return;
    }
    documents.exportModel(ctx, { format: "ifc", fileName: "model.ifc" });
    for (const sheet of ctx.model.ofKind("sheet").slice(0, 4)) {
      documents.exportModel(ctx, { format: "pdf", scope: { sheet: sheet.id }, fileName: `${sheet.number}.pdf`, optional: true });
    }
  },
});
