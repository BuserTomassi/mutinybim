/**
 * @jest-environment node
 *
 * A big building of shaped parts in the viewer: few draws, and each part still
 * found, hidden, measured and cut on its own.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ColliderSpatialIndex } from "../src/collider-index";
import * as featureEdges from "../src/feature-edges";
import { DEFAULT_ELEVATIONS } from "../src/native-geometry";
import { exportThreeSceneToGlb } from "../src/realistic-pipeline";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";

installFirstPartyAddOns();

const COUNT = 4100;

function building() {
  const m = twoLevels("many-parts");
  const elements: Record<string, BimElement> = { ...m.head.elements };
  const type = asElementId("bracket");
  const profile = [[-60, -40], [60, -40], [60, -30], [-50, -30], [-50, 40], [-60, 40]] as [number, number][];
  elements[type] = {
    id: type, version: 1, authoredRev: {}, kind: "part_type",
    definition: {
      familyName: "Bracket", typeName: "A", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: [{ kind: "extrusion", profile, z: 0, height: 90 }], symbol: [], tagFields: ["mark"], source: { kind: "authored" },
    },
  } as unknown as BimElement;
  for (let i = 0; i < COUNT; i++) {
    const id = asElementId(`p${i}`);
    elements[id] = { id, version: 1, authoredRev: {}, kind: "part", typeId: type, levelId: "L1", partition: { level: "L1" }, position: { x: (i % 64) * 500, y: Math.floor(i / 64) * 500 }, offsetMm: 0, rotationDeg: 0, mark: "", values: {} } as unknown as BimElement;
  }
  return { ...m.head, elements };
}

function viewer(options: { groupSolids?: boolean } = {}) {
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const nativeRoot = new THREE.Group();
  const noop = () => undefined;
  const material = new THREE.MeshStandardMaterial();
  Object.assign(view, {
    options, nativeRoot, selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), mode: "3d",
    nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(), materials: new Map(),
    material: () => material, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(),
    elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), fragments: { update: noop },
    markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
  });
  return { view, nativeRoot, find: view as unknown as { hitElementId(hit: THREE.Intersection): string | null; hidePartForPreview(id: string): (() => void)[] } };
}

/** What stands under a point of the plan, in millimeters, with a bracket's corner of 5 mm. */
const under = (x: number, y: number) => new THREE.Raycaster(new THREE.Vector3((x - 55) / 1000, 5, -y / 1000), new THREE.Vector3(0, -1, 0));

it("draws thousands of shaped parts in a few groups, and finds, measures, hides and puts back one of them", async () => {
  const { view, nativeRoot, find } = viewer();
  const model = building();
  view.setAuthored(model);
  const groups = nativeRoot.children.filter((child): child is SolidBatch => child instanceof SolidBatch);
  expect(nativeRoot.children).toHaveLength(groups.length);
  expect(groups.length).toBeLessThan(40);
  expect(groups.reduce((sum, { solids }) => sum + solids.length, 0)).toBe(COUNT);
  expect(groups.every(({ edges, receiveShadow, castShadow }) => edges && receiveShadow && castShadow)).toBe(true);

  // Lines that hide none of each other look the same in any order.
  expect(groups.every(({ edges }) => edges?.material.depthWrite === false)).toBe(true);

  nativeRoot.updateMatrixWorld(true);
  const found = () => under(1000, 1000).intersectObject(nativeRoot, true).map((hit) => find.hitElementId(hit));
  expect(new Set(found())).toEqual(new Set(["p130"]));
  const index = new ColliderSpatialIndex();
  index.rebuild([nativeRoot]);
  expect(index.size()).toBe(COUNT);

  const back = find.hidePartForPreview("p130");
  expect(found()).toEqual([]);
  for (const restore of back) restore();
  expect(new Set(found())).toEqual(new Set(["p130"]));

  await view.selectElement(asElementId("p130"));
  const box = await view.selectedBoxMm();
  expect([box?.min.x, box?.max.x, box?.min.y, box?.max.y].map((mm) => Math.round(mm ?? NaN))).toEqual([940, 1060, 960, 1040]);

  // Drawing again lets go of the old groups and draws as many.
  view.setAuthored({ ...model });
  expect(nativeRoot.children).toHaveLength(groups.length);
});

it("keeps every other piece in its order when one goes", () => {
  const order = (model: ReturnType<typeof building>) => {
    const { view, nativeRoot } = viewer();
    view.setAuthored(model);
    return nativeRoot.children.map((child) => (child instanceof SolidBatch ? child.solids.map((s) => s.elementId) : [])).filter((ids) => ids.length);
  };
  const model = building();
  const { p0: gone, ...elements } = model.elements;
  expect(gone).toBeDefined();
  expect(order({ ...model, elements })).toEqual(order(model).map((ids) => ids.filter((id) => id !== "p0")));
});

it.each([10, 60])("works out only the edited shape's outline after an edit, with %i different floors among the groups", (count) => {
  const drawn = twoLevels("one-floor");
  drawn.ok({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", size: { thicknessMm: 150 },
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }] } });
  const like = drawn.head.elements[asElementId("floor")];
  if (like?.kind !== "slab") throw new Error("a floor should be drawn");
  const floor = (i: number, size: number): Record<string, BimElement> => {
    const id = asElementId(`f${i}`), x = i * 5000;
    return { [id]: { ...like, id, outline: [{ x, y: -9000 }, { x: x + size, y: -9000 }, { x: x + 1000, y: -7000 }] } };
  };
  const worked = jest.spyOn(featureEdges, "cleanEdgesGeometry");
  try {
    const { view, nativeRoot } = viewer();
    const model = building();
    const floors = Object.fromEntries(Array.from({ length: count }, (_, i) => Object.entries(floor(i, 3000 + i))).flat());
    const elements = { ...model.elements, ...floors };
    const outlined = (next: typeof elements) => {
      worked.mockClear();
      view.setAuthored({ ...model, elements: next });
      return worked.mock.calls.length;
    };
    // Each floor's, and one for all the brackets.
    expect(outlined(elements)).toBe(count + 1);
    const grouped = nativeRoot.children.flatMap((child) => (child instanceof SolidBatch ? child.solids.map((s) => s.elementId) : []));
    expect(grouped).toHaveLength(COUNT + count);

    const edited = { ...elements, ...floor(3, 2000) };
    expect(outlined(edited)).toBe(1);
    const { p7: gone, ...fewer } = edited;
    expect(gone).toBeDefined();
    expect(outlined(fewer)).toBe(0);
  } finally {
    worked.mockRestore();
  }
});

it("draws them one by one where groups are turned off", () => {
  const { view, nativeRoot } = viewer({ groupSolids: false });
  view.setAuthored(building());
  expect(nativeRoot.children).toHaveLength(COUNT);
  expect(nativeRoot.children.some((child) => child instanceof THREE.BatchedMesh)).toBe(false);
});

/** The browser's reader of files, which the GLB exporter needs and Node lacks. */
class Reader {
  result: string | ArrayBuffer | null = null;
  onloadend: (() => void) | null = null;
  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((bytes) => {
      this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
      this.onloadend?.();
    });
  }
}

it("writes a group into a GLB file as the parts it holds, and leaves the scene as it was", async () => {
  const shape = new THREE.BoxGeometry();
  const solids = ["a", "b", "c"].map((id, i) => ({ elementId: asElementId(id), version: 1, group: "furnishing" as const, shape: "mesh" as const, center: [i * 3, 0, 0] as const, size: [1, 1, 1] as const, yaw: 0 }));
  const pieces = solids.map((s) => ({ solid: { ...s, center: [...s.center] as [number, number, number], size: [1, 1, 1] as [number, number, number] }, shape, edges: new THREE.EdgesGeometry(shape), matrix: new THREE.Matrix4().makeTranslation(...s.center) }));
  const batch = new SolidBatch(pieces, new THREE.MeshStandardMaterial(), new THREE.LineBasicMaterial());
  const scene = new THREE.Scene();
  scene.add(batch);
  const had = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
  Object.defineProperty(globalThis, "FileReader", { value: Reader, configurable: true });
  const file = await exportThreeSceneToGlb(scene, { binary: false }).finally(() => {
    if (had) Object.defineProperty(globalThis, "FileReader", had);
    else Reflect.deleteProperty(globalThis, "FileReader");
  });
  const { nodes } = JSON.parse(new TextDecoder().decode(file)) as { nodes: { extras?: { elementId?: string }; matrix?: number[] }[] };
  expect(nodes.flatMap(({ extras, matrix }) => (extras?.elementId ? [[extras.elementId, matrix?.[12] ?? 0]] : []))).toEqual([["a", 0], ["b", 3], ["c", 6]]);
  expect(scene.children).toEqual([batch]);
  expect(batch.visible).toBe(true);
});
