/**
 * @jest-environment node
 *
 * A file request marked `optional` that can't be made is left out and named
 * with its reason, and the run's other files are saved (#1958). Without the
 * mark a batch stays all or nothing (#800).
 *
 * Fails on main: `optional` isn't an export setting, and one failure saves no
 * file.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import type { ModelState } from "@permitzip/bim-kernel";
import type { ScriptExportRequest } from "@permitzip/bim-script";
import type { ScriptFailedExport } from "../src/host";
import { localScriptFileExporter } from "../src/local/export-files";
import { describeScriptExports } from "../src/scripts/deferred-export";
import { exportScriptRequests } from "../src/scripts/export-files";
import type { PdfPrinter } from "../src/scripts/print-pdf";

const REPO_ROOT = path.resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const text = (result as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

const GLB: ScriptExportRequest = { target: "glb", scope: { kind: "model" }, label: "Model mesh" };
const STL: ScriptExportRequest = { target: "stl", scope: { kind: "model" }, label: "Model print" };
/** No script can know this host has no such writer until the file is built. */
const SCAN: ScriptExportRequest = { target: "acme.scan", scope: { kind: "model" }, label: "Point cloud" };
const SHEET: ScriptExportRequest = { target: "pdf", scope: { kind: "sheet", sheetId: "gone" }, label: "Missing sheet" };
const optional = (r: ScriptExportRequest): ScriptExportRequest => ({ ...r, optional: true });

const script = (edit: boolean, requests: readonly ScriptExportRequest[]) => ({
  reads: { levels: true },
  source: [
    'import { defineScript } from "@permitzip/bim-script";',
    'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {',
    ...(edit ? ['  ctx.edit({ type: "create_level", levelId: "roof-9", name: "Roof 9", elevationMm: 30000 });'] : []),
    ...requests.map((r) => `  ctx.export(${JSON.stringify(r)});`),
    "} });",
  ].join("\n"),
});

describe("optional files in a script's exports", () => {
  let models: LocalModelServer;
  let client: Client;
  let outDir: string;
  let model: ModelState;
  const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
  const saved = async () => (await readdir(path.join(outDir, "demo")).catch(() => [])).length;

  beforeAll(async () => {
    installFirstPartyAddOns();
    outDir = await mkdtemp(path.join(tmpdir(), "mutinybim-optional-files-"));
    models = startInMemoryModelServer({ seededModelsOnly: true });
    await models.seed(starterModel("demo"));
    model = (await models.head("demo"))!;
    const host = { ...createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" }), exportFiles: localScriptFileExporter(outDir) };
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "export-optional-files", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await models.close();
    await rm(outDir, { recursive: true, force: true });
  });

  it("saves the files that worked and names the one that didn't", async () => {
    const before = await saved();
    const answer = await call("bim_run_script", { model_id: "demo", script: script(false, [GLB, optional(SCAN), STL]) });
    expect(answer.exported_files).toEqual([expect.objectContaining({ index: 1, label: "Model mesh" }), expect.objectContaining({ index: 2, label: "Model print" })]);
    expect(answer.failed_files).toEqual([{ label: "Point cloud", target: "acme.scan", scope: { kind: "model" }, reason: expect.stringMatching(/^No writer for "acme\.scan"/) }]);
    expect(JSON.stringify(answer)).not.toContain("Nothing was written");
    expect(answer.export_note).toBeUndefined();
    expect(answer.message).toContain("Could not make 1 optional file (Point cloud); failed_files says why.");
    expect(await saved()).toBe(before + 2);
  }, 120_000);

  it("still saves nothing when a file that isn't optional fails", async () => {
    const before = await saved();
    const answer = await call("bim_run_script", { model_id: "demo", script: script(false, [optional(GLB), optional(SHEET), SCAN]) });
    expect(answer.exported_files).toBeUndefined();
    expect(answer.failed_files).toBeUndefined();
    expect(answer.export_note).toMatch(/No writer for "acme\.scan".*Nothing was written\./);
    expect(await saved()).toBe(before);
  }, 120_000);

  it("says which file is optional before approval, and lists it after the save", async () => {
    const preview = await call("bim_run_script", { model_id: "demo", script: script(true, [GLB, optional(SCAN)]) });
    const files = (preview.export_manifest as { files: Body[] }).files;
    expect(files.map((f) => f.optional)).toEqual([undefined, true]);
    const answer = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(answer).toMatchObject({ status: "saved", exported_files: [{ label: "Model mesh" }], failed_files: [{ label: "Point cloud" }] });
    expect(answer.export_note).toBeUndefined();
    expect(describeScriptExports([GLB, optional(SCAN)]).map((line) => line.endsWith("If this file can't be made, the others are still saved."))).toEqual([false, true]);
  }, 120_000);

  it("answers with the reasons alone when every file was optional and none worked", async () => {
    const failed: ScriptFailedExport[] = [];
    expect(await exportScriptRequests(model, [optional(SCAN), optional(SHEET)], { onFailed: (f) => failed.push(f) })).toEqual([]);
    expect(failed.map((f) => f.reason)).toEqual([expect.stringContaining("No writer"), "Choose an existing sheet."]);
  }, 120_000);

  it("refuses a request that can never work even when it is optional", async () => {
    const levelIfc = optional({ target: "ifc", scope: { kind: "level", levelId: "L1" }, label: "Level 1 only" });
    await expect(exportScriptRequests(model, [GLB, levelIfc], { onFailed: () => undefined })).rejects.toThrow(/Level 1 only.*Nothing was written\./);
  });

  it("stays all or nothing for a host that doesn't take failures", async () => {
    await expect(exportScriptRequests(model, [GLB, optional(SCAN)])).rejects.toThrow(/Nothing was written\./);
  });

  it("prints required PDFs together and an optional one alone", async () => {
    const pdf = (id: string): ScriptExportRequest => ({ target: "pdf", scope: { kind: "sheet", sheetId: id }, label: id });
    const jobs: string[][] = [];
    const glb = (await import("@permitzip/bim-kernel/formats")).exportTo("glb", { model, project: { id: "p", name: "p" }, timeStamp: "2026-12-25T00:00:00Z", scope: { kind: "model" } });
    const pdfPrinter: PdfPrinter = async (_model, batch) => {
      const ids = batch.map((job) => (job.input.scope.kind === "sheet" ? job.input.scope.sheetId : "?"));
      jobs.push(ids);
      if (ids.some((id) => id === "bad")) throw new Error("The sheet took too long. Nothing was written. Print fewer sheets.");
      return batch.map(() => glb);
    };
    const failed: ScriptFailedExport[] = [];
    const files = await exportScriptRequests(model, [pdf("a"), optional(pdf("bad")), pdf("b")], { pdfPrinter, onFailed: (f) => failed.push(f) });
    expect(jobs).toEqual([["a", "b"], ["bad"]]);
    expect(files.map((f) => f.label)).toEqual(["a", "b"]);
    expect(failed.map((f) => f.reason)).toEqual(["The sheet took too long. Print fewer sheets."]);
  });

  it("stops the batch when the caller left or the host refuses a linked source", async () => {
    const left = new AbortController();
    const persist = jest.fn(async () => undefined);
    const pdf = optional({ ...SHEET, label: "Plan" });
    const leaves: PdfPrinter = async () => { left.abort(); throw new Error("stopped"); };
    await expect(exportScriptRequests(model, [GLB, pdf], { pdfPrinter: leaves, signal: left.signal, persist, onFailed: () => undefined })).rejects.toThrow("stopped");
    const reads: PdfPrinter = async (_model, _jobs, opts) => { await opts?.loadBackgrounds?.([]); return []; };
    const loadBackgrounds = async () => { throw new Error("No access to the linked model."); };
    await expect(exportScriptRequests(model, [GLB, pdf], { pdfPrinter: reads, loadBackgrounds, persist, onFailed: () => undefined })).rejects.toThrow("No access to the linked model.");
    expect(persist).not.toHaveBeenCalled();
  });
});
