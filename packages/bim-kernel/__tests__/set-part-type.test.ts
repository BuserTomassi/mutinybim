/**
 * @jest-environment node
 *
 * Changing a placed part's type keeps the part: its place, its mark and its
 * feeder. The new type supplies the parameters and the single-line symbol.
 */
import { applyChangeset, builtinPartTypes, canonicalJson, planCommit, type BimElement, type Changeset, type Command, type CommandRequest, type LibraryEntry, type ModelState } from "../src";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { electricalDiagramGraph } from "@permitzip/bim-pack-electrical";
import type { DiagramNode } from "../src/diagrams/graph";

function findNode(nodes: readonly DiagramNode[], id: string): DiagramNode | undefined {
  for (const node of nodes) {
    if (node.elementId === id) return node;
    const child = findNode(node.children, id);
    if (child) return child;
  }
  return undefined;
}

const NOW = () => "2026-10-19T00:00:00.000Z";

function libraryType(pred: (t: LibraryEntry) => boolean): LibraryEntry {
  const found = builtinPartTypes().find(pred);
  if (!found) throw new Error("starter library is missing a type");
  return found;
}

const DISCONNECT = libraryType((t) => t.id === "builtin:disconnect-fused-60-480@1");
const PANEL = libraryType((t) => t.id === "builtin:panelboard-225-mcb@1");
const TRANSFORMER = libraryType((t) => t.id === "builtin:transformer-75kva@1");
const DIFFUSER = libraryType((t) => t.definition.category === "air_terminal");

let counter = 0;
function request(base: number, command: Command): CommandRequest {
  counter += 1;
  return { idempotencyKey: `priya-${counter}-key`, baseRevision: base, actor: { id: "priya", name: "Priya", kind: "human" }, command, clientSessionId: "tab-priya" };
}

class Model {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(start: ModelState) {
    this.head = start;
  }
  ok(command: Command): Changeset {
    const decision = planCommit(this.head, this.log.filter((cs) => cs.revision > this.head.revision), request(this.head.revision, command), NOW, this.log);
    if (!decision.ok) throw new Error(`expected ${command.type} to commit: ${decision.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, decision.changeset))).toBe(canonicalJson(decision.model));
    this.head = decision.model;
    this.log.push(decision.changeset);
    return decision.changeset;
  }
  el(key: string): BimElement {
    const found = this.head.elements[key];
    if (!found) throw new Error(`missing ${key}`);
    return found;
  }
}

function placed(): Model {
  const m = new Model(createDemoModel());
  m.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "place_part", partId: "t1", typeId: TRANSFORMER.id, partType: TRANSFORMER.definition, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "T-1", values: { panel_name: "T-1" } });
  m.ok({
    type: "place_part",
    partId: "p2",
    typeId: DISCONNECT.id,
    partType: { ...DISCONNECT.definition, typeValues: { ...DISCONNECT.definition.typeValues, voltage: 208 } },
    levelId: "lvl-1",
    position: { x: 2400, y: 1200 },
    rotationDeg: 90,
    mark: "P2",
    values: { panel_name: "P2", serves: "Lighting" },
  });
  m.ok({ type: "create_service_link", linkId: "feed-p2", sourceId: "t1", members: [{ elementId: "p2", connector: "line" }] });
  return m;
}

describe("set_part_type", () => {
  it("turns a fused disconnect into a main-breaker panelboard and keeps the part", () => {
    const m = placed();
    const before = m.el("p2");
    if (before.kind !== "part") throw new Error("p2 is not a part");
    expect(findNode(electricalDiagramGraph(m.head.elements).roots, "p2")?.kind).toBe("fused_disconnect");
    m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition, label: "Change P2 to a panelboard" });
    const part = m.el("p2");
    if (part.kind !== "part") throw new Error("p2 is not a part");
    expect(part.typeId).toBe(PANEL.id);
    expect(part.position).toEqual(before.position);
    expect(part.rotationDeg).toBe(90);
    expect(part.mark).toBe("P2");
    expect(part.values.panel_name).toBe("P2");
    expect(part.values.serves).toBeUndefined();
    expect(part.served).toEqual({ feeder: "feed-p2" });
    const link = m.el("feed-p2");
    if (link.kind !== "service_link") throw new Error("feed is not a service link");
    expect(link.members).toEqual([{ elementId: "p2", connector: "feeder" }]);
    expect(link.source.elementId).toBe("t1");
    const node = findNode(electricalDiagramGraph(m.head.elements).roots, "p2");
    expect(node?.kind).toBe("panelboard");
    expect(node?.mainBreaker).toBe(true);
    expect(node?.lines.map((line) => line.text).join(" ")).toMatch(/225A BUS/);
    expect(node?.lines.map((line) => line.text).join(" ")).toMatch(/MCB/);
  });

  it("refuses a type from another category, and a type the part already is", () => {
    const m = placed();
    m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition });
    expect(() => m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id })).toThrow(/already/);
    expect(() => m.ok({ type: "set_part_type", partIds: ["p2"], typeId: DIFFUSER.id, partType: DIFFUSER.definition })).toThrow(/same category/);
  });
});
