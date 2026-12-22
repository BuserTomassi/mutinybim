import type { ScheduleFilter, ScheduleListFilter } from "./definition";

/** Peers that read a schedule filter holding several values (`in`, `not_in`). An older page expects one text there and can't draw the schedule. */
export const SCHEDULES_LIST_FILTERS_FEATURE = "schedules:list_filters";

export function isListFilter(filter: ScheduleFilter): filter is ScheduleListFilter {
  return filter.op === "in" || filter.op === "not_in";
}

export const LIST_FILTER_TAKES_A_LIST = 'The "in" and "not_in" filter conditions take a list of values, such as ["B-01", "B-02"]';
export const VALUE_FILTER_TAKES_ONE = 'This filter condition takes one value. To match several, use "in" or "not_in" with a list';

/** Why a filter's value doesn't fit its condition, or null. A definition from a script reaches the engine before the command's schema reads it. */
export function filterValueProblem(filter: ScheduleFilter): string | null {
  const value: unknown = filter.value;
  if (isListFilter(filter)) return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string") ? null : `${LIST_FILTER_TAKES_A_LIST}.`;
  return Array.isArray(value) ? `${VALUE_FILTER_TAKES_ONE}.` : null;
}

/** A list filter's values, read once per schedule instead of once per row. */
export interface FilterValueList {
  /** Every value, trimmed and lowercased. */
  readonly texts: ReadonlySet<string>;
  /** The values that read as a number. */
  readonly numbers: readonly number[];
  /** The values that don't: all a number cell compares as text. */
  readonly words: ReadonlySet<string>;
}

export function filterValueList(filter: ScheduleListFilter): FilterValueList {
  const texts = filter.value.map((v) => v.trim().toLowerCase()).filter((v) => v !== "");
  const isNumber = (v: string) => Number.isFinite(Number(v));
  return { texts: new Set(texts), numbers: texts.filter(isNumber).map(Number), words: new Set(texts.filter((v) => !isNumber(v))) };
}

/** Two numbers the "is" condition calls the same. */
export function sameNumber(value: number, target: number): boolean {
  return Math.abs(value - target) <= 1e-9 * Math.max(1, Math.abs(target));
}

/**
 * Whether a cell is one of the values, by the same reading as "is": a number
 * against numbers (`toStored` turns a typed number into the cell's unit; null
 * compares the cell as text), anything else by its text whatever the case.
 */
export function isOneOf(list: FilterValueList, cell: string | number | boolean | null, text: () => string, toStored: ((n: number) => number) | null): boolean {
  if (typeof cell !== "number" || !toStored) return list.texts.has(text().toLowerCase());
  if (list.numbers.some((n) => sameNumber(cell, toStored(n)))) return true;
  return list.words.size > 0 && list.words.has(text().toLowerCase());
}
