import { organizationOf, phaseDemolishedOf, runEndOf, runNeighbours, type BimElement, type LoadPointElement, type PartInstance } from "@permitzip/bim-kernel";
import { isHeaterInlet } from "./water-heater";

type Elements = Readonly<Record<string, BimElement>>;

function demolished(elements: Elements, el: BimElement | undefined): boolean {
  return el?.phaseDemolished !== undefined && phaseDemolishedOf(organizationOf({ elements, connections: [] }), el) !== null;
}

/**
 * Whether a fixture or load point is gone once the work is done, so it puts nothing on the pipes that stay. A load
 * point goes with the fixture it stands for, or with the pipe it is drawn on when it stands for no drawn fixture. A
 * fixture that stays still counts when only its pipe is demolished: it needs a new connection.
 */
export function isDemolishedLoad(elements: Elements, el: LoadPointElement | PartInstance): boolean {
  if (demolished(elements, el)) return true;
  if (el.kind === "part") return false;
  const fixture = el.attachedPartId ? elements[el.attachedPartId] : undefined;
  return demolished(elements, fixture ?? elements[runEndOf(el)?.elementId ?? ""]);
}

/**
 * `isDemolishedLoad` for a node of a pipe walk. A part with more beyond it is no load of its own, so taking it out never
 * hides the fixtures that stay: a valve or meter the pipe runs on through, a water heater's cold inlet.
 */
export function isDemolishedLoadNode(elements: Elements, n: string): boolean {
  const hash = n.indexOf("#");
  const el = elements[hash < 0 ? n : n.slice(0, hash)];
  if (el?.kind === "load_point") return isDemolishedLoad(elements, el);
  return hash >= 0 && el?.kind === "part" && isDemolishedLoad(elements, el) && !isHeaterInlet(elements, el, n.slice(hash + 1)) && runNeighbours(elements, n).length <= 1;
}
