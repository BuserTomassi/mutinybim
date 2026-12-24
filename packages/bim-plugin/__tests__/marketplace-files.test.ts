/**
 * @jest-environment node
 *
 * The three marketplace files at the repository root let people install this
 * package as a plugin: `.claude-plugin/marketplace.json` (Claude Code),
 * `.agents/plugins/marketplace.json` (Codex) and
 * `.cursor-plugin/marketplace.json` (Cursor). They are written by hand, so
 * these tests hold them to the package they point at.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_PACK_ID, bimPack, renderMcpJson } from "../src";

const REPO = join(__dirname, "../../..");
const json = (path: string) => JSON.parse(readFileSync(join(REPO, path), "utf8"));

const pluginName: string = json("packages/bim-plugin/plugin.json").name;
const coreSkill = bimPack(CORE_PACK_ID)?.skill;
const coreServerUrl = renderMcpJson().mcpServers.mutinybim?.url;

describe("marketplace files", () => {
  it("each lists this plugin once, under the package's own name", () => {
    for (const path of [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json", ".cursor-plugin/marketplace.json"]) {
      const file = json(path) as { name: string; plugins: { name: string }[] };
      expect({ path, name: file.name, plugins: file.plugins.map((p) => p.name) }).toEqual({ path, name: "mutinybim", plugins: [pluginName] });
    }
  });

  it("Codex and Cursor install the whole package, from its root plugin.json", () => {
    const codex: string = json(".agents/plugins/marketplace.json").plugins[0].source.path;
    const cursor: string = json(".cursor-plugin/marketplace.json").plugins[0].source;
    for (const source of [codex, cursor]) expect(existsSync(join(REPO, source, "plugin.json"))).toBe(true);
  });

  it("Claude Code installs the core skill alone and connects to the core server", () => {
    // Claude Code does not read the package's root mcp.json, so the entry names the server itself.
    const [entry] = json(".claude-plugin/marketplace.json").plugins;
    expect(entry.source).toBe(`./packages/bim-plugin/skills/${coreSkill}`);
    expect(existsSync(join(REPO, entry.source, "SKILL.md"))).toBe(true);
    expect(entry.mcpServers).toEqual({ mutinybim: { type: "http", url: coreServerUrl } });
  });
});
