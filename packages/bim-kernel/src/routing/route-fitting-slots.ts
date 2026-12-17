import { refuse } from "../command-core";
import type { SystemKind } from "../parts";
import { fittingFamily } from "./fittings/library";
import { isGravity } from "./pipe/design";
import { FITTING_SLOTS, type FittingChoice, type FittingSlot, type RunSegment } from "./types";

/**
 * The slots a route's `fittings` may name, by what the run fills (#1253).
 *
 * A route used to take any slot and drop one its fittings never fill, so a
 * pick in the wrong slot (a round-elbow slot on pipe) changed nothing: the
 * route went ahead with the default fitting and the leg-length check used
 * that default's take-out. A slot is either used or refused by name.
 */
export type RouteFittings = Partial<Record<FittingSlot, FittingChoice>>;

const PIPE_SLOT = /^(pipe|drain)_/;

/** Pipe turns on a gravity system are chosen by which way the flow changes direction. */
const GRAVITY_TURN_SLOTS = ["drain_turn_hv", "drain_turn_vh", "drain_turn_hh"] as const;
const GRAVITY_SLOTS: readonly FittingSlot[] = [...GRAVITY_TURN_SLOTS, "drain_turn_45", "drain_branch_hv", "drain_branch_hh", "pipe_reducer", "pipe_cap"];
const PRESSURE_SLOTS: readonly FittingSlot[] = ["pipe_elbow_90", "pipe_elbow_45", "pipe_tee", "pipe_reducer", "pipe_cap"];

/** The slots a run of this domain fills, in the order a person reads them. */
export function routeFittingSlots(domain: RunSegment["domain"], gravity: boolean): readonly FittingSlot[] {
  if (domain !== "pipe") return FITTING_SLOTS.filter((s) => !PIPE_SLOT.test(s));
  return gravity ? GRAVITY_SLOTS : PRESSURE_SLOTS;
}

/** The slots a route of `domain` on a system of `kind` fills (scripts: `routes.fittingSlots`). */
export function routeFittingSlotsFor(domain: RunSegment["domain"], kind: SystemKind): readonly FittingSlot[] {
  return routeFittingSlots(domain, domain === "pipe" && isGravity(kind));
}

/**
 * Slots a gravity run also takes, for the turn and branch slots it fills. The
 * editor's elbow pick and a script's `pipe_elbow_90` name one family for every
 * 90° turn, and the takeoff pick and `pipe_tee` one family for every branch
 * (#1329); on a gravity run each fills the direction-change slots the family
 * is made for and that the route doesn't name on its own. A direction the
 * family can never take keeps the system's default, so a closet bend picked
 * for a route's turns takes the drop under its outlet and leaves a level
 * change of direction to the system's sweep, and a sanitary tee picked for a
 * branch takes one into a stack and leaves a level branch to the system's
 * combination wye.
 */
const GRAVITY_ALIASES: Readonly<Partial<Record<FittingSlot, readonly FittingSlot[]>>> = {
  pipe_elbow_90: GRAVITY_TURN_SLOTS,
  pipe_elbow_45: ["drain_turn_45"],
  pipe_tee: ["drain_branch_hv", "drain_branch_hh"],
};

/** Gravity turn or branch slot → the direction key of a pipe family's direction rule. */
const DIRECTION_OF: Readonly<Partial<Record<FittingSlot, "hv" | "vh" | "hh">>> = { drain_turn_hv: "hv", drain_turn_vh: "vh", drain_turn_hh: "hh", drain_branch_hv: "hv", drain_branch_hh: "hh" };

/**
 * The route's `fittings` as the slots it fills: a slot the run never fills is
 * refused, naming the slots it does take; an alias fills its gravity slots.
 */
export function routeFittingOverrides(fittings: RouteFittings | undefined, domain: RunSegment["domain"], gravity: boolean): RouteFittings | undefined {
  if (!fittings) return undefined;
  const takes = routeFittingSlots(domain, gravity);
  const out: Record<string, FittingChoice> = {};
  for (const [slot, choice] of Object.entries(fittings) as [FittingSlot, FittingChoice | undefined][]) {
    if (!choice) continue;
    const alias = gravity && domain === "pipe" ? GRAVITY_ALIASES[slot] : undefined;
    const kept = takes.includes(slot) || alias !== undefined;
    if (!kept) {
      const what = domain === "pipe" ? (gravity ? "a pipe run on this system" : "a pipe run") : `a run that isn't pipe`;
      refuse("invalid_value", `fittings.${slot} isn't a slot ${what} fills, so it would change nothing. Its fittings take: ${takes.join(", ")}${gravity && domain === "pipe" ? " (pipe_elbow_90 and pipe_elbow_45 name one family for every 90° or 45° turn, pipe_tee one for every branch)" : ""}`);
    }
    out[slot] = choice;
  }
  if (gravity && domain === "pipe") {
    for (const [from, slots] of Object.entries(GRAVITY_ALIASES) as [FittingSlot, readonly FittingSlot[]][]) {
      const choice = fittings[from];
      if (!choice) continue;
      const direction = fittingFamily(choice.family)?.pipe?.direction;
      for (const slot of slots) {
        if (fittings[slot]) continue;
        const key = DIRECTION_OF[slot];
        if (key && direction && direction[key] === false) continue;
        out[slot] = choice;
      }
    }
  }
  return out as RouteFittings;
}
