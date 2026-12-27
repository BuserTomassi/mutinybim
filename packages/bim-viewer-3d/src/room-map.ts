// SPDX-License-Identifier: Apache-2.0
/**
 * Which room every place is in, how covered its floor is there, and each
 * room's light, in one picture the shaders read (`room-shader.ts`). It shows a
 * square of the plan round the camera, once for each storey near it, so it is
 * as big for a tower as for a house.
 */
import type { RoomVolume } from "@permitzip/bim-kernel";
import { MM } from "./coords";
import { carried, CELL_M, FOOT_M, HEAD_M, type CellRect, type FloorCover } from "./room-cover";

/** Cells along one side of a storey's map. */
export const SIDE = 512;
export const MAP_WIDTH = 2048;
const ACROSS = MAP_WIDTH / SIDE;
/** Storeys that fit. */
export const STOREYS = 8;
/** Where the tables start, under the maps. The first row finds the storey of a height, the others hold the rooms. */
export const TABLE_ROW = (STOREYS / ACROSS) * SIDE;
const TABLE_ROWS = 16;
export const MAP_HEIGHT = TABLE_ROW + TABLE_ROWS;
/** For a room: its light from above, its light from below, how high it reaches, and its floor. */
export const ROOM_TEXELS = 4;
const MOST_ROOMS = (TABLE_ROWS - 1) * (MAP_WIDTH / ROOM_TEXELS) - 1;
/** Heights are looked up this finely, metres. */
export const HEIGHT_STEP_M = 0.1;
/** The lowest height that is looked up is this far under the lowest floor. */
const UNDER_M = 1;
/** Floors this near each other in height are one storey of the map. */
const SAME_FLOOR_M = 0.3;
const WIDE_M = SIDE * CELL_M;
/** The map moves along once this much farther off than it need be. */
const MOVES_M = WIDE_M * 0.2;

/** Light that comes evenly from above and from below, linear. */
export interface EvenLight {
  readonly sky: { readonly r: number; readonly g: number; readonly b: number };
  readonly ground: { readonly r: number; readonly g: number; readonly b: number };
}

export interface MappedRoom {
  readonly volume: RoomVolume;
  /** Its number in the picture, from 1. */
  readonly slot: number;
  readonly floorM: number;
  /** Its walls and what hangs in it are in it up to here: the structure over it, when no ceiling hides that. */
  readonly topM: number;
  /** What faces up is in it only up to here. Higher it is a roof, or the top of a ceiling. */
  readonly shelfM: number;
  /** The cells of it that are on the map, and one more all round. */
  readonly rect: CellRect;
  readonly cells: Uint8Array;
  /** Null until it is worked out. */
  cover: FloorCover | null;
  /** Whether that still holds. What was known before shows until it does. */
  covered: boolean;
}

/** What `cells` says of a cell: in the room, or right beside it. */
const IN = 1, BESIDE = 2;

const FOOT_CM = Math.round(FOOT_M * 100);

const NO_LIGHT = { r: 0, g: 0, b: 0 };

export const sameRect = (a: CellRect, b: CellRect): boolean => a.x === b.x && a.z === b.z && a.w === b.w && a.h === b.h;

const cellOf = (m: number): number => Math.floor(m / CELL_M);

/** The cells of `rect` whose middle is inside the outlines, and those beside them. */
function cellsOf({ outlines }: RoomVolume, rect: CellRect): Uint8Array {
  const { w, h } = rect, out = new Uint8Array(w * h);
  const cuts: number[] = [];
  for (const outline of outlines) for (let row = 0; row < h; row++) {
    const y = -((rect.z + row + 0.5) * CELL_M) / MM;
    cuts.length = 0;
    let from = outline[outline.length - 1];
    for (const to of outline) {
      if (from && from.y > y !== to.y > y) cuts.push((((to.x - from.x) * (y - from.y)) / (to.y - from.y) + from.x) * MM);
      from = to;
    }
    cuts.sort((a, b) => a - b);
    for (let i = 0; i + 1 < cuts.length; i += 2) {
      const first = Math.max(0, Math.ceil((cuts[i] ?? 0) / CELL_M - 0.5) - rect.x), end = Math.min(w, Math.ceil((cuts[i + 1] ?? 0) / CELL_M - 0.5) - rect.x);
      if (first < end) out.fill(IN, row * w + first, row * w + end);
    }
  }
  for (let at = 0; at < out.length; at++) {
    if (out[at] === IN) continue;
    const col = at % w;
    if ((col > 0 && out[at - 1] === IN) || (col < w - 1 && out[at + 1] === IN) || out[at - w] === IN || out[at + w] === IN) out[at] = BESIDE;
  }
  return out;
}

/** What the picture has new since it was last sent. */
export interface MapNews {
  /** All of it. */
  whole: boolean;
  /** Else these runs of texels, each by its first one and how many. */
  readonly runs: { readonly first: number; readonly count: number }[];
}

export class RoomMap {
  readonly data = new Uint8Array(MAP_WIDTH * MAP_HEIGHT * 4);
  /** The first cell of the map, counted from the scene's origin. */
  originX = 0;
  originZ = 0;
  /** The height the storeys are looked up from, metres. */
  baseY = 0;
  readonly news: MapNews = { whole: false, runs: [] };
  rooms: readonly MappedRoom[] = [];
  private volumes: readonly RoomVolume[] = [];
  /** The floors of all storeys, and which of them is the first on the map. */
  private floors: readonly number[] = [];
  private firstFloor = 0;
  private shownFloors: readonly number[] = [];
  /** Where all the rooms are, scene metres. */
  private extent = { x0: 0, x1: 0, z0: 0, z1: 0 };
  private placed = false;

  /** The rooms as they are now. The map has them after the next `around`. */
  setRooms(volumes: readonly RoomVolume[]): void {
    if (volumes === this.volumes) return;
    this.volumes = volumes;
    this.floors = floorsOf(volumes);
    const { extent } = this;
    extent.x0 = extent.z0 = Infinity;
    extent.x1 = extent.z1 = -Infinity;
    for (const { box } of volumes) {
      extent.x0 = Math.min(extent.x0, box.minX * MM);
      extent.x1 = Math.max(extent.x1, box.maxX * MM);
      extent.z0 = Math.min(extent.z0, -box.maxY * MM);
      extent.z1 = Math.max(extent.z1, -box.minY * MM);
    }
    this.placed = false;
  }

  /** Keep the map round this place, or on the building when that is farther off. True when it moved, so other rooms are on it. */
  around(x: number, y: number, z: number): boolean {
    if (this.volumes.length === 0) {
      const emptied = this.rooms.length > 0;
      if (emptied) this.lay();
      return emptied;
    }
    const { extent, floors } = this;
    const cx = within(x, extent.x0, extent.x1), cz = within(z, extent.z0, extent.z1);
    const storey = Math.max(0, floors.filter((floor) => floor <= y).length - 1);
    const first = Math.max(0, Math.min(storey - STOREYS / 2, floors.length - STOREYS));
    const half = WIDE_M / 2;
    const near = Math.abs(cx - half - this.originX * CELL_M) < MOVES_M && Math.abs(cz - half - this.originZ * CELL_M) < MOVES_M && Math.abs(first - this.firstFloor) < STOREYS / 4;
    if (this.placed && near) return false;
    this.originX = cellOf(cx - half);
    this.originZ = cellOf(cz - half);
    this.firstFloor = first;
    this.placed = true;
    this.lay();
    return true;
  }

  /** Lay out every room near, and draw the map anew. A room that stays as it was has its cells already. */
  private lay(): void {
    const { originX, originZ, data } = this;
    const before = new Map(this.rooms.map((room) => [room.volume.id, room]));
    const floors = this.floors.slice(this.firstFloor, this.firstFloor + STOREYS);
    this.shownFloors = floors;
    this.baseY = (floors[0] ?? 0) - UNDER_M;
    const rooms: MappedRoom[] = [];
    for (const volume of this.volumes) {
      const { box, structure } = volume, floorM = volume.floorMm * MM;
      const topM = Math.max(volume.topMm, structure?.highMm ?? 0) * MM, shelfM = Math.min(volume.topMm, structure?.lowMm ?? Infinity) * MM;
      if (rooms.length >= MOST_ROOMS) break;
      if (topM <= this.baseY || floorM > (floors[floors.length - 1] ?? 0) + SAME_FLOOR_M) continue;
      const x0 = Math.max(cellOf(box.minX * MM) - 1, originX), x1 = Math.min(cellOf(box.maxX * MM) + 2, originX + SIDE);
      const z0 = Math.max(cellOf(-box.maxY * MM) - 1, originZ), z1 = Math.min(cellOf(-box.minY * MM) + 2, originZ + SIDE);
      if (x0 >= x1 || z0 >= z1) continue;
      const rect: CellRect = { x: x0, z: z0, w: x1 - x0, h: z1 - z0 };
      const was = before.get(volume.id), same = was?.volume === volume && sameRect(was.rect, rect) ? was : null;
      const cover = same ? same.cover : was?.cover && was.floorM === floorM ? carried(was.cover, was.rect, rect) : null;
      rooms.push({ volume, slot: rooms.length + 1, floorM, topM, shelfM, rect, cells: same?.cells ?? cellsOf(volume, rect), cover, covered: same?.covered ?? false });
    }
    this.rooms = rooms;
    data.fill(0);
    this.drawStoreys(floors);
    for (const [storey, floor] of floors.entries()) {
      const next = floors[storey + 1] ?? Infinity;
      const own = rooms.filter((room) => Math.abs(room.floorM - floor) < SAME_FLOOR_M);
      // A tall room is in the storeys over its own too, under the rooms that have their floor there.
      const tall = rooms.filter((room) => room.floorM <= floor - SAME_FLOOR_M && room.floorM < next && room.topM > floor + SAME_FLOOR_M);
      for (const room of tall) this.draw(room, storey, IN);
      for (const room of own) this.draw(room, storey, IN);
      // Round the edges only where no room is: a floor runs on under a door.
      for (const room of own) this.draw(room, storey, BESIDE);
    }
    for (const room of rooms) this.drawExtent(room);
    this.news.whole = true;
    this.news.runs.length = 0;
  }

  /** Which storey each height is in: the one with the highest floor at or under it. */
  private drawStoreys(floors: readonly number[]): void {
    let storey = 0;
    for (let i = 0; i < MAP_WIDTH; i++) {
      const y = this.baseY + (i + 1) * HEIGHT_STEP_M;
      while ((floors[storey] ?? Infinity) <= y) storey++;
      this.data[(TABLE_ROW * MAP_WIDTH + i) * 4] = storey;
    }
  }

  private draw({ slot, rect, cells, cover, floorM }: MappedRoom, storey: number, what: number): void {
    const { data } = this;
    const left = (storey % ACROSS) * SIDE + rect.x - this.originX, top = Math.floor(storey / ACROSS) * SIDE + rect.z - this.originZ;
    const covered = this.standsIn(floorM, storey) ? cover : null;
    for (let row = 0; row < rect.h; row++) for (let col = 0; col < rect.w; col++) {
      const from = row * rect.w + col;
      if (cells[from] !== what) continue;
      const at = ((top + row) * MAP_WIDTH + left + col) * 4;
      if (what === BESIDE && (data[at] || data[at + 1])) continue;
      data[at] = slot & 255;
      data[at + 1] = slot >> 8;
      data[at + 2] = covered?.open[from] ?? 255;
      data[at + 3] = covered?.reach[from] ?? FOOT_CM;
    }
  }

  /** Whether what covers a floor at this height is in a storey of the map: its own, and one that starts a step up. */
  private standsIn(floorM: number, storey: number): boolean {
    const over = (this.shownFloors[storey] ?? Infinity) - floorM;
    return over > -SAME_FLOOR_M && over < HEAD_M;
  }

  /** How covered a room's floor is has been worked out. Only its own cells change. */
  setCover(room: MappedRoom, cover: FloorCover): void {
    const { data, news } = this, { rect, slot } = room;
    room.cover = cover;
    room.covered = true;
    for (const storey of this.shownFloors.keys()) {
      if (!this.standsIn(room.floorM, storey)) continue;
      const left = (storey % ACROSS) * SIDE + rect.x - this.originX, top = Math.floor(storey / ACROSS) * SIDE + rect.z - this.originZ;
      for (let row = 0; row < rect.h; row++) {
        const first = (top + row) * MAP_WIDTH + left;
        for (let col = 0; col < rect.w; col++) {
          const at = (first + col) * 4, from = row * rect.w + col;
          if (data[at] !== (slot & 255) || data[at + 1] !== slot >> 8) continue;
          data[at + 2] = cover.open[from] ?? 255;
          data[at + 3] = cover.reach[from] ?? FOOT_CM;
        }
        if (!news.whole) news.runs.push({ first, count: rect.w });
      }
    }
  }

  private rowOf(slot: number): number {
    return (TABLE_ROW + 1) * MAP_WIDTH + slot * ROOM_TEXELS;
  }

  /** Where a room's floor is, and how high it reaches. */
  private drawExtent({ slot, floorM, topM, shelfM }: MappedRoom): void {
    const cm = (m: number) => Math.max(0, Math.min(65535, Math.round((m - this.baseY) * 100)));
    const shelf = cm(shelfM), top = cm(topM), floor = cm(floorM);
    this.data.set([shelf & 255, shelf >> 8, top & 255, top >> 8, floor & 255, floor >> 8, 0, 0], (this.rowOf(slot) + 2) * 4);
  }

  /** Null: it has no light of its own, and keeps that of the whole scene. */
  setLight(slot: number, light: EvenLight | null): void {
    const { data, news } = this, first = this.rowOf(slot);
    let same = true;
    for (const [i, { r, g, b }] of [light?.sky ?? NO_LIGHT, light?.ground ?? NO_LIGHT].entries()) {
      // Three numbers up to 1 and a power of two they share.
      const most = Math.max(r, g, b), power = most > 1e-6 ? Math.ceil(Math.log2(most)) : -128, scale = 255 / 2 ** power;
      const texel = light ? [Math.round(r * scale), Math.round(g * scale), Math.round(b * scale), Math.max(1, power + 128)] : [0, 0, 0, 0];
      for (const [k, value] of texel.entries()) {
        const at = (first + i) * 4 + k;
        if (data[at] !== value) same = false;
        data[at] = value;
      }
    }
    if (!same && !news.whole) news.runs.push({ first, count: 2 });
  }

  /** The room under this one, when nothing is built between them: the space over a room that has no ceiling. Else 0. */
  openBelow({ slot, volume, floorM, rect, cells }: MappedRoom): number {
    const at = cells.indexOf(IN), under = floorM - SAME_FLOOR_M / 2;
    if (at < 0) return 0;
    const below = this.slotAt((rect.x + (at % rect.w) + 0.5) * CELL_M, under, (rect.z + Math.floor(at / rect.w) + 0.5) * CELL_M), room = this.rooms[below - 1];
    return room && below !== slot && (room.volume.structure?.lowMm ?? 0) > volume.floorMm ? below : 0;
  }

  /** The number of the room at a place, 0 for none, as the shaders find it. `up`: for something that faces up. */
  slotAt(x: number, y: number, z: number, up = false): number {
    const cx = cellOf(x) - this.originX, cz = cellOf(z) - this.originZ, step = Math.floor((y - this.baseY) / HEIGHT_STEP_M);
    if (cx < 0 || cz < 0 || cx >= SIDE || cz >= SIDE || step < 0 || step >= MAP_WIDTH) return 0;
    const storey = (this.data[(TABLE_ROW * MAP_WIDTH + step) * 4] ?? 0) - 1;
    if (storey < 0) return 0;
    const at = ((Math.floor(storey / ACROSS) * SIDE + cz) * MAP_WIDTH + (storey % ACROSS) * SIDE + cx) * 4;
    const slot = (this.data[at] ?? 0) + 256 * (this.data[at + 1] ?? 0);
    const room = this.rooms[slot - 1];
    return room && y < (up ? room.shelfM : room.topM) ? slot : 0;
  }
}

/** The nearest place to `at` for the middle of the map that wastes none of it past the ends of the building. */
function within(at: number, from: number, to: number): number {
  const half = WIDE_M / 2;
  return to - from <= WIDE_M ? (from + to) / 2 : Math.max(from + half, Math.min(to - half, at));
}

/** The heights rooms have their floor at, lowest first. */
function floorsOf(volumes: readonly RoomVolume[]): number[] {
  const out: number[] = [];
  for (const mm of [...new Set(volumes.map(({ floorMm }) => floorMm))].sort((a, b) => a - b)) {
    if (out.length === 0 || mm * MM - (out[out.length - 1] ?? 0) >= SAME_FLOOR_M) out.push(mm * MM);
  }
  return out;
}
