/**
 * @jest-environment node
 *
 * The door schedule's RATING column (#1775): a rating typed the way the sheet prints it reads as a time, and one that
 * can't be read prints as typed instead of blank or as a made-up number of hours.
 */
import { DEFAULT_SETTINGS, executeCommand, scheduleV2Paper, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_FIELD_PROVIDER, ARCHITECTURE_PACK, DOOR_SCHEDULE } from "../src";

const set = PackSet.create([ARCHITECTURE_PACK]);

const run = (commands: readonly Command[]): ModelState =>
  withPackSet(set, () =>
    withUpgradePolicy(() => true, () =>
      commands.reduce<ModelState>((model, command) => {
        const res = executeCommand(model, command);
        if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`);
        return { ...res.model, revision: (model.revision + 1) as Revision };
      }, { modelId: "ratings", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }),
    ),
  );

const START: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 60000, y: 0 } } },
];
const door = (id: string, at: number, more: { readonly typeId?: string; readonly values?: Record<string, string | number> }): Command =>
  ({ type: "create_hosted", elementId: id, kind: "opening", openingType: "door", mark: id, hostId: "w", s: 1500 * (at + 1), side: 1, size: { widthMm: 900, heightMm: 2100 }, ...more });

/** The RATING cell of each door, by mark, from the schedule as it prints. */
function printed(model: ModelState): Record<string, string> {
  const paper = withPackSet(set, () => scheduleV2Paper(model, DOOR_SCHEDULE));
  if (paper.kind !== "list") throw new Error("expected a list schedule");
  const { columnKeys, rows } = paper.table.evaluated;
  const [mark, rating] = ["mark", "fire_rating"].map((key) => (columnKeys ?? []).indexOf(key)) as [number, number];
  return Object.fromEntries(rows.map((row) => [String(row[mark]), String(row[rating] ?? "")]));
}

describe("the door schedule's RATING column", () => {
  it("reads the ways people write a time, and prints anything else as typed", () => {
    const typed: ReadonlyArray<readonly [string, string]> = [
      ["60 min", "1-hour"], ["1 h", "1-hour"], ["1-hour", "1-hour"], ["2-hour", "2-hour"], ["45-minute", "45-minute"],
      ["90-minute", "1.5-hour"], ["1 1/2 hr", "1.5-hour"], ["3/4 hr", "45-minute"], ["2", "2-hour"],
      ["90", "90"], ["C-label", "C-label"], ["NR", "NR"], [" TBD ", "TBD"],
    ];
    const cells = printed(run([...START, ...typed.map(([text], i) => door(`D${i}`, i, { values: { "arch.fire_rating": text } })), door("none", typed.length, {})]));
    expect(typed.map(([text], i) => [text, cells[`D${i}`]])).toEqual(typed);
    expect(cells.none).not.toMatch(/\w/);
  });

  it("prints the type's text, and the door's own text over it", () => {
    const type: Command = { type: "create_element_type", typeId: "t", name: "HM door", forKinds: ["opening"], values: { "arch.fire_rating": "90" } };
    expect(printed(run([...START, type, door("typed", 0, { typeId: "t" }), door("own", 1, { typeId: "t", values: { "arch.fire_rating": "1-hour" } })]))).toEqual({ typed: "90", own: "1-hour" });
  });

  it("keeps a wall's number in hours, above the top level too", () => {
    const model = run([...START, { type: "set_element_values", elementIds: ["w"], values: { "arch.fire_resistance": 5 } }]);
    const field = ARCHITECTURE_FIELD_PROVIDER.fields?.find((f) => f.path === "fire_rating");
    expect(field?.read?.(model.elements.w!, { elements: model.elements } as never)).toBe("5-hour");
  });
});
