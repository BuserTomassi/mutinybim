import { codeLabel, type CodeOfRecord, type JurisdictionId } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { CODE_EDITION_POINT, type CodeRequest } from "../registry";
import { IFGC_EDITIONS } from "./ifgc/pack";
import { IPC_EDITIONS } from "./ipc/pack";
import { NEC_EDITIONS } from "./nec/pack";

/**
 * The code-of-record disciplines whose calculations MutinyBIM has tables for,
 * and the editions it bundles. The years are the packs' own edition lists
 * (`NEC_EDITIONS`, `IPC_EDITIONS`, `IFGC_EDITIONS`), the same ones `isNecYear`,
 * `isIpcYear` and `isIfgcYear` check, so a new bundled edition appears here
 * by itself. The instrument is the name recorded for that edition, chosen so
 * the code-edition resolvers recognise it.
 */
const CALC_CODE_BOOKS = {
  electrical: { family: "nec", instrument: "NFPA 70 (NEC)", tables: "NEC", editions: NEC_EDITIONS },
  plumbing: { family: "ipc", instrument: "IPC", tables: "IPC", editions: IPC_EDITIONS },
  fuel_gas: { family: "ifgc", instrument: "IFGC", tables: "IFGC", editions: IFGC_EDITIONS },
} as const;

export type CalcCodeOfRecordDiscipline = keyof typeof CALC_CODE_BOOKS;

/** Code-of-record disciplines with bundled calculation tables, in the order the Codes form lists them. */
export const CALC_CODE_OF_RECORD_DISCIPLINES: readonly CalcCodeOfRecordDiscipline[] = ["electrical", "plumbing", "fuel_gas"];

/** One code edition MutinyBIM has calculation tables for, in the words a code of record stores. */
export interface SupportedCodeOfRecordEdition {
  readonly discipline: CalcCodeOfRecordDiscipline;
  /** The code family the calculations resolve ("nec", "ipc", "ifgc"). */
  readonly family: string;
  /** What the record's `instrument` input holds ("NFPA 70 (NEC)"). */
  readonly instrument: string;
  /** What the record's `edition` holds ("2023"). */
  readonly edition: string;
  /** "NFPA 70 (NEC) 2023": also the record's value when nothing else is adopted as. */
  readonly label: string;
}

export function isCalcCodeOfRecordDiscipline(discipline: string): discipline is CalcCodeOfRecordDiscipline {
  return Object.prototype.hasOwnProperty.call(CALC_CODE_BOOKS, discipline);
}

/** The code editions MutinyBIM has calculation tables for in a discipline; empty for a discipline with none. */
export function supportedCodeOfRecordEditions(discipline: string): readonly SupportedCodeOfRecordEdition[] {
  if (!isCalcCodeOfRecordDiscipline(discipline)) return [];
  const book = CALC_CODE_BOOKS[discipline];
  return book.editions.map((edition) => ({ discipline, family: book.family, instrument: book.instrument, edition, label: `${book.instrument} ${edition}` }));
}

/** The supported edition a recorded code is, by its exact instrument and edition; null for anything else. */
export function supportedCodeOfRecordEditionOf(code: Pick<CodeOfRecord, "discipline" | "instrument" | "edition">): SupportedCodeOfRecordEdition | null {
  return supportedCodeOfRecordEditions(code.discipline).find((o) => o.instrument === code.instrument.trim() && o.edition === code.edition.trim()) ?? null;
}

/** Whether calculations would run under a code of record, and under which tables. */
export type CodeOfRecordCalcBasis =
  | { readonly runs: true; readonly family: string; readonly edition: string; readonly tables: string }
  | { readonly runs: false; readonly reason: string };

/**
 * What a discipline's calculations would do if this code were the project's
 * code of record, asked of the same code-edition resolver `ctx.calc` uses,
 * given the record exactly as `ctx.calc` reads it back: the stored value
 * (`codeLabel`), the edition and the instrument, at the project's place. Null
 * for a discipline with no calculation tables. No edition is asked for, so the
 * answer is the recorded code's (or, when it names no year, the place's).
 */
export function codeOfRecordCalcBasis(
  code: Pick<CodeOfRecord, "discipline" | "instrument" | "edition" | "adoptedAs">,
  place: JurisdictionId | string | null | undefined,
): CodeOfRecordCalcBasis | null {
  if (!isCalcCodeOfRecordDiscipline(code.discipline)) return null;
  const book = CALC_CODE_BOOKS[code.discipline];
  const instrument = code.instrument.trim();
  const edition = code.edition.trim();
  const adoptedAs = code.adoptedAs?.trim();
  const adoption = {
    codeName: codeLabel({ instrument, edition, ...(adoptedAs ? { adoptedAs } : {}) }),
    edition,
    status: "confirmed" as const,
    ...(instrument ? { instrument } : {}),
  };
  const where = place ?? undefined;
  const request: CodeRequest = code.discipline === "electrical"
    ? { projectAdoption: { ...adoption, ...(where ? { jurisdiction: where } : {}) }, ...(where ? { jurisdiction: where } : {}) }
    : { projectAdoptions: { [code.discipline]: adoption }, ...(where ? { jurisdiction: where } : {}) };
  const def = activePackSet().items(CODE_EDITION_POINT).find((d) => d.family === book.family);
  if (!def) return { runs: false, reason: `No code pack "${book.family}" is installed.` };
  const resolved = def.resolve(request);
  return resolved.ok ? { runs: true, family: resolved.code.family, edition: resolved.code.edition, tables: book.tables } : { runs: false, reason: resolved.reason };
}
