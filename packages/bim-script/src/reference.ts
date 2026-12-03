import { z } from "zod";
import { COMMAND_POINT, SERVICE_LINE_CODE_POINT, activeServiceRegistry, commandSchema, connectorEndTypeTable, type ConnectorEndTypeItem } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { KIT_EXAMPLES, KIT_EXAMPLES_PATH } from "./examples";
import { stepRefusal } from "./output";
import { KIT_ENTRIES as BASE_KIT_ENTRIES, KIT_RECIPES, type KitEntry, type KitRecipe } from "./reference-entries";

/**
 * The kit's reference, generated: the kit's functions (`reference-entries`),
 * worked recipes, and every command `ctx.edit` takes, read from the kernel's
 * own zod schemas (and those of the add-ons in force), so a renamed field
 * changes the reference the moment it changes the kernel. Served by the
 * script tools (topic search, one command's fields), emitted as plain
 * markdown (`referenceMarkdown`) and TypeScript declarations
 * (`kitDeclarations`) for agents that run the kit themselves.
 */

const EXTRA_PLUMBING_ENTRIES: readonly KitEntry[] = [
  {
    name: "plumbing.getCodeRules",
    summary: "Return the active project/jurisdiction plumbing code rule thresholds (cleanouts, wet/circuit/island/stack venting, water velocities & PRV, drainage slopes).",
    topics: ["plumbing", "code", "rules", "ipc", "upc", "cleanout", "vent", "velocity", "slope", "settings", "jurisdiction"],
    signature: "getCodeRules(ctx: ScriptContext): PlumbingCodeRulesResolved",
    example: `import { defineScript, plumbing } from "@permitzip/bim-script";\nexport default defineScript({\n  kind: "layout",\n  reads: { levels: true },\n  parameters: {},\n  run(ctx) {\n    const rules = plumbing.getCodeRules(ctx);\n    ctx.report("Code rules", { codeBasis: rules.codeBasis, configured: rules.configured });\n  },\n});\n`,
  },
  {
    name: "plumbing.configureCodeRules",
    summary: "Configure project/jurisdiction plumbing code rule overrides on the `plumbing_settings` catalog entry (non-IPC/UPC or firm standards).",
    topics: ["plumbing", "code", "rules", "ipc", "upc", "cleanout", "vent", "wet", "circuit", "island", "stack", "velocity", "slope", "settings", "jurisdiction", "configure"],
    signature: "configureCodeRules(ctx: ScriptContext, spec: PlumbingCodeRulesSpec): PlumbingCodeRulesResolved",
    example: `import { defineScript, plumbing } from "@permitzip/bim-script";\nexport default defineScript({\n  kind: "layout",\n  reads: { levels: true },\n  parameters: {},\n  run(ctx) {\n    const rules = plumbing.configureCodeRules(ctx, { codeBasis: "UPC 2021", cleanouts: { maxSpacingFt: 100, maxDirectionChangeDeg: 135 }, water: { maxHotVelocityFps: 5 } });\n    ctx.report("Code rules", { codeBasis: rules.codeBasis, configured: rules.configured });\n  },\n});\n`,
  },
];

export const KIT_ENTRIES: readonly KitEntry[] = [...BASE_KIT_ENTRIES, ...EXTRA_PLUMBING_ENTRIES];

export { KIT_RECIPES, type KitEntry, type KitRecipe };

type Json = Record<string, unknown>;

function isJson(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A command `ctx.edit` takes: its type, where it comes from, and its schema. */
export interface CommandEntry {
  readonly type: string;
  /** "kernel", or "add-on" for a command an add-on in force contributes. */
  readonly from: string;
  readonly schema: z.ZodType;
}

function typeOf(schema: z.ZodObject): string | null {
  const t = schema.shape.type;
  return t instanceof z.ZodLiteral && typeof t.value === "string" ? t.value : null;
}

/** Every single-edit command a script may send: the kernel's, then the add-ons' in force (sorted by type). */
export function scriptCommands(): readonly CommandEntry[] {
  const out: CommandEntry[] = [];
  for (const option of commandSchema.options) {
    const type = typeOf(option);
    if (type && stepRefusal({ type }) === null) out.push({ type, from: "kernel", schema: option });
  }
  const kernel = new Set(out.map((c) => c.type));
  for (const def of activePackSet().items(COMMAND_POINT)) {
    if (def.claims || kernel.has(def.type)) continue;
    out.push({ type: def.type, from: "add-on", schema: def.schema });
  }
  return out.sort((a, b) => a.type.localeCompare(b.type));
}

function jsonSchemaOf(schema: z.ZodType): Json {
  const out = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  const { $schema: _drop, ...rest } = out as Json;
  return rest;
}

/** A JSON Schema as a TypeScript type. `$ref` (recursive shapes) read as unknown. */
export function jsonSchemaToTs(j: unknown, indent = ""): string {
  if (!isJson(j)) return "unknown";
  if ("const" in j) return JSON.stringify(j.const);
  if (Array.isArray(j.enum)) return j.enum.map((e) => JSON.stringify(e)).join(" | ");
  const union = Array.isArray(j.anyOf) ? j.anyOf : Array.isArray(j.oneOf) ? j.oneOf : null;
  if (union) return union.map((b) => wrap(jsonSchemaToTs(b, indent))).join(" | ");
  if (typeof j.$ref === "string") return "unknown";
  const type = j.type;
  if (Array.isArray(type)) return type.map((t) => jsonSchemaToTs({ ...j, type: t }, indent)).join(" | ");
  switch (type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return Array.isArray(j.prefixItems) ? `[${j.prefixItems.map((p) => jsonSchemaToTs(p, indent)).join(", ")}]` : `${wrap(jsonSchemaToTs(j.items, indent))}[]`;
    case "object": {
      const props = isJson(j.properties) ? j.properties : {};
      const required = new Set(Array.isArray(j.required) ? j.required.filter((r): r is string => typeof r === "string") : []);
      const inner = `${indent}  `;
      const lines = Object.entries(props).map(([k, v]) => `${inner}${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}${required.has(k) ? "" : "?"}: ${jsonSchemaToTs(v, inner)};`);
      const extra = isJson(j.additionalProperties) ? `${inner}[key: string]: ${jsonSchemaToTs(j.additionalProperties, inner)};` : null;
      if (extra) lines.push(extra);
      if (lines.length === 0) return j.additionalProperties === false ? "Record<string, never>" : "Record<string, unknown>";
      return `{\n${lines.join("\n")}\n${indent}}`;
    }
    default:
      return "unknown";
  }
}

/** Parentheses around a union, so `[]` after it means an array of any branch, not "the first branches, or an array of the last". */
function wrap(t: string): string {
  return isUnion(t) ? `(${t})` : t;
}

/** Whether the type has a ` | ` outside any braces, brackets, parentheses or string. */
function isUnion(t: string): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[" || c === "(" || c === "<") depth++;
    else if (c === "}" || c === "]" || c === ")" || c === ">") depth--;
    else if (depth === 0 && c === "|" && t[i - 1] === " " && t[i + 1] === " ") return true;
  }
  return false;
}

/** A command's fields in one line each, short enough for a tool answer. */
export function commandFields(type: string): { readonly type: string; readonly from: string; readonly fields: readonly string[]; readonly typeShape: string; readonly schema: Json } | null {
  const entry = scriptCommands().find((c) => c.type === type);
  if (!entry) return null;
  const schema = jsonSchemaOf(entry.schema);
  const props = isJson(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const fields = Object.entries(props)
    .filter(([k]) => k !== "type")
    .map(([k, v]) => `${k}${required.has(k) ? "" : "?"}: ${brief(v)}${isJson(v) && typeof v.description === "string" ? ` (${v.description})` : ""}`);
  return { type, from: entry.from, fields, typeShape: jsonSchemaToTs(schema), schema };
}

function brief(j: unknown, depth = 0): string {
  if (!isJson(j)) return "unknown";
  if ("const" in j) return JSON.stringify(j.const);
  if (Array.isArray(j.enum)) return j.enum.map((e) => JSON.stringify(e)).join("|");
  const union = Array.isArray(j.anyOf) ? j.anyOf : Array.isArray(j.oneOf) ? j.oneOf : null;
  if (union) return union.map((b) => brief(b, depth)).join(" | ");
  if (j.type === "array") return `${brief(j.items, depth)}[]`;
  if (j.type === "object" && isJson(j.properties)) {
    if (depth > 1) return "{…}";
    const req = new Set(Array.isArray(j.required) ? j.required : []);
    return `{ ${Object.entries(j.properties)
      .map(([k, v]) => `${k}${req.has(k) ? "" : "?"}: ${brief(v, depth + 1)}`)
      .join("; ")} }`;
  }
  return Array.isArray(j.type) ? j.type.join("|") : typeof j.type === "string" ? (j.type === "integer" ? "number" : j.type) : "unknown";
}

/** `options`: the option or field names the search words matched (`capEnd` for "cap"), when it was those that matched. */
export type ReferenceHit =
  | { readonly kind: "function"; readonly name: string; readonly summary: string; readonly signature: string; readonly example: string; readonly options?: readonly string[] }
  | { readonly kind: "recipe"; readonly name: string; readonly task: string; readonly summary: string; readonly steps: readonly string[]; readonly uses: readonly string[]; readonly example: string }
  | { readonly kind: "command"; readonly name: string; readonly from: string; readonly summary: string; readonly options?: readonly string[] }
  | { readonly kind: "example"; readonly name: string; readonly title: string; readonly builds: string; readonly read: string };

const STOP = new Set(["a", "an", "the", "i", "do", "how", "to", "make", "with", "of", "for", "in", "on", "and", "or", "is", "can", "what", "my", "me", "it", "be", "use", "using", "script", "scripts"]);
const GENERIC_COMMAND_VERBS = new Set(["add", "create", "define", "delete", "edit", "get", "list", "put", "register", "remove", "save", "set", "update"]);

function words(text: string): string[] {
  const cleaned = text.replace(/[.,;:!?*()+]+$/g, "");
  const splitCamel = cleaned.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  const raw = `${cleaned} ${splitCamel}`
    .toLowerCase()
    .replace(/[^a-z0-9_. -]+/g, " ")
    .split(/[\s._-]+/)
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
    .filter((w) => w.length > 1 && !STOP.has(w));
  return [...new Set(raw)];
}

/** Normalize a search phrase by stripping trailing wildcards/punctuation (e.g. `"plumbing."`, `"plumbing.*"`, `"sizeSystem()"`). */
function normalizeSearchPhrase(query: string): string {
  return query.toLowerCase().trim().replace(/[()]+$/g, "").replace(/[.*?!,:;]+$/g, "").trim();
}

/** Detect an explicit kit namespace query such as `"plumbing."`, `"mechanical."`, or `"plumbing.*"`. */
function namespacePrefixOf(query: string): string | null {
  const m = /^([a-z][a-z0-9_]*)\.(?:\*)?$/i.exec(query.trim());
  return m?.[1] ? `${m[1].toLowerCase()}.` : null;
}

/** Active connector end types grouped by domain, read live from `connectorEndTypeTable()`. */
export function connectorEndTypesByDomain(): ReadonlyMap<string, readonly ConnectorEndTypeItem[]> {
  const table = connectorEndTypeTable();
  const byDomain = new Map<string, ConnectorEndTypeItem[]>();
  for (const id of table.ids) {
    const row = table.row(id);
    if (!row) continue;
    const domains = row.domains && row.domains.length > 0 ? row.domains : ["any"];
    for (const domain of domains) {
      const list = byDomain.get(domain) ?? [];
      list.push(row);
      byDomain.set(domain, list);
    }
  }
  return byDomain;
}

/** Live reference recipe for connector `endType` IDs from the active add-ons' `connectorEndTypeTable()`. */
export function connectorEndTypesRecipe(): KitRecipe {
  const byDomain = connectorEndTypesByDomain();
  const formatRow = (r: ConnectorEndTypeItem): string => {
    const via = r.joinsVia?.length ? ` [via: ${r.joinsVia.map((v) => `${v.endType} (${v.fitting})`).join(", ")}]` : "";
    return `${r.id} (${r.label})${via}`;
  };
  const domainSteps: string[] = [];
  const summaryParts: string[] = [];
  const dynamicTopics: string[] = [
    "endType",
    "end type",
    "end types",
    "connector",
    "connector end type",
    "pipe connector",
    "duct connector",
    "refrigerant",
    "mini-split",
    "line set",
    "joint",
    "fitting",
  ];
  for (const [domain, rows] of byDomain) {
    domainSteps.push(`${domain}: ${rows.map(formatRow).join(", ")}.`);
    summaryParts.push(`${domain}: ${rows.map((r) => r.id).join(", ")}`);
    dynamicTopics.push(domain, `${domain} connector`);
    for (const r of rows) dynamicTopics.push(r.id, r.label);
  }
  const ductExampleId = byDomain.get("duct")?.[0]?.id ?? "mechanical.slip";
  const pipeRows = byDomain.get("pipe") ?? [];
  const pipeExampleId = pipeRows.find((r) => r.id.endsWith(".flare"))?.id ?? pipeRows[0]?.id ?? "plumbing_gas.threaded";
  const pipeWaterId = pipeRows.find((r) => r.id.endsWith(".sweat"))?.id ?? pipeExampleId;
  return {
    name: "Connector end types",
    task: "connector end types",
    summary:
      summaryParts.length > 0
        ? `Exact connector endType IDs declared by active add-ons — ${summaryParts.join("; ")}. Electrical connectors use shape: "none" with no endType.`
        : 'Pass exact connector endType IDs declared by active add-ons on duct and pipe connectors. Electrical connectors use shape: "none" with no endType.',
    steps: [
      ...(domainSteps.length > 0 ? domainSteps : ["No add-on end types are active in this pack set."]),
      'Electrical connectors use domain: "electrical", systemKind: "power", shape: "none" and omit endType.',
      "Unknown or custom endType values are kept with an advisory warning so parts still preview and save, while declared IDs enable joint-compatibility and adapter checks.",
    ],
    uses: ["PartBuilder.connector", "PartBuilder.connectorAt", "parts.part"],
    topics: [...new Set(dynamicTopics)],
    example: `import { defineScript, units, parts } from "@permitzip/bim-script";
export default defineScript({
  kind: "part",
  reads: {},
  parameters: {},
  run(ctx) {
    const b = parts.part("Mini-split indoor unit", { type: "12 MBH", category: "mechanical_equipment" });
    b.box({ length: units.in(32), width: units.in(8), height: units.in(11) });
    b.connector("bottom", { id: "supply", label: "Supply air", domain: "duct", systemKind: "supply_air", shape: "rect", width: units.in(26), height: units.in(4), endType: "${ductExampleId}" });
    b.connectorAt({ id: "liquid", label: "Refrigerant liquid", domain: "pipe", systemKind: "refrigerant", shape: "round", diameter: units.in(0.25), at: [units.in(-12), units.in(4), units.in(3)], facing: "left", endType: "${pipeExampleId}" });
    b.connectorAt({ id: "condensate", label: "Condensate drain", domain: "pipe", systemKind: "condensate", shape: "round", diameter: units.in(0.75), at: [units.in(12), units.in(4), units.in(2)], facing: "left", endType: "${pipeWaterId}" });
    b.connector("right", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: 208, poles: 2 });
    ctx.parts.define("acme.minisplit.12", b.build());
  },
});
`,
  };
}

/**
 * Live `systemKind` IDs from the active service registry (built-ins + installed
 * add-ons), grouped by connector domain so part and route scripts use exact IDs
 * instead of guessing.
 */
export function systemKindsRecipe(): KitRecipe {
  const reg = activeServiceRegistry();
  const codes = new Map<string, string>();
  for (const row of activePackSet().items(SERVICE_LINE_CODE_POINT)) {
    if (row.lineCode.length > 0 && !codes.has(row.serviceId)) codes.set(row.serviceId, row.lineCode);
  }
  const byDomain = new Map<string, string[]>();
  const summaryParts: string[] = [];
  const dynamicTopics: string[] = [
    "systemKind",
    "system kind",
    "system kinds",
    "connector systemKind",
    "service",
    "services",
    "compressed_air",
    "compressed air",
    "vacuum",
    "process_water",
    "process water",
    "parts.systemKinds",
  ];
  for (const id of reg.systemKindIds) {
    const row = reg.byId.get(id);
    if (!row) continue;
    const code = codes.get(id) ?? (row.lineCode && row.lineCode.length > 0 ? row.lineCode : null);
    const entry = code ? `\`${id}\` (${row.label}, ${code})` : `\`${id}\` (${row.label})`;
    const list = byDomain.get(row.connector) ?? [];
    list.push(entry);
    byDomain.set(row.connector, list);
    dynamicTopics.push(id, row.label);
    if (code) dynamicTopics.push(code);
  }
  const domainSteps: string[] = [];
  for (const [domain, items] of byDomain) {
    domainSteps.push(`${domain}: ${items.join(", ")}.`);
    summaryParts.push(`${domain}: ${items.length}`);
  }
  return {
    name: "Connector system kinds",
    task: "connector system kinds",
    summary:
      summaryParts.length > 0
        ? `Exact registered systemKind IDs accepted by connectors, routes, and part checks (${summaryParts.join(", ")}). Call parts.systemKinds(domain?) inside any script to inspect them live; use "other" for unlisted specialty fluids.`
        : 'Pass exact registered systemKind IDs on connectors and routes (inspect live via parts.systemKinds(domain?); use "other" for unlisted specialty fluids).',
    steps: [
      ...(domainSteps.length > 0 ? domainSteps : ["Call parts.systemKinds() to list active registered systemKind IDs."]),
      'Unregistered systemKind IDs are rejected by PartBuilder.build(), bim_check_output, and bim_save_part_type before a part can be saved to the library.',
      'For project-specific specialty fluids not yet in a pack (e.g. chemical injection or RO reclaim), use systemKind: "other" on the connector and customize the system name / lineCode on the mep_system.',
    ],
    uses: ["parts.systemKinds", "PartBuilder.connector", "PartBuilder.connectorAt", "routes.along"],
    topics: [...new Set(dynamicTopics)],
    example: `import { defineScript, units, parts } from "@permitzip/bim-script";
export default defineScript({
  kind: "part",
  reads: {},
  parameters: {},
  run(ctx) {
    const pipeKinds = parts.systemKinds("pipe").map((k) => k.id);
    const b = parts.part("Air Compressor", { type: "5 HP", category: "mechanical_equipment" });
    b.box({ length: units.in(36), width: units.in(24), height: units.in(48) });
    b.connector("right", { id: "air_out", label: "Compressed air", domain: "pipe", systemKind: pipeKinds.includes("compressed_air") ? "compressed_air" : "other", shape: "round", diameter: units.in(1), endType: "plumbing_gas.threaded" });
    b.connector("left", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: 208, poles: 3 });
    ctx.parts.define("acme.compressor.5hp", b.build());
  },
});
`,
  };
}

/**
 * Words agents guess for a command that neither its name nor its fields say,
 * from the MutinyBench traces (`update_part`, `set_part_mark`): the guessed
 * word, as `words` leaves it, and the commands that do that job.
 */
const COMMAND_ALIASES: Readonly<Record<string, readonly string[]>> = {
  update: ["set_parameters", "set_element_values"],
  change: ["set_parameters", "set_element_values"],
  modify: ["set_parameters", "set_element_values"],
  // "define a part type" is saving the definition. set_part_type changes which type a placed part uses.
  define: ["save_part_types"],
  mark: ["set_parameters"],
  turn: ["rotate_elements"],
  spin: ["rotate_elements"],
  orient: ["rotate_elements"],
};

function aliasesOf(type: string): readonly string[] {
  return Object.entries(COMMAND_ALIASES)
    .filter(([, types]) => types.includes(type))
    .map(([word]) => word);
}

/** One field a command takes: its name, and the words of its name and of its description. */
interface CommandOption {
  readonly name: string;
  readonly words: ReadonlySet<string>;
  readonly doc: string;
}

const OPTIONS = new WeakMap<z.ZodType, readonly CommandOption[]>();

/** A command's top-level fields, read once per schema. */
function commandOptions(entry: CommandEntry): readonly CommandOption[] {
  const cached = OPTIONS.get(entry.schema);
  if (cached) return cached;
  let props: Json = {};
  try {
    const schema = jsonSchemaOf(entry.schema);
    props = isJson(schema.properties) ? schema.properties : {};
  } catch {
    props = {};
  }
  const out = Object.entries(props)
    .filter(([k]) => k !== "type")
    .map(([k, v]) => ({ name: k, words: new Set(words(k)), doc: isJson(v) && typeof v.description === "string" ? v.description : "" }));
  OPTIONS.set(entry.schema, out);
  return out;
}

/** Splits a type's text at `sep` where it isn't nested in (), {}, [], <> or a string (`A & { b: C<D, E> }` at "&" → A, { b: C<D, E> }). */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i] ?? "";
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "{" || c === "[" || c === "<") depth += 1;
    else if (c === ")" || c === "}" || c === "]" || (c === ">" && text[i - 1] !== "=")) depth -= 1;
    else if (depth === 0 && text.startsWith(sep, i)) {
      out.push(text.slice(start, i));
      start = i + sep.length;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Where the bracket that opens at `open` closes (its index), skipping strings and `=>`. */
function closingOf(text: string, open: number): number {
  let depth = 0;
  let quote = "";
  for (let i = open; i < text.length; i += 1) {
    const c = text[i] ?? "";
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "{" || c === "[" || c === "<") depth += 1;
    else if (c === ")" || c === "}" || c === "]" || (c === ">" && text[i - 1] !== "=")) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

/** The property names an object type's body declares at its own level (`level: string; at?: { x: … }` → level, at; not x, not methods). */
function membersOf(body: string): string[] {
  const out: string[] = [];
  for (const line of splitTop(body.replace(/\/\*[\s\S]*?\*\//g, ""), ";").flatMap((m) => splitTop(m, ",")).flatMap((m) => splitTop(m, "\n"))) {
    const m = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:/.exec(line.trim());
    if (m?.[1] && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** The literal keys of a key union (`"a" | 'b'` → a, b). */
function keysOf(text: string): Set<string> {
  return new Set(splitTop(text, "|").map((k) => /^["'](.*)["']$/.exec(k)?.[1] ?? "").filter(Boolean));
}

/** The kit's shared types as written in the prelude: each interface (its body and what it extends) and each type alias. */
interface PreludeType {
  readonly body?: string;
  readonly parents: readonly string[];
  readonly alias?: string;
}

let preludeTypes: ReadonlyMap<string, PreludeType> | null = null;

/** Every type the kit's declarations share (`RouteSpec`, `ChainSpec`, `TagStyleSpec`), read once from the prelude. */
function sharedTypes(): ReadonlyMap<string, PreludeType> {
  if (preludeTypes) return preludeTypes;
  const out = new Map<string, PreludeType>();
  // Doc comments hold apostrophes and backticks that would read as strings.
  const src = KIT_PRELUDE.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of src.matchAll(/export interface (\w+)(<)?/g)) {
    const at = (m.index ?? 0) + m[0].length - (m[2] ? 1 : 0);
    const afterGenerics = m[2] ? closingOf(src, at) + 1 : at;
    let open = afterGenerics;
    while (open < src.length && src[open] !== "{") open = src[open] === "<" ? closingOf(src, open) + 1 : open + 1;
    const head = src.slice(afterGenerics, open).trim();
    const parents = head.startsWith("extends") ? splitTop(head.slice("extends".length), ",") : [];
    out.set(m[1] ?? "", { body: src.slice(open + 1, closingOf(src, open)), parents });
  }
  // A generic alias (`ValuesOf<P>`) doesn't match: its fields depend on what it's given.
  for (const m of src.matchAll(/export type (\w+)\s*=/g)) {
    const start = (m.index ?? 0) + m[0].length;
    const end = src.indexOf("\nexport ", start);
    out.set(m[1] ?? "", { parents: [], alias: splitTop(src.slice(start, end < 0 ? src.length : end), ";")[0] ?? "" });
  }
  preludeTypes = out;
  return out;
}

/** Utility types whose fields are those of their first argument. */
const SAME_FIELDS = new Set(["Partial", "Required", "Readonly", "NonNullable"]);

/**
 * The fields a type takes, resolved through the prelude's interfaces and
 * aliases, `extends`, intersections, unions, `Omit`, `Pick`, `Partial` and
 * `Extract<EditCommand, { type: "…" }>`. What it can't read (an indexed
 * access, a generic alias, `Record`) adds nothing, so every name it gives is
 * one the type really has.
 */
function fieldsOfType(text: string, seen: ReadonlySet<string> = new Set()): string[] {
  let t = text.trim().replace(/^readonly\s+/, "");
  while (t.startsWith("(") && closingOf(t, 0) === t.length - 1) t = t.slice(1, -1).trim();
  const union = splitTop(t, "|");
  if (union.length > 1) return [...new Set(union.flatMap((u) => fieldsOfType(u, seen)))];
  const both = splitTop(t, "&");
  if (both.length > 1) return [...new Set(both.flatMap((b) => fieldsOfType(b, seen)))];
  if (t.startsWith("{") && closingOf(t, 0) === t.length - 1) return membersOf(t.slice(1, -1));
  const generic = /^(\w+)\s*</.exec(t);
  if (generic && closingOf(t, generic[0].length - 1) === t.length - 1) {
    const [first = "", second = ""] = splitTop(t.slice(generic[0].length, -1), ",");
    switch (generic[1]) {
      case "Omit": {
        const drop = keysOf(second);
        return fieldsOfType(first, seen).filter((f) => !drop.has(f));
      }
      case "Pick": {
        const keep = keysOf(second);
        return fieldsOfType(first, seen).filter((f) => keep.has(f));
      }
      case "Extract": {
        const type = /^\{\s*type:\s*["'](\w+)["']\s*\}$/.exec(second)?.[1];
        const command = first === "EditCommand" && type ? scriptCommands().find((c) => c.type === type) : undefined;
        return command ? commandOptions(command).map((o) => o.name) : [];
      }
      default:
        return SAME_FIELDS.has(generic[1] ?? "") ? fieldsOfType(first, seen) : [];
    }
  }
  if (!/^\w+$/.test(t) || seen.has(t)) return [];
  const shared = sharedTypes().get(t);
  if (!shared) return [];
  const inner = new Set([...seen, t]);
  if (shared.alias !== undefined) return fieldsOfType(shared.alias, inner);
  return [...new Set([...membersOf(shared.body ?? ""), ...shared.parents.flatMap((p) => fieldsOfType(p, inner))])];
}

/** The parameter types of a kit function's signature (`along(ctx: ScriptContext, spec: RouteSpec): …` → RouteSpec); none for a property (`readonly model: SliceReader`). */
function parameterTypes(signature: string): string[] {
  const head = /^(?:function\s+)?[\w.]+\s*/.exec(signature);
  if (!head) return [];
  let at = head[0].length;
  if (signature[at] === "<") at = closingOf(signature, at) + 1;
  if (signature[at] !== "(") return [];
  return splitTop(signature.slice(at + 1, closingOf(signature, at)), ",").flatMap((param) => {
    const colon = param.indexOf(":");
    const type = colon < 0 ? "" : param.slice(colon + 1).trim();
    return type && type !== "ScriptContext" ? [type] : [];
  });
}

const KIT_OPTIONS = new Map<string, readonly string[]>();

/**
 * The options a kit function takes: the fields of its parameters, resolved
 * through the shared types they name and the utility types that narrow them
 * (`RouteSpec` → capEnd, riseStyle; `Omit<ChainSpec, "topLevel" | …>` leaves
 * topLevel out). A property, not a function, takes none.
 */
export function kitOptions(entry: KitEntry): readonly string[] {
  const cached = KIT_OPTIONS.get(entry.name);
  if (cached) return cached;
  const out = [...new Set(parameterTypes(entry.signature).flatMap((t) => fieldsOfType(t)))];
  KIT_OPTIONS.set(entry.name, out);
  return out;
}

/** The options whose name holds one of the query's words (`["cap"]` → capEnd), at most 4. */
function matchedOptions(query: readonly string[], options: readonly string[]): string[] {
  if (query.length === 0) return [];
  return options.filter((o) => words(o).some((w) => query.includes(w))).slice(0, 4);
}

/**
 * A search that is the whole name of a command's field ("mark", "capEnd")
 * means that field, when the command's own name doesn't already say the word
 * (set_typical_cap's `cap` is counted once, by its name).
 */
function exactOption(phrase: string, type: string, options: readonly string[]): number {
  const p = phrase.replace(/[\s_]+/g, "");
  if (p.length <= 2 || words(type.replace(/_/g, " ")).includes(p)) return 0;
  return options.some((o) => o.toLowerCase() === p) ? 6 : 0;
}

/** Closest `ctx.edit` commands to a query or guessed command name (e.g. `"add_sheet_note"` → `create_text_note`, `"cap_run_end"` → `route_run`, which takes capEnd). */
export function searchCommands(query: string, limit = 6): readonly CommandEntry[] {
  const normalized = query.replace(/_/g, " ");
  const q = words(normalized);
  const phrase = normalizeSearchPhrase(normalized);
  if (q.length === 0) return [];
  const nouns = q.filter((w) => !GENERIC_COMMAND_VERBS.has(w));
  const headNoun = nouns[nouns.length - 1];
  const verb = q[0];
  const hits: { entry: CommandEntry; score: number }[] = [];
  for (const entry of scriptCommands()) {
    const text = entry.type.replace(/_/g, " ");
    const cmdWords = words(text);
    const have = new Set(cmdWords);
    const fields = commandOptions(entry);
    let total = 0;
    let nounMatches = 0;
    for (const w of q) {
      if (COMMAND_ALIASES[w]?.includes(entry.type)) {
        total += 8;
        nounMatches += 1;
      } else if (have.has(w)) {
        if (GENERIC_COMMAND_VERBS.has(w)) {
          total += 1;
        } else {
          total += 4;
          nounMatches += 1;
        }
      } else if (!GENERIC_COMMAND_VERBS.has(w) && w.length >= 4 && cmdWords.some((cw) => cw.includes(w) || (cw.length >= 4 && w.includes(cw)))) {
        total += 2;
        nounMatches += 1;
      } else if (!GENERIC_COMMAND_VERBS.has(w) && fields.some((f) => f.words.has(w))) {
        // A field adds weight to a command its name already matched; alone, it names no command.
        total += 1;
      }
    }
    if (nouns.length > 0 && nounMatches === 0) continue;
    // The guess spells one of the command's fields (`cap_run_end` → capEnd): more than a word a field happens to share.
    if (fields.some((f) => nouns.filter((w) => f.words.has(w)).length >= 2)) total += 3;
    if (headNoun && have.has(headNoun)) total += 2;
    // The guess's own verb is the command's (`rotate_part` → rotate_elements): that says more than a shared noun.
    if (verb && !GENERIC_COMMAND_VERBS.has(verb) && cmdWords[0] === verb) total += 4;
    if (phrase.length > 3 && text.includes(phrase)) total += 4;
    if (total > 0) hits.push({ entry, score: total });
  }
  return hits
    .sort((a, b) => b.score - a.score || a.entry.type.localeCompare(b.entry.type))
    .slice(0, limit)
    .map((h) => h.entry);
}

/** Edits (insert, delete, substitute) that turn `a` into `b`. */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row.push(Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = row;
  }
  return prev[b.length] ?? 0;
}

/** Names a few letters away from `want` (a typo: `rotate_element`), closest first. */
function spelledNear(want: string, names: readonly string[]): string[] {
  const w = want.trim().toLowerCase();
  const most = Math.max(2, Math.floor(w.length / 5));
  return names
    .map((name) => ({ name, d: editDistance(w, name.toLowerCase()) }))
    .filter((x) => x.d > 0 && x.d <= most)
    .sort((a, b) => a.d - b.d || a.name.localeCompare(b.name))
    .map((x) => x.name);
}

/** The `ctx.edit` command a name spells, give or take case, spaces and dashes (`"Lock elements"` → lock_elements), or null. */
export function commandNamed(name: string): string | null {
  const typed = name.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return scriptCommands().find((c) => c.type === typed)?.type ?? null;
}

/**
 * The commands a guessed command name most likely meant, best first: the
 * command it names, a near spelling, then what the guess's words, fields and
 * verb point to (`rotate_part` → rotate_elements, `set_part_mark` →
 * set_parameters). A real name leads: `lock_elements` is not unlock_elements.
 */
export function nearCommandNames(guess: string, limit = 6): readonly string[] {
  const typed = guess.trim().replace(/[\s-]+/g, "_");
  const exact = commandNamed(typed);
  const spelled = spelledNear(typed, scriptCommands().map((c) => c.type));
  return [...new Set([...(exact ? [exact] : []), ...spelled, ...searchCommands(typed, limit).map((c) => c.type)])].slice(0, limit);
}

/** The functions and recipes a guessed topic name most likely meant, best first: a near spelling, then a search on its words. */
export function nearTopicNames(guess: string, limit = 5): readonly string[] {
  const names = [...KIT_ENTRIES.map((e) => e.name), ...[...KIT_RECIPES, connectorEndTypesRecipe(), systemKindsRecipe()].map((r) => r.name)];
  const searched = searchReference(guess, limit + 3)
    .filter((h) => h.kind === "function" || h.kind === "recipe")
    .map((h) => h.name);
  return [...new Set([...spelledNear(guess, names), ...searched])].slice(0, limit);
}

function score(query: readonly string[], phrase: string, fields: readonly { readonly text: string; readonly weight: number }[]): number {
  let total = 0;
  const matched = new Set<string>();
  for (const f of fields) {
    const have = new Set(words(f.text));
    for (const q of query) {
      if (have.has(q)) {
        total += f.weight;
        matched.add(q);
      }
    }
    if (phrase.length > 3 && f.text.toLowerCase().includes(phrase)) total += f.weight * 2;
  }
  if (matched.size > 1) total += (matched.size - 1) * 4;
  return total;
}

/** What the reference has on a topic ("how do I make a rooftop unit"), best first: recipes, kit functions and commands. */
export function searchReference(query: string, limit = 8): readonly ReferenceHit[] {
  const q = words(query);
  const phrase = normalizeSearchPhrase(query);
  const nsPrefix = namespacePrefixOf(query);
  if (q.length === 0 && !nsPrefix) return [];
  const hits: { hit: ReferenceHit; score: number }[] = [];
  const recipes = [...KIT_RECIPES, connectorEndTypesRecipe(), systemKindsRecipe()];
  for (const r of recipes) {
    const s = score(q, phrase, [{ text: r.topics.join(" "), weight: 4 }, { text: r.task, weight: 4 }, { text: r.name, weight: 3 }, { text: r.summary, weight: 1 }]);
    if (s > 0) hits.push({ hit: { kind: "recipe", name: r.name, task: r.task, summary: r.summary, steps: r.steps, uses: r.uses, example: r.example }, score: s + 1 });
  }
  for (const x of KIT_EXAMPLES) {
    const s = score(q, phrase, [{ text: x.topics.join(" "), weight: 2 }, { text: x.title, weight: 2 }]);
    if (s > 0) hits.push({ hit: { kind: "example", name: x.name, title: x.title, builds: x.builds, read: `bim_script_reference({ example: "${x.name}" })` }, score: s });
  }
  let nsMatches = 0;
  for (const e of KIT_ENTRIES) {
    const inNs = nsPrefix !== null && e.name.toLowerCase().startsWith(nsPrefix);
    const options = kitOptions(e);
    const baseScore = score(q, phrase, [{ text: e.topics.join(" "), weight: 3 }, { text: e.name, weight: 3 }, { text: e.summary, weight: 1 }, { text: options.join(" "), weight: 2 }]);
    const s = baseScore + (inNs ? 25 : 0);
    if (inNs) nsMatches += 1;
    const matched = matchedOptions(q, options);
    if (s > 0) hits.push({ hit: { kind: "function", name: e.name, summary: e.summary, signature: e.signature, example: e.example, ...(matched.length > 0 ? { options: matched } : {}) }, score: s });
  }
  for (const c of scriptCommands()) {
    const fields = commandOptions(c);
    const names = fields.map((f) => f.name);
    const s = score(q, phrase, [
      { text: c.type.replace(/_/g, " "), weight: 2 },
      { text: names.join(" "), weight: 2 },
      { text: fields.map((f) => f.doc).join(" "), weight: 1 },
      { text: aliasesOf(c.type).join(" "), weight: 3 },
    ]) + (q.length > 0 ? exactOption(phrase, c.type, names) : 0);
    if (s <= 0) continue;
    const matched = matchedOptions(q, names);
    const takes = matched.length > 0 ? ` takes ${matched.join(", ")};` : ";";
    hits.push({
      hit: { kind: "command", name: c.type, from: c.from, summary: `ctx.edit({ type: "${c.type}", … })${takes} its fields: bim_script_reference({ command: "${c.type}" })`, ...(matched.length > 0 ? { options: matched } : {}) },
      score: s,
    });
  }
  const effectiveLimit = nsPrefix && nsMatches > limit ? nsMatches : limit;
  return hits
    .sort((a, b) => b.score - a.score || a.hit.name.localeCompare(b.hit.name))
    .slice(0, effectiveLimit)
    .map((h) => h.hit);
}

/** Shared types the kit's signatures use. Generated from the commands where a command defines them. */
const KIT_PRELUDE = `/** A quantity with its kind; build one with units.* (stored in SI). */
export interface Measure { readonly kind: string; readonly value: number }
export interface PlanPoint { readonly x: Measure; readonly y: Measure }
export interface SheetPoint { readonly x: Measure; readonly y: Measure }
export type Dim = number | { param: string; scale?: number; add?: number } | { formula: string };
export type Length = Measure | Dim;
export type Face = "top" | "bottom" | "front" | "back" | "left" | "right";
export type DetailLevel = "coarse" | "medium" | "fine";
export type View = "plan" | "front" | "side";
/** A closed outline with any holes (parts.rect / circle / polygon). */
export interface Profile { hole(inner: Profile): Profile; at(du: Length, dv: Length): Profile }
export interface BodyOptions { cut?: boolean; show?: DetailLevel[]; material?: string; id?: string }
export type PathSegment = { straight: Length } | { bend: { radius: Length; angle: number; turn: "left" | "right" } };
export interface SweepPath { on: View; at?: Length; start: [Length, Length]; heading: "right" | "left" | "up" | "down"; segments: PathSegment[] }
export interface ImportedBodyRef { fileId: string; format: string; contentHash: string; mmPerUnit: number; upAxis?: "y" | "z" }
export interface ConnectorSpec { id: string; label: string; domain: string; systemKind: string; shape: "rect" | "round" | "none"; width?: Length; height?: Length; diameter?: Length; flow?: number; flowDirection?: "in" | "out" | "bidirectional"; endType?: string; voltage?: number; poles?: 1 | 2 | 3 }
export type RunSize = Extract<EditCommand, { type: "route_run" }>["size"];
export type PipeMaterial = Extract<RunSize, { shape: "pipe" }>["material"];
export type RouteEnd = NonNullable<Extract<EditCommand, { type: "route_run" }>["from"]>;
export type PartTypeDefinition = Extract<EditCommand, { type: "save_part_types" }> extends { types: (infer T)[] } ? (T extends { definition: infer D } ? D : never) : never;
export type PartCategory = PartTypeDefinition["category"];
/** One value a calculation returns (by key: "size_in", "velocity_fpm"). */
export interface CalcValue { readonly key: string; readonly label: string; readonly value: number | string | boolean | null; readonly unit: string | null }
/** A calculation's answer: its values, and what it flagged. */
export interface CalcRun { readonly calc: { readonly id: string; readonly title: string }; readonly values: readonly CalcValue[]; readonly issues: readonly unknown[] }
export type ScheduleCategory = "mechanical_equipment" | "air_terminal" | "duct_accessory" | "pipe_accessory" | "plumbing_fixture" | "electrical_equipment" | "electrical_device" | "lighting_fixture" | "generic" | "sheet_list" | "duct" | "pipe";
export type TagTemplate = NonNullable<Extract<EditCommand, { type: "add_drawing_item" }>["tag"]>["template"];
export type PinnedSpaceUse = NonNullable<Extract<EditCommand, { type: "create_space" }>["spaces"][number]["use"]>;
export type SpaceUseInput = string | PinnedSpaceUse;
export interface SpaceUseSummary { readonly id: string; readonly name: string; readonly category: string; readonly occupantsPer1000Ft2?: number }
export interface SpaceEditSpec { readonly number?: string; readonly name?: string; readonly level?: string; readonly outline?: readonly PlanPoint[]; readonly use?: SpaceUseInput | null; readonly occupants?: number | null; readonly ceilingHeight?: Measure | null; readonly slabToSlab?: Measure | null; readonly note?: string | null }
export type CreateTagStyleFields = Omit<Extract<EditCommand, { type: "create_tag_style" }>, "type" | "styleId">;
export type TagStyleSpec = (CreateTagStyleFields & { readonly preset?: undefined; readonly id?: string }) | (Partial<CreateTagStyleFields> & { readonly preset: string; readonly id?: string });
export interface TagStylePresetSummary {
  readonly id: string; readonly name: string; readonly trade: "general" | "mechanical" | "plumbing" | "electrical" | "gas" | "fire"; readonly description: string;
  readonly lines: readonly string[]; readonly textSizeMm?: number; readonly leader?: boolean; readonly box?: CreateTagStyleFields["box"];
  readonly orientation?: CreateTagStyleFields["orientation"]; readonly units?: CreateTagStyleFields["units"]; readonly leaderEnd?: CreateTagStyleFields["leaderEnd"];
  readonly prefix?: string; readonly suffix?: string; readonly appliesTo?: CreateTagStyleFields["appliesTo"]; readonly arrow?: CreateTagStyleFields["arrow"];
}
export interface TagFieldCatalog { readonly common: readonly { readonly name: string; readonly label: string }[]; readonly available: readonly string[] }
export interface TagStyleSummary {
  readonly id: string; readonly name: string; readonly lines: readonly string[]; readonly textSizeMm: number; readonly leader: boolean;
  readonly box: CreateTagStyleFields["box"]; readonly orientation: CreateTagStyleFields["orientation"]; readonly units: CreateTagStyleFields["units"];
  readonly leaderEnd?: CreateTagStyleFields["leaderEnd"]; readonly prefix?: string; readonly suffix?: string; readonly appliesTo?: CreateTagStyleFields["appliesTo"];
  readonly defaultFor: NonNullable<CreateTagStyleFields["defaultFor"]>; readonly arrow?: CreateTagStyleFields["arrow"]; readonly mask?: boolean; readonly textStyleId?: string;
}
export type TitleBlock = NonNullable<Extract<EditCommand, { type: "create_sheet" }>["titleBlock"]>;
export type ViewportTitle = NonNullable<Extract<EditCommand, { type: "set_viewport_title" }>["title"]>;
export type ScheduleEditStep = Extract<EditCommand, { type: "edit_schedule" }>["steps"][number];
/** The kernel's refusal code and named element IDs (scriptRefusalOf). */
export interface ScriptRefusal { readonly kernel_code: string; readonly element_ids: readonly string[] }
/** A device an add-on's proposer would place (not in the model yet), with the requirement it meets. Positions are plan mm. */
export interface GhostPlacement { readonly key: string; readonly roomId: string; readonly hostId?: string; readonly typeId: string; readonly position: { readonly x: number; readonly y: number }; readonly levelId?: string; readonly heightMm: number; readonly rotationDeg: number; readonly requirementId?: string; readonly reason: string; readonly cite?: string }
export interface ProposerRequest { readonly typeId: string; readonly roomIds: readonly string[]; readonly options?: Readonly<Record<string, unknown>> }
export interface ProposerAnswer { readonly ghosts: readonly GhostPlacement[]; readonly summary: string; readonly passes: boolean; readonly notes: readonly string[] }
/** A schedule column beyond a plain field path: a formula, an aggregate over a relationship, a part parameter. */
export interface ScheduleColumn { readonly id: string; readonly kind: "field" | "parameter" | "formula" | "aggregate"; readonly path?: string; readonly expression?: string; readonly fn?: string; readonly relationship?: string; readonly heading?: string; readonly total?: boolean }
export interface ScheduleFilter { readonly path: string; readonly op: "equals" | "not_equals" | "contains" | "greater_than" | "less_than" | "present" | "absent"; readonly value?: string }
/** One schedule row: cells by column id, quantities in SI (m², L/s, W…). */
export interface ScheduleRow { readonly key: string; readonly element: string; readonly cells: Readonly<Record<string, number | string | boolean | null>> }
export interface ScheduleRows { readonly name: string; readonly columns: readonly { readonly id: string; readonly heading: string; readonly valueType: string; readonly quantityKind?: string }[]; readonly rows: readonly ScheduleRow[]; readonly totals: Readonly<Record<string, number | null>>; readonly totalRows: number }
export interface ScheduleClassFields { readonly id: string; readonly label: string; readonly fields: readonly { readonly path: string; readonly label: string; readonly valueType: string; readonly kind?: string; readonly unit?: string; readonly totals?: string }[]; readonly relationships: readonly { readonly id: string; readonly label: string; readonly to: string }[] }
export type AutoTagCategory = "duct" | "pipe" | "air_terminal" | "equipment" | "fixture" | "part" | "room" | "space" | "opening";
/** A piece of equipment in a one-line you describe: kind ("utility", "switchboard", "panelboard", "transformer"…), name, ratings, what it feeds. */
export interface OneLineNode { readonly id: string; readonly kind: string; readonly name: string; readonly ratings?: readonly string[]; readonly main?: { readonly device: string; readonly label?: string }; readonly feeder?: Readonly<Record<string, string | number | undefined>>; readonly children?: readonly OneLineNode[]; readonly placeholder?: boolean }
/** A surface found over or under a point: its elevation (mm) and height above the floor. */
export interface SurfaceAt { readonly role: string; readonly elevationMm: number; readonly aboveFloorMm: number | null; readonly source: unknown }
export interface SurfacesAt { readonly point: { readonly x: number; readonly y: number }; readonly probeMm: number; readonly level: { readonly id: string; readonly name: string; readonly elevationMm: number } | null; readonly floor: SurfaceAt | null; readonly ceiling: SurfaceAt | null; readonly roof: SurfaceAt | null; readonly structureAbove: SurfaceAt | null; readonly notes: readonly string[] }
export interface LevelSyncPlan { readonly rows: readonly { readonly storeyId: string; readonly storeyName: string; readonly elevationMm: number; readonly action: "add" | "update" | "match" | "unchanged"; readonly levelId: string; readonly name: string }[]; readonly orphaned: readonly { readonly levelId: string; readonly name: string; readonly elevationMm: number }[]; readonly changes: boolean }
export interface FittingFamily { readonly id: string; readonly name: string; readonly domain: string; readonly fittingTypes: readonly string[]; readonly shapes: readonly string[]; readonly description: string }
export interface StarterType { readonly id: string; readonly definition: PartTypeDefinition }
export interface RegisteredSystemKind { readonly id: string; readonly label: string; readonly domain: string; readonly discipline: string; readonly lineCode: string | null }
/** A coordination finding: the rule, the elements, where, and what to do. */
export interface Finding { readonly id: string; readonly rule: string; readonly severity: string; readonly elementIds: readonly string[]; readonly at: { readonly level: string; readonly x_ft: number; readonly y_ft: number; readonly z_ft: number }; readonly message: string }
export interface BimElement { readonly id: string; readonly kind: string; readonly [field: string]: unknown }
export interface ScriptReads { levels?: boolean; kinds?: string[]; ids?: string[] | "selection"; partTypes?: string[]; calc?: string[] }
export type ParameterDecl =
  | { type: "quantity"; kind: string; unit: string; label: string; default?: Measure | number; min?: Measure | number; max?: Measure | number }
  | { type: "number"; label: string; default?: number; min?: number; max?: number; integer?: boolean }
  | { type: "choice"; label: string; choices: readonly string[]; default?: string }
  | { type: "boolean"; label: string; default?: boolean }
  | { type: "text"; label: string; default?: string }
  | { type: "part_type"; label: string; default?: string };
export type ValuesOf<P> = { readonly [K in keyof P]: P[K] extends { type: "quantity" } ? Measure : P[K] extends { type: "number" } ? number : P[K] extends { type: "boolean" } ? boolean : string };
export interface ScriptDefinition { readonly manifest: unknown }
export interface SliceReader {
  get(id: string): BimElement;
  find(id: string): BimElement | undefined;
  ofKind(kind: string): BimElement[];
  levels(): BimElement[];
  selection(): BimElement[];
  partTypes(pattern?: string): BimElement[];
  /** A part definition the host's library supplied for this run (name its id in reads.partTypes); equipment.place sends it for you. */
  libraryPart(typeId: string): object | undefined;
  readonly revision: number;
}
export interface Slope { readonly rise: Measure; readonly per: Measure }
export interface RouteSpec {
  level: string; domain: Extract<EditCommand, { type: "route_run" }>["domain"]; size: RunSize; system: Extract<EditCommand, { type: "route_run" }>["system"];
  height?: Measure; points: { x: Measure; y: Measure; height?: Measure }[]; from?: RouteEnd; to?: RouteEnd;
  riseStyle?: "vertical" | "45" | "60" | "22.5"; capEnd?: boolean; zone?: string; slope?: Slope; flow?: "with_points" | "against_points"; id?: string;
}
export interface RouteHandle { readonly prefix: string; segment(n: number): string }
export type TopSurface = "structure above" | "ceiling" | "roof";
export type WallTop = { level: string; offset?: Measure } | TopSurface | { to: TopSurface; elementId?: string; offset?: Measure };
export type WallBase = { offset: Measure } | "slab below" | { to: "slab below"; offset?: Measure };
export interface ChainSpec { level: string; points: readonly PlanPoint[]; closed?: boolean; typeId?: string; thickness?: Measure; height?: Measure; top?: WallTop; base?: WallBase; topLevel?: string; topOffset?: Measure; material?: string; values?: Record<string, string | number | boolean>; label?: string; id?: string }
export interface WallSpec { level: string; from: PlanPoint; to: PlanPoint; typeId?: string; thickness?: Measure; height?: Measure; top?: WallTop; base?: WallBase; topLevel?: string; topOffset?: Measure; material?: string; values?: Record<string, string | number | boolean>; label?: string; id?: string }
export interface AssemblyThermalSummary {
  readonly totalThicknessMm: number;
  readonly rSiM2KPerW: number;
  readonly rImperial: number;
  readonly uValueWPerM2K: number;
  readonly uValueImperial: number;
  readonly missingThermalMaterials: readonly string[];
}
export interface ChainHandle { readonly prefix: string; element(n: number): string }
export type DoorOperation = "SINGLE_SWING_LEFT" | "SINGLE_SWING_RIGHT" | "DOUBLE_DOOR_SINGLE_SWING" | "DOUBLE_SWING_LEFT" | "DOUBLE_SWING_RIGHT" | "DOUBLE_DOOR_DOUBLE_SWING" | "SLIDING_TO_LEFT" | "SLIDING_TO_RIGHT" | "DOUBLE_DOOR_SLIDING" | "FOLDING_TO_LEFT" | "FOLDING_TO_RIGHT" | "DOUBLE_DOOR_FOLDING" | "REVOLVING" | "ROLLINGUP" | "SWING_FIXED_LEFT" | "SWING_FIXED_RIGHT" | "USERDEFINED" | "NOTDEFINED" | "single_left" | "single_right" | "double" | "double_swing" | "double_acting_left" | "double_acting_right" | "double_acting_pair" | "sliding_left" | "sliding_right" | "sliding_double" | "folding_left" | "folding_right" | "folding_double" | "bifold_left" | "bifold_right" | "bifold_double" | "overhead" | "rolling" | "revolving" | "swing_fixed_left" | "swing_fixed_right";
export type DoorSwing = "inward" | "outward" | "INWARD" | "OUTWARD";
export type DoorHanding = "LH" | "RH" | "LHR" | "RHR";
export type WindowPartitioning = "SINGLE_PANEL" | "DOUBLE_PANEL_VERTICAL" | "DOUBLE_PANEL_HORIZONTAL" | "TRIPLE_PANEL_VERTICAL" | "TRIPLE_PANEL_HORIZONTAL" | "TRIPLE_PANEL_BOTTOM" | "TRIPLE_PANEL_TOP" | "TRIPLE_PANEL_LEFT" | "TRIPLE_PANEL_RIGHT" | "USERDEFINED" | "NOTDEFINED" | "single" | "double_vertical" | "double_hung" | "double_horizontal" | "triple_vertical" | "triple_horizontal" | "triple_bottom" | "triple_top" | "triple_left" | "triple_right";
export interface OpeningSpec { wall: string; along: Measure; width?: Measure; height?: Measure; sill?: Measure; side?: 1 | -1; typeId?: string; mark?: string; material?: string; frameDepth?: Measure; external?: boolean; values?: Record<string, string | number | boolean>; id?: string }
export interface DoorSpec extends OpeningSpec { operation?: DoorOperation; hinge?: "left" | "right"; swing?: DoorSwing; handing?: DoorHanding; fireRating?: string }
export interface WindowSpec extends OpeningSpec { partitioning?: WindowPartitioning }
export interface PlacedPart { readonly id: string; connector(connectorId: string): RouteEnd }
export type SystemLinePattern = "solid" | "dashed" | "dotted" | "dash_dot" | "dash_dot_dot" | "dash_dot_dot_dot" | "long_dash";
export type SystemLineWeight = "thin" | "medium" | "wide" | "heavy";
export interface CategoryOverrideSpec {
  visible?: boolean; halftone?: boolean;
  lineWeights?: { cut?: SystemLineWeight; projection?: SystemLineWeight };
  pattern?: SystemLinePattern; colour?: string; planSymbol?: boolean; maskBeneath?: boolean; transparency?: number;
  detailLevel?: "coarse" | "medium" | "fine";
  singleLineBelow?: Measure;
}
export interface CropBoxSpec {
  from?: PlanPoint; to?: PlanPoint;
  cropView?: boolean; showCropBox?: boolean;
  annotationCrop?: boolean; annotationCropOffsetMm?: number;
  depth?: Measure;
  levelLeftExtMm?: number; levelRightExtMm?: number;
  headExt?: Measure; tailExt?: Measure; splitGap?: boolean;
}
export interface PlanViewSpec {
  level: string; name: string; discipline?: string; scale?: number; cutHeight?: Measure;
  viewTop?: Measure; viewTopRef?: "associated_level" | "level_above" | "unlimited"; viewBottom?: Measure; viewDepth?: Measure;
  browserGroup?: string; sortOrder?: number; viewTemplate?: string;
  detailLevel?: "coarse" | "medium" | "fine";
  visualStyle?: "wireframe" | "hidden_line" | "shaded" | "shaded_edges";
  showLineCodes?: boolean;
  offsetStackedRuns?: boolean;
  showReferenceDisciplines?: readonly string[];
  symbolScale?: number;
  hide?: string[];
  hideElements?: readonly string[];
  showClearanceLabels?: boolean;
  hideDeviceMarks?: boolean;
  categoryOverrides?: Readonly<Record<string, CategoryOverrideSpec>>;
  crop?: { from: PlanPoint; to: PlanPoint };
  cropPolygon?: readonly PlanPoint[];
  id?: string;
}
export interface ViewChanges {
  viewTemplate?: string | null;
  discipline?: string | null; scale?: number; cutHeight?: Measure;
  viewTop?: Measure | null; viewTopRef?: "associated_level" | "level_above" | "unlimited" | null;
  browserGroup?: string | null; sortOrder?: number | null;
  viewBottom?: Measure | null; viewDepth?: Measure;
  detailLevel?: "coarse" | "medium" | "fine";
  visualStyle?: "wireframe" | "hidden_line" | "shaded" | "shaded_edges";
  showLineCodes?: boolean;
  offsetStackedRuns?: boolean;
  showReferenceDisciplines?: readonly string[];
  symbolScale?: number;
  hide?: string[];
  hideElements?: readonly string[];
  showClearanceLabels?: boolean;
  hideDeviceMarks?: boolean;
  /** Replaces the view's category override map; pass {} to clear all overrides. */
  categoryOverrides?: Readonly<Record<string, CategoryOverrideSpec>>;
  cropPolygon?: readonly PlanPoint[] | null;
}
export type ViewTemplateLockKey = "view_range" | "category_overrides" | "detail_level" | "visual_style" | "discipline" | "annotations" | "pack_props";
export interface ViewTemplateSpec {
  id?: string; name: string; description?: string;
  viewTypes?: readonly ("floor_plan" | "ceiling_plan" | "section" | "elevation" | "three_d" | "detail" | "schedule")[];
  locks: readonly ViewTemplateLockKey[];
  discipline?: string; browserGroup?: string; scale?: number; cutHeight?: Measure;
  viewTop?: Measure; viewTopRef?: "associated_level" | "level_above" | "unlimited";
  viewBottom?: Measure; viewDepth?: Measure;
  detailLevel?: "coarse" | "medium" | "fine";
  visualStyle?: "wireframe" | "hidden_line" | "shaded" | "shaded_edges";
  showLineCodes?: boolean; offsetStackedRuns?: boolean;
  showReferenceDisciplines?: readonly string[]; symbolScale?: number;
  hide?: string[]; showClearanceLabels?: boolean; hideDeviceMarks?: boolean;
  categoryOverrides?: Readonly<Record<string, CategoryOverrideSpec>>;
  packProps?: Readonly<Record<string, unknown>>;
  sourceLibraryId?: string;
}
export interface VerticalViewSpec {
  name: string; from: PlanPoint; to: PlanPoint; direction?: 1 | -1; depth?: Measure;
  crop?: { from: PlanPoint; to: PlanPoint };
  headExt?: Measure; tailExt?: Measure; splitGap?: boolean;
  levelLeftExtMm?: number; levelRightExtMm?: number;
  showInDisciplines?: readonly string[];
  level?: string; discipline?: string; scale?: number; hide?: string[]; id?: string;
}
export interface EnlargedPlanSpec { parent: string; name: string; from?: PlanPoint; to?: PlanPoint; polygon?: readonly PlanPoint[]; showLabel?: boolean; scale?: number; label?: string; head?: PlanPoint; discipline?: string; cutHeight?: Measure; id?: string; calloutId?: string }
export interface CalloutRefSpec { view: string; target: string; from?: PlanPoint; to?: PlanPoint; polygon?: readonly PlanPoint[]; showLabel?: boolean; head?: PlanPoint; label?: string; id?: string }
export interface Point3Spec { readonly x: Measure; readonly y: Measure; readonly z: Measure }
export type LookFrom3d = "south_west" | "south_east" | "north_west" | "north_east" | "south" | "north" | "east" | "west" | "top";
export interface Camera3dSpec {
  lookFrom?: LookFrom3d; eye?: Point3Spec; target?: Point3Spec; up?: { x: number; y: number; z: number };
  fovDeg?: number; orthoHeight?: Measure; projection?: "perspective" | "orthographic";
}
export interface View3dSpec extends Camera3dSpec {
  name: string; fitElements?: readonly string[]; fitRegion?: { min: Point3Spec; max: Point3Spec };
  cropBox?: { center: Point3Spec; halfSize: Point3Spec; rotationDeg?: number };
  cropView?: boolean; showCropBox?: boolean; id?: string;
}
export type LuminaireEmergencyMode = "none" | "battery_pack" | "generator_circuit" | "inverter";
export type PhotometricOverlayMode = "off" | "normal" | "egress";
export type PhotometricsCalculationMode = "simplified" | "detailed" | "surfaces";
export type RadiosityMethod = "patch_radiosity" | "cavity";
export type DaylightSkyModel = "cie_overcast" | "cie_clear" | "cie_intermediate";
export interface DaylightSpec {
  enabled?: boolean; skyModel?: DaylightSkyModel; outdoorHorizontalFc?: number;
  sunAzimuthDeg?: number; sunElevationDeg?: number; directSunNormalFc?: number; includeElectric?: boolean;
}
export interface LuminaireIesSpec {
  profile?: string; iesText?: string; saveAsProfile?: string;
  emergencyMode?: LuminaireEmergencyMode; emergencyLumens?: number; emergencyBallastFactor?: number;
  egressFixture?: boolean; lld?: number; ldd?: number; llf?: number; tiltDeg?: number;
}
export interface PhotometricsRunSpec {
  level?: string; spaceIds?: readonly string[]; gridSpacing?: Measure | number; workplaneHeight?: Measure | number;
  calculationMode?: PhotometricsCalculationMode; useMaterialReflectances?: boolean;
  includeFurnitureOcclusion?: boolean; includeTaskSurfaces?: boolean;
  interReflectance?: boolean; radiosityMethod?: RadiosityMethod; daylight?: DaylightSpec;
  reflectances?: { ceiling?: number; wall?: number; floor?: number };
}
export interface DaylightAnalysisSpec extends Omit<PhotometricsRunSpec, "daylight"> {
  skyModel?: DaylightSkyModel; outdoorHorizontalFc?: number; sunAzimuthDeg?: number;
  sunElevationDeg?: number; directSunNormalFc?: number; includeElectric?: boolean;
}
export interface RadianceExportSpec {
  skyModel?: DaylightSkyModel; sunAzimuthDeg?: number; sunElevationDeg?: number;
  includeLuminaires?: boolean; gridSpacing?: Measure | number; workplaneHeight?: Measure | number;
}
export interface EgressLightingCheckSpec {
  level?: string; gridSpacing?: Measure | number; workplaneHeight?: Measure | number;
  calculationMode?: PhotometricsCalculationMode; includeFurnitureOcclusion?: boolean;
  interReflectance?: boolean; battery90MinDerate?: number;
  egressPaths?: readonly { id: string; name: string; levelId?: string; levelName?: string; outline?: readonly { x: Measure | number; y: Measure | number }[]; polyline?: readonly { x: Measure | number; y: Measure | number }[]; widthFt?: number }[];
  explicitOnly?: boolean;
}
export interface PhotometricOverlaySpec {
  mode: PhotometricOverlayMode; showContours?: boolean; showGridValues?: boolean; showFailingHighlights?: boolean;
  gridSpacing?: Measure | number; workplaneHeight?: Measure | number; contourLevels?: readonly number[];
}
export type SymbolPrimitive = NonNullable<PartTypeDefinition["symbol"]>[number];
export type CeilingGridSpec =
  | { readonly preset: "2x4" | "2x2"; readonly origin?: PlanPoint; readonly rotationDeg?: number }
  | { readonly preset?: undefined; readonly spacingX: Measure; readonly spacingY: Measure; readonly origin?: PlanPoint; readonly rotationDeg?: number };
export interface SiteLocationSpec {
  readonly latitudeDeg: number; readonly longitudeDeg: number; readonly elevation?: Measure;
  readonly timeZoneOffsetHours?: number; readonly label?: string;
}
export interface SiteClimateRef {
  readonly climateZone?: string; readonly weatherAssetRef?: string; readonly stationId?: string;
  readonly stationName?: string; readonly source?: string;
}
export interface SiteDesignConditionSpec {
  readonly id: string; readonly label: string; readonly season: "summer" | "winter" | (string & {});
  readonly dryBulb: Measure | number; readonly wetBulb?: Measure | number; readonly dailyRange?: Measure | number;
  readonly month?: number; readonly day?: number; readonly windSpeed?: Measure | number;
  readonly windDirectionDeg?: number; readonly skyClearness?: number;
}
export interface SetSiteLocationSpec {
  readonly location?: SiteLocationSpec | null; readonly climate?: SiteClimateRef | null;
  readonly designConditions?: readonly SiteDesignConditionSpec[] | null;
}
export interface SiteLocationReport {
  readonly trueNorthDeg: number; readonly elevationMm: number; readonly barometricPressurePa: number;
  readonly location?: { readonly latitudeDeg: number; readonly longitudeDeg: number; readonly elevationMm?: number; readonly timeZoneOffsetHours?: number; readonly label?: string };
  readonly climate?: SiteClimateRef;
  readonly designConditions: readonly { readonly id: string; readonly label: string; readonly season: "summer" | "winter" | (string & {}); readonly dryBulbC: number; readonly wetBulbC?: number; readonly dailyRangeC?: number; readonly month?: number; readonly day?: number; readonly windSpeedMPerS?: number; readonly windDirectionDeg?: number; readonly skyClearness?: number }[];
}
export interface WallMountSpec { readonly wall: string; readonly along?: Measure; readonly side?: 1 | -1; readonly toward?: PlanPoint; readonly offset?: Measure }
export interface CalloutBoundarySpec { readonly from?: PlanPoint; readonly to?: PlanPoint; readonly polygon?: readonly PlanPoint[]; readonly head?: PlanPoint; readonly showLabel?: boolean; readonly syncViewCrop?: boolean }
export type TextStyleRole = "part_mark" | "link_label" | "tag" | "dimension" | "note" | "space_label";
export interface CircuitGraphicsSettingsSpec {
  readonly style?: "arcs" | "orthogonal" | "numbers" | "off";
  readonly showCircuits?: boolean; readonly homeRuns?: boolean; readonly switchLegs?: boolean;
  readonly switchLegLabels?: boolean; readonly allCopies?: boolean;
  readonly hashMarks?: "off" | "hots_neutral" | "hots_neutral_ground";
  readonly hashMarksOn?: "home_runs" | "home_runs_and_switch_legs" | "all_runs";
  readonly typLabelsOnce?: boolean;
}
export interface HomeRunSpec {
  readonly member?: string;
  readonly tipOffset?: { readonly x: Measure; readonly y: Measure };
  readonly bendOffset?: { readonly x: Measure; readonly y: Measure };
  readonly labelOffset?: { readonly x: Measure; readonly y: Measure };
}
export type DiagramHints = NonNullable<NonNullable<NonNullable<Extract<EditCommand, { type: "create_view" }>["props"]>["diagram"]>["hints"]>;
export type ClashType = "hard" | "self" | "soft" | "clearance" | "dedicated_space" | "ceiling" | "placement" | "connectors";
export interface ClashCheckSpec {
  readonly ruleset?: "default" | "coordination" | "documents" | "issue";
  readonly types?: readonly ClashType[];
  readonly minSeverity?: "error" | "warning" | "info";
  readonly scope?: "touched" | "level" | "all";
  readonly level?: string;
  readonly ids?: readonly string[];
  readonly tolerance?: Measure;
  readonly softClearance?: Measure;
  readonly structureClearance?: Measure;
  readonly maxFindings?: number;
  readonly skipRules?: readonly string[];
}
export interface ClashReport {
  readonly scope: "touched" | "level" | "all";
  readonly detail: "summary" | "compact" | "full";
  readonly total: number;
  readonly shown: number;
  readonly by_severity: { readonly error: number; readonly warning: number; readonly info: number };
  readonly by_rule: Readonly<Record<string, number>>;
  readonly findings?: readonly unknown[];
}
export type DetailLineStyleId = "thin" | "medium" | "wide" | "heavy" | "hidden" | "overhead" | "dashed" | "match" | "center" | "phantom" | "dotted";
export type LineWeight2D = "thin" | "medium" | "wide" | "heavy";
export type LinePattern2D = "solid" | "dashed" | "hidden" | "center" | "phantom" | "dotted";
export type DraftingCategory = "detail_lines" | "detail_regions" | "detail_components" | "insulation" | "centerlines" | "hidden_lines" | "reference";
export type HatchPattern = "solid" | "diagonal" | "diagonal_reverse" | "crosshatch" | "horizontal" | "vertical" | "dots" | "concrete" | "earth" | "insulation_rigid" | "masonry" | "steel_section" | "gravel" | "sand" | "gypsum" | "wood_grain" | "metal_deck" | "roofing_membrane" | "acoustic";
export type RegionTone = "ink" | "halftone" | "screened";
export type NoteLeaderArrow = "arrow" | "filled_arrow" | "dot" | "filled_dot" | "tick" | "none";
export type NoteAlign = "left" | "center" | "right";
export interface DraftStyleSpec { lineStyle?: DetailLineStyleId; weight?: LineWeight2D; pattern?: LinePattern2D; category?: DraftingCategory; group?: string }
export type DraftRectGeometry = { corner: PlanPoint; opposite: PlanPoint } | { at: PlanPoint; width: Measure; height: Measure };
export interface DetailViewSpec { name: string; scale?: number; discipline?: string; crop?: { from: PlanPoint; to: PlanPoint }; id?: string }
export interface DraftLeaderSpec { to: PlanPoint; elbow?: "auto" | PlanPoint | null; arrow?: NoteLeaderArrow }
export interface DraftNoteSpec {
  view: string; at: PlanPoint; text?: string;
  paragraphs?: readonly { align?: NoteAlign; list?: "bullet" | "number"; runs: readonly { text: string; bold?: boolean; italic?: boolean; underline?: boolean; size?: number }[] }[];
  width?: Measure; textHeight?: Measure; align?: NoteAlign; bold?: boolean; italic?: boolean; underline?: boolean;
  mask?: boolean; textStyleId?: string; leaders?: readonly DraftLeaderSpec[]; id?: string;
}
export interface DraftEditNoteSpec {
  /** The text note's id (what drafting.note returned, or its id in the model). */
  note: string; text?: string; paragraphs?: DraftNoteSpec["paragraphs"];
  textHeight?: Measure; align?: NoteAlign; bold?: boolean; italic?: boolean; underline?: boolean; mask?: boolean;
}
export interface CalloutStackEntry { text: string; to?: PlanPoint | readonly PlanPoint[]; arrow?: NoteLeaderArrow; bold?: boolean; id?: string }
export interface DraftCalloutStackSpec {
  view: string; side: "left" | "right"; x: Measure; topY: Measure;
  width?: Measure; textHeight?: Measure; gap?: Measure; mask?: boolean; arrow?: NoteLeaderArrow;
  notes: readonly CalloutStackEntry[];
}
export type DraftModifyOp =
  | { op: "move"; dx: Measure; dy: Measure; disjoin?: boolean }
  | { op: "copy"; dx: Measure; dy: Measure }
  | { op: "rotate"; center: PlanPoint; angleDeg: number; copy?: boolean }
  | { op: "scale"; center: PlanPoint; factor: number }
  | { op: "mirror"; axisFrom: PlanPoint; axisTo: PlanPoint; copy?: boolean }
  | { op: "linear_array"; dx: Measure; dy: Measure; count: number; group?: boolean }
  | { op: "radial_array"; center: PlanPoint; angleDeg: number; count: number; group?: boolean }
  | { op: "align"; from: PlanPoint; axisFrom: PlanPoint; axisTo: PlanPoint }
  | { op: "offset"; distance: Measure; side: PlanPoint; copy?: boolean }
  | { op: "trim_corner"; keepA: PlanPoint; keepB: PlanPoint }
  | { op: "trim_single"; boundaryId: string; pick: PlanPoint }
  | { op: "trim_multiple"; boundaryId: string; picks: readonly PlanPoint[] }
  | { op: "trim"; boundaryId: string; keep: PlanPoint }
  | { op: "extend"; boundaryId: string; near: PlanPoint }
  | { op: "split"; at: PlanPoint; to?: PlanPoint }
  | { op: "split_gap"; at: PlanPoint; gap: Measure }
  | { op: "fillet"; radius: Measure; near1?: PlanPoint; near2?: PlanPoint }
  | { op: "chamfer"; distanceA: Measure; distanceB?: Measure; near1?: PlanPoint; near2?: PlanPoint }
  | { op: "drag_end"; end: 0 | 1 | "start" | "end"; to: PlanPoint; disjoin?: boolean }
  | { op: "pin" | "unpin" | "delete" }
  | { op: "match_type"; sourceId: string };
export interface DetailAudit {
  readonly ok: boolean; readonly clean: boolean; readonly viewId: string; readonly scale: number;
  readonly itemCount: number; readonly noteCount: number; readonly dimensionCount: number; readonly dimCount: number;
  readonly boundsMm: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } } | null;
  readonly textOverlaps: readonly { readonly aId: string; readonly aText: string; readonly bId: string; readonly bText: string; readonly overlapAreaMm2: number }[];
  readonly lineCrossings: readonly { readonly itemId: string; readonly text: string; readonly crossingCount: number }[];
  readonly clippedItems: readonly string[];
  readonly orphanedDimensions: readonly string[];
  readonly issues: readonly string[];
}
export type MarkupTool = "marker" | "highlighter";
export type MarkupStatus = "open" | "addressed" | "resolved";
export type MarkupSmartShape = "line" | "rect" | "circle";
export type PaperPointInput = { readonly x: number; readonly y: number } | { readonly x: Measure; readonly y: Measure };
export interface ScriptRenderRequest {
  readonly kind: "sheet" | "view";
  readonly targetId: string;
  readonly label: string;
  readonly regionMm?: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } };
  readonly includeMarkups?: boolean;
  readonly includeResolvedMarkups?: boolean;
  readonly monochromeSheet?: boolean;
  readonly highlightIds?: readonly string[];
  readonly dpi?: number;
  readonly maxPx?: number;
}
export interface ScriptExportRequest {
  readonly target: string;
  readonly scope:
    | { readonly kind: "model" }
    | { readonly kind: "level"; readonly levelId: string }
    | { readonly kind: "elements"; readonly ids: readonly string[] };
  readonly label: string;
  readonly fileName?: string;
  readonly detail?: "fine" | "medium" | "coarse";
  readonly centerAtOrigin?: boolean;
  readonly unit?: "m" | "mm" | "in" | "ft";
  readonly upAxis?: "y" | "z";
}
export interface ExportModelSpec {
  readonly format?: string;
  readonly scope?: "model" | { readonly level: string } | { readonly elements: readonly string[] };
  readonly label?: string;
  readonly fileName?: string;
  readonly detail?: "fine" | "medium" | "coarse";
  readonly centerAtOrigin?: boolean;
  readonly unit?: "m" | "mm" | "in" | "ft";
  readonly upAxis?: "y" | "z";
}
export interface SheetMarkupSummary {
  readonly id: string; readonly sheetId: string; readonly sheetNumber: string; readonly sheetTitle: string;
  readonly tool: MarkupTool; readonly color: string; readonly widthMm: number; readonly status: MarkupStatus;
  readonly smartShape?: MarkupSmartShape; readonly author?: string; readonly createdAt?: string; readonly addressedNote?: string; readonly addressedColor?: string; readonly note?: string;
  readonly pointCount: number;
  readonly boundsMm: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } } | null;
  readonly boundsIn: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } } | null;
  readonly viewports: readonly {
    readonly viewportId: string; readonly viewId: string; readonly viewName: string; readonly viewType: string; readonly scale: number; readonly level?: string;
    readonly modelBoundsFt: { readonly min: { readonly xFt: number; readonly yFt: number }; readonly max: { readonly xFt: number; readonly yFt: number } };
    readonly modelPointsFt: readonly { readonly xFt: number; readonly yFt: number }[];
  }[];
}
export interface MarkedSheetSummary {
  readonly sheetId: string; readonly number: string; readonly title: string; readonly paperSize: string;
  readonly openCount: number; readonly addressedCount: number; readonly resolvedCount: number; readonly totalCount: number;
  readonly markupIds: readonly string[];
  readonly boundsMm: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } } | null;
  readonly viewports: readonly { readonly viewportId: string; readonly viewId: string; readonly viewName: string; readonly scale: number }[];
}
export interface RenderSheetMarkupOptions {
  readonly label?: string; readonly focusMarkupIds?: readonly string[]; readonly focusStatus?: MarkupStatus | "all";
  readonly padMm?: number;
  readonly regionMm?: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } };
  readonly regionIn?: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } };
  readonly includeMarkups?: boolean; readonly includeResolvedMarkups?: boolean; readonly monochromeSheet?: boolean;
  readonly highlightIds?: readonly string[]; readonly dpi?: number; readonly maxPx?: number;
}
export interface RenderAllMarkedSheetsOptions {
  readonly status?: MarkupStatus | "all"; readonly mode?: "full" | "crop" | "both"; readonly maxImages?: number;
  readonly padMm?: number; readonly monochromeSheet?: boolean; readonly dpi?: number; readonly maxPx?: number;
}
export interface AddSheetMarkupSpec {
  readonly id?: string; readonly points: readonly PaperPointInput[];
  readonly tool?: MarkupTool; readonly color?: string; readonly widthMm?: number;
  readonly closed?: boolean; readonly smartShape?: MarkupSmartShape;
  readonly status?: MarkupStatus; readonly author?: string; readonly note?: string;
}
export type MarkupRevisionStatus = "proposed" | "accepted" | "dismissed";
/** A change attached to a markup: what it does, and the script or commands that make it. */
export interface MarkupRevisionSpec {
  readonly summary: string; readonly scriptSource?: string; readonly label?: string;
  readonly commands?: readonly Readonly<Record<string, unknown>>[]; readonly params?: Readonly<Record<string, unknown>>;
  readonly targetElementIds?: readonly string[]; readonly proposedBy?: string; readonly proposedAt?: string; readonly appliedAtRevision?: number;
}
export interface AttachMarkupRevisionSpec {
  readonly summary: string; readonly scriptSource?: string; readonly label?: string;
  readonly commands?: readonly Readonly<Record<string, unknown>>[]; readonly params?: Readonly<Record<string, unknown>>;
  readonly targetElementIds?: readonly string[]; readonly proposedBy?: string; readonly proposedAt?: string; readonly appliedAtRevision?: number;
  readonly revisionStatus?: MarkupRevisionStatus;
}
/** at: the point it points to; labelAt: where the text lands (default 24 mm right, 16 mm up). */
export interface CalloutMarkupSpec {
  readonly id?: string; readonly at: PaperPointInput; readonly labelAt?: PaperPointInput; readonly text: string;
  readonly color?: string; readonly widthMm?: number; readonly author?: string; readonly status?: MarkupStatus;
  readonly revision?: MarkupRevisionSpec; readonly revisionStatus?: MarkupRevisionStatus;
}
/** headLengthMm: arrowhead size on paper (default 6 mm). */
export interface ArrowMarkupSpec {
  readonly id?: string; readonly from: PaperPointInput; readonly to: PaperPointInput; readonly headLengthMm?: number; readonly note?: string;
  readonly color?: string; readonly widthMm?: number; readonly author?: string; readonly status?: MarkupStatus;
  readonly revision?: MarkupRevisionSpec; readonly revisionStatus?: MarkupRevisionStatus;
}
/** scallopMm: arc size on paper (default 8 mm). */
export interface CloudMarkupSpec {
  readonly id?: string; readonly min: PaperPointInput; readonly max: PaperPointInput; readonly scallopMm?: number; readonly note?: string;
  readonly color?: string; readonly widthMm?: number; readonly author?: string; readonly status?: MarkupStatus;
  readonly revision?: MarkupRevisionSpec; readonly revisionStatus?: MarkupRevisionStatus;
}
/** Either points, or a band from one point to another. */
export interface HighlightMarkupSpec {
  readonly id?: string; readonly points?: readonly PaperPointInput[]; readonly from?: PaperPointInput; readonly to?: PaperPointInput;
  readonly color?: string; readonly widthMm?: number; readonly opacity?: number; readonly note?: string; readonly author?: string; readonly status?: MarkupStatus;
}
/** radiusMm: pin size on paper (default 4 mm). */
export interface CommentMarkupSpec {
  readonly id?: string; readonly at: PaperPointInput; readonly text: string; readonly radiusMm?: number;
  readonly color?: string; readonly widthMm?: number; readonly author?: string; readonly status?: MarkupStatus;
  readonly revision?: MarkupRevisionSpec; readonly revisionStatus?: MarkupRevisionStatus;
}
/** What routes.legalAngles needs: the run's domain, and its system and size when known. */
export interface RunAngleConstraintsInput {
  readonly domain: Extract<EditCommand, { type: "route_run" }>["domain"]; readonly systemKind?: string; readonly size?: RunSize;
  /** Elbow turns to allow instead (degrees), e.g. [45, 90]. */
  readonly discreteTurnAngles?: readonly number[];
}
/** The plan headings and elbow turns a run may take, in degrees. The step and turn lists are empty when any angle goes. */
export interface LegalRunAngles {
  readonly allowsAnyAngle: boolean; readonly turnAnglesDeg: readonly number[]; readonly planStepsDeg: readonly number[];
  readonly headingsDeg: readonly number[]; readonly maxTurnDeg: number;
}
export type ViewKind = Extract<EditCommand, { type: "create_view" }>["viewType"];
export type ViewCategory = NonNullable<Extract<EditCommand, { type: "set_view_properties" }>["props"]["hiddenCategories"]>[number];
/** How one category draws in a view, as the view stores it. */
export interface ViewCategoryOverride {
  readonly visible?: boolean; readonly halftone?: boolean;
  readonly lineWeights?: { readonly cut?: SystemLineWeight; readonly projection?: SystemLineWeight };
  readonly pattern?: string; readonly colour?: string; readonly planSymbol?: boolean; readonly maskBeneath?: boolean;
  readonly transparency?: number; readonly detailLevel?: DetailLevel; readonly singleLineBelowMm?: number;
}
export interface ViewTemplateSummary {
  readonly id: string; readonly name: string; readonly description: string | null;
  /** Empty: any view type. */
  readonly viewTypes: readonly ViewKind[]; readonly locks: readonly ViewTemplateLockKey[];
  readonly sourceLibraryId: string | null; readonly boundViewIds: readonly string[];
}
/** A view's settings after its view template. null: not set. Heights in mm. */
export interface ViewSettingsReport {
  readonly id: string; readonly name: string; readonly viewType: ViewKind;
  readonly viewTemplateId: string | null; readonly viewTemplateName: string | null; readonly lockedGroups: readonly ViewTemplateLockKey[];
  readonly level: string | null; readonly discipline: string | null; readonly scale: number | null;
  readonly browserGroup: string | null; readonly sortOrder: number | null;
  readonly viewRange: {
    readonly viewTopRef: "associated_level" | "level_above" | "unlimited" | null; readonly viewTopMm: number | null;
    readonly cutHeightMm: number | null; readonly viewBottomMm: number | null; readonly viewDepthMm: number | null;
    readonly effectiveLowMm: number | null; readonly effectiveHighMm: number | null; readonly autoTopDescription: string | null;
  };
  readonly detailLevel: DetailLevel | null; readonly visualStyle: "wireframe" | "hidden_line" | "shaded" | "shaded_edges" | null;
  readonly hiddenCategories: readonly ViewCategory[]; readonly hiddenElementIds: readonly string[];
  readonly categoryOverrides: Readonly<Record<string, ViewCategoryOverride>>;
}
export interface StandardNoteSetSummary {
  readonly id: string; readonly discipline: "electrical" | "mechanical" | "plumbing" | "fire_protection" | "architecture" | "structure";
  readonly title: string; readonly codeBasis: string; readonly noteCount: number; readonly firstNote: string;
}
/** excludeNumbers: 1-based numbers of the set's notes to leave out. */
export interface FormatStandardNoteOptions { readonly title?: string; readonly extraNotes?: readonly string[]; readonly excludeNumbers?: readonly number[] }
/** Options for placing a keynote (Plan Reference Note) tag on an element in a view. */
export interface KeynoteTagSpec {
  readonly id?: string; readonly view: string; readonly element: string; readonly key?: string;
  readonly at: { readonly x: Measure; readonly y: Measure };
  readonly leader?: boolean; readonly elbow?: "auto" | { readonly x: Measure; readonly y: Measure };
  readonly mask?: boolean; readonly textSizeMm?: number;
}
/** Options for placing a live sheet Keynote List (Plan Reference Notes table) onto a sheet. */
export interface KeynoteListOptions {
  readonly id?: string; readonly title?: string; readonly tableId?: string; readonly tableName?: string;
  readonly keynotes: readonly { readonly key: string; readonly text: string; readonly group?: string }[];
  readonly textSize?: Measure;
}
/** A live legend of the model's systems, rise/drop symbols and part symbols. Defaults: every system and part, hairline rows grouped by section, sorted by name, one column, 2 mm text. */
export interface PlaceLegendOptions {
  readonly id?: string; readonly title?: string; readonly discipline?: string;
  readonly includeSystems?: boolean | readonly string[];
  readonly includeRiseDrop?: boolean | readonly ("elbow_up" | "elbow_down" | "tee_up" | "tee_down" | "up_and_down")[];
  readonly riseDropDetail?: "auto" | "single_line" | "double_line";
  readonly includeParts?: boolean; readonly includeCategories?: readonly string[]; readonly excludeCategories?: readonly string[];
  readonly showQuantities?: boolean; readonly groupBy?: "section" | "category" | "system" | "none";
  readonly sortBy?: "name" | "mark" | "category" | "quantity"; readonly showDescriptions?: boolean;
  readonly lineSeparator?: "solid" | "hairline" | "none"; readonly columns?: 1 | 2; readonly monochromeLines?: boolean; readonly textSize?: Measure;
}
/** A detail view linked to an element; refCode reads like "1/P-501", or the view's name before it is on a sheet. */
export interface LinkedDetailRef {
  readonly viewId: string; readonly viewName: string; readonly sheetId: string | null; readonly sheetNumber: string | null;
  readonly detailNumber: string | null; readonly refCode: string; readonly linkKind: "element" | "system";
}
export interface LinkedDetailElementRef { readonly elementId: string; readonly label: string; readonly kind: string; readonly linkKind: "element" | "system" }
/** One item on a sheet and its box, paper mm. */
export interface SheetLayoutItemBox {
  readonly id: string; readonly kind: "viewport" | "legend" | "calc" | "block" | "note"; readonly label: string;
  readonly box: { readonly xMm: number; readonly yMm: number; readonly widthMm: number; readonly heightMm: number };
}
export interface SheetLayoutInspection {
  readonly sheetId: string; readonly sheetNumber: string; readonly paper: { readonly widthMm: number; readonly heightMm: number };
  readonly items: readonly SheetLayoutItemBox[];
  readonly overlaps: readonly { readonly a: string; readonly b: string; readonly overlapAreaMm2: number }[];
  readonly outOfBounds: readonly { readonly id: string; readonly reason: string }[];
}
/** Defaults: id disc-<equipment id>, mark SD-<equipment mark>, a non-fused NEMA 3R/1 switch for ratingA (30 A), 900 mm to the side of the equipment at its height. */
export interface InsertDisconnectSpec {
  readonly disconnectId?: string; readonly mark?: string; readonly typeId?: string; readonly fused?: boolean;
  readonly offset?: { readonly x?: Measure | number; readonly y?: Measure | number }; readonly height?: Measure | number;
  /** The panel that feeds it, when the equipment has no circuit yet, and the breaker positions there. */
  readonly sourceId?: string; readonly positions?: readonly number[];
  readonly ratingA?: number; readonly downstreamLinkId?: string;
}
export interface InsertDisconnectResult {
  readonly disconnectId: string; readonly mark: string; readonly typeId: string; readonly upstreamLinkId: string | null; readonly downstreamLinkId: string;
}
/** outfall: the outfall or sewer manhole's id or mark; omit it to check every outfall. */
export interface OutfallReportOptions { readonly outfall?: string; readonly plumbingEdition?: string; readonly state?: string }
export interface OutfallReportFinding {
  readonly code: string; readonly message: string; readonly selectIds: readonly string[];
  readonly fix?: { readonly label: string; readonly places: string; readonly at: string };
}
/** One fixture branch to an outfall: its flood rim and the invert downstream, mm. */
export interface OutfallBranchAudit {
  readonly headSegmentId: string; readonly fixtureId: string | null; readonly fixtureMark: string | null;
  readonly levelId: string | null; readonly levelName: string | null; readonly floodRimMm: number | null;
  readonly floodRimSource: "fixture_rim" | "part_offset" | "floor"; readonly downstreamInvertMm: number | null;
  readonly protectedByValve: boolean; readonly findings: readonly OutfallReportFinding[];
}
export interface OutfallAuditSummary {
  readonly outfallId: string; readonly label: string; readonly invertMm: number | null; readonly rimMm: number | null;
  readonly backwater: boolean; readonly branches: readonly OutfallBranchAudit[]; readonly findings: readonly OutfallReportFinding[];
}
export interface OutfallReport {
  readonly ok: boolean; readonly outfalls: readonly OutfallAuditSummary[]; readonly totalBranches: number;
  readonly findingCount: number; readonly findings: readonly OutfallReportFinding[]; readonly issues: readonly string[];
}
export interface WaterFlowTestSpec {
  readonly staticPsi: number; readonly residualPsi: number; readonly testGpm: number;
  readonly elevationFt?: number; readonly safetyMarginPsi?: number; readonly testedAt?: string; readonly location?: string;
}
export interface DhwrDesignSpec {
  readonly deltaTF?: number; readonly heatLossBtuPerHrFt?: number; readonly maxVelocityFps?: number; readonly minVelocityFps?: number;
  readonly supplyTempF?: number; readonly returnTempF?: number; readonly pumpGpm?: number; readonly pumpHeadFt?: number;
  readonly bufferTankGal?: number; readonly aquastatLowF?: number; readonly aquastatHighF?: number;
}
export interface PlumbingSystemDesignSpec {
  readonly name?: string; readonly sizingMode?: "check" | "auto" | null;
  readonly demandCurve?: "ashrae_a" | "ashrae_b" | "ashrae_c" | "ashrae_d" | "ipc_e_tank" | "ipc_e_valve" | "firm" | "legacy_fit" | null;
  readonly fuel?: "natural" | "natural_gas" | "propane";
  readonly inletPressure?: Measure | number; readonly inletPressureInWc?: number; readonly inletPressurePsi?: number;
  readonly allowableDrop?: Measure | number; readonly allowableDropInWc?: number; readonly allowableDropPsi?: number;
  readonly gasSizing?: "longest_length" | "longest_run" | "branch_length" | "actual_length";
  readonly gasEquation?: "spitzglass" | "mueller"; readonly specificGravity?: number; readonly heatingValueBtuPerCf?: number;
  readonly staticPressure?: Measure | number; readonly staticPressurePsi?: number; readonly supplyPressurePsi?: number;
  readonly fixedLosses?: Measure | number; readonly fixedLossesPsi?: number;
  readonly minFixturePressure?: Measure | number; readonly minFixturePressurePsi?: number;
  readonly maxVelocityFps?: number; readonly waterTempF?: number; readonly hazenC?: number;
  readonly frictionMethod?: "hazen_williams" | "darcy"; readonly fittingMethod?: "k" | "equivalent_length";
  readonly demandMethod?: "table" | "hunter_formula" | "flow_is_gpm";
  readonly demandTable?: readonly { readonly fu: number; readonly gpm: number }[];
  readonly fixtureTable?: readonly { readonly fixture: string; readonly wsfu?: number; readonly dfu?: number; readonly mbh?: number }[];
  readonly flowTest?: WaterFlowTestSpec; readonly dhwr?: DhwrDesignSpec;
  readonly rainfallInPerHr?: number;
  readonly slopes?: readonly { readonly maxNominalIn: number; readonly inPerFt: number }[];
  readonly fillRatio?: number; readonly manningN?: number;
  readonly capacityTable?: readonly { readonly nominalIn: number; readonly inPerFt?: number; readonly maxDfu: number }[];
  readonly insulation?: { readonly thickness: Measure | number; readonly material?: string; readonly rValue?: number } | null;
}
export interface PlumbingSizeSystemSpec {
  readonly system: string; readonly apply?: boolean; readonly allowSmaller?: boolean; readonly strict?: boolean;
  readonly method?: "longest_length" | "branch_length"; readonly elementId?: string;
  readonly plumbingEdition?: string; readonly fuelGasEdition?: string; readonly state?: string; readonly idPrefix?: string;
}
export interface PlumbingPipeSizeChange {
  readonly segmentId: string; readonly label: string; readonly currentIn: number | null; readonly currentLabel: string | null;
  readonly proposedIn: number; readonly proposedLabel: string; readonly change: "up" | "down" | "same"; readonly applied: boolean;
  readonly zoneId?: string; readonly governs?: string;
}
export interface PlumbingSizeSystemResult {
  readonly ok: boolean; readonly systemId: string; readonly systemName: string; readonly systemKind: string;
  readonly calcId: "plumbing.gas_system" | "plumbing.size_system"; readonly applied: boolean; readonly appliedCount: number;
  readonly changes: readonly PlumbingPipeSizeChange[]; readonly proposals: readonly PlumbingPipeSizeChange[];
  readonly skipped: readonly { readonly segmentId: string; readonly reason: string }[];
  readonly findings: readonly { readonly code?: string; readonly severity: string; readonly message: string; readonly elementId?: string }[];
  readonly issues: readonly { readonly severity: string; readonly message: string; readonly elementIds: readonly string[] }[]; readonly summary: string;
  readonly totalMbh?: number; readonly totalLoad?: number; readonly designGpm?: number | null; readonly allowablePsiPer100Ft?: number | null;
  readonly zones?: readonly unknown[]; readonly reason?: string; readonly raw: unknown;
}
export interface PlumbingCodeRulesSpec {
  readonly codeBasis?: string;
  readonly reset?: boolean;
  readonly cleanouts?: {
    readonly maxSpacingFt?: number; readonly maxSpacingSmallDrainFt?: number;
    readonly spacingBySize?: readonly { readonly maxNominalIn: number; readonly spacingFt: number }[];
    readonly maxDirectionChangeDeg?: number; readonly requireAtStackBase?: boolean; readonly requireAtBuildingExit?: boolean;
    readonly existingClearanceFt?: number;
  };
  readonly venting?: {
    readonly wetVentMaxDfuBySizeIn?: Readonly<Record<string, number>>;
    readonly circuitVentMaxFixtures?: number; readonly circuitVentMinSizeIn?: number; readonly circuitVentRequireReliefVent?: boolean;
    readonly islandVentProhibitWaterCloset?: boolean; readonly islandVentRequireReturnVent?: boolean; readonly islandVentRequireCleanout?: boolean;
    readonly stackVentMaxStories?: number; readonly stackVentMaxDfu?: number;
  };
  readonly water?: {
    readonly maxColdVelocityFps?: number; readonly maxHotVelocityFps?: number; readonly maxDhwrVelocityFps?: number;
    readonly maxStaticPressurePsi?: number;
  };
  readonly drainage?: {
    readonly minSlopes?: readonly { readonly maxNominalIn: number; readonly inPerFt: number }[];
    readonly vtrIntakeHorizClearanceFt?: number; readonly vtrIntakeVertClearanceFt?: number;
  };
}
export interface PlumbingCodeRulesResolved {
  readonly codeBasis: string; readonly configured: boolean;
  readonly cleanouts: {
    readonly maxSpacingFt: number; readonly maxSpacingSmallDrainFt: number;
    readonly spacingBySize: readonly { readonly maxNominalIn: number; readonly spacingFt: number }[];
    readonly maxDirectionChangeDeg: number; readonly requireAtStackBase: boolean; readonly requireAtBuildingExit: boolean;
    readonly existingClearanceFt: number;
  };
  readonly venting: {
    readonly wetVentMaxDfuBySizeIn: Readonly<Record<string, number>>;
    readonly circuitVentMaxFixtures: number; readonly circuitVentMinSizeIn: number; readonly circuitVentRequireReliefVent: boolean;
    readonly islandVentProhibitWaterCloset: boolean; readonly islandVentRequireReturnVent: boolean; readonly islandVentRequireCleanout: boolean;
    readonly stackVentMaxStories: number; readonly stackVentMaxDfu: number | null;
  };
  readonly water: {
    readonly maxColdVelocityFps: number; readonly maxHotVelocityFps: number; readonly maxDhwrVelocityFps: number;
    readonly maxStaticPressurePsi: number;
  };
  readonly drainage: {
    readonly minSlopes: readonly { readonly maxNominalIn: number; readonly inPerFt: number }[];
    readonly vtrIntakeHorizClearanceFt: number; readonly vtrIntakeVertClearanceFt: number;
  };
}
export type PlumbingAccessoryKind = "gas_regulator" | "regulator" | "gas_shutoff" | "gas_cock" | "drip_leg" | "sediment_trap" | "gas_union" | "ball_valve" | "shutoff_valve" | "gate_valve" | "check_valve" | "balancing_valve" | "prv" | "pressure_reducing_valve" | "cleanout" | "cleanout_tee" | "cleanout_wye" | "test_tee" | "p_trap" | "union" | "coupling" | "backflow" | "rpz" | "dcva" | "pvb";
export interface GasRegulatorParams {
  readonly role?: "line" | "service" | "appliance"; readonly outletInWc?: number; readonly outletPsi?: number; readonly outletPressure?: Measure;
  readonly dropInWc?: number; readonly dropPsi?: number; readonly allowableDrop?: Measure;
  readonly vent?: "vent_limiter" | "vent_to_outdoors" | "none"; readonly capacityMbh?: number;
}
export interface PlacePlumbingAccessorySpec {
  readonly segment: string; readonly kind?: PlumbingAccessoryKind; readonly family?: string; readonly partTypeId?: string;
  readonly at?: Measure | number; readonly fromEnd?: Measure | number; readonly fraction?: number;
  readonly regulator?: GasRegulatorParams; readonly nippleLength?: Measure | number;
  readonly params?: Readonly<Record<string, number | string>>; readonly mark?: string; readonly flip?: boolean; readonly id?: string;
}
export interface PlacePlumbingAccessoryResult {
  readonly id: string; readonly segmentId: string; readonly atMm: number; readonly mode: "accessory" | "inline_part";
  readonly family?: string; readonly partTypeId?: string;
}
export interface ProposeCleanoutsSpec {
  readonly segments?: readonly string[]; readonly system?: string; readonly spacing?: Measure | number;
  readonly apply?: boolean; readonly idPrefix?: string;
}
export interface ProposeCleanoutsResult {
  readonly ghosts: readonly GhostPlacement[];
  readonly spots: readonly { readonly key: string; readonly segmentId: string; readonly atMm: number; readonly spot: string; readonly typeId: string; readonly reason: string }[];
  readonly summary: string; readonly passes: boolean; readonly notes: readonly string[]; readonly applied: boolean; readonly placedIds: readonly string[];
}
export type ManageStackSpec =
  | { readonly action: "name" | "create"; readonly stacks: readonly { readonly stackId?: string; readonly pipeId: string; readonly number?: string; readonly name?: string; readonly systemCode?: string; readonly serves?: string }[] }
  | { readonly action: "name" | "create"; readonly stackId?: string; readonly pipeId: string; readonly number?: string; readonly name?: string; readonly systemCode?: string; readonly serves?: string }
  | { readonly action: "edit" | "assign"; readonly stackId: string; readonly number?: string; readonly name?: string | null; readonly systemCode?: string | null; readonly serves?: string | null; readonly pipeId?: string }
  | { readonly action: "delete" | "remove"; readonly stackIds: string | readonly string[] }
  | { readonly action: "checks"; readonly baseClearanceDiameters: number | null }
  | { readonly action: "list" };
export interface ManageStackResult {
  readonly action: string; readonly stackIds?: readonly string[]; readonly stacks?: readonly unknown[]; readonly baseClearanceDiameters?: number | null;
}
export interface SetInsulationScheduleSpec {
  readonly rows: readonly { readonly systemKinds: readonly string[]; readonly belowNominal: Measure | number; readonly thickness: Measure | number; readonly material?: string }[];
  readonly source?: string; readonly sizingMode?: "check" | "auto";
  readonly buildingType?: "restaurant" | "hospital" | "nursing_home" | "dormitory" | "hotel" | "motel" | "apartment" | "office" | "school" | "other";
  readonly demandCurve?: "ashrae_a" | "ashrae_b" | "ashrae_c" | "ashrae_d" | "ipc_e_tank" | "ipc_e_valve" | "firm" | "legacy_fit";
  readonly applyToSystems?: boolean | readonly string[];
}
export interface SetInsulationScheduleResult {
  readonly saved: true; readonly rowCount: number; readonly source: string | null;
  readonly appliedSystems: readonly { readonly systemId: string; readonly updatedSegments: number }[];
}
export interface GasReportOptions { readonly method?: "longest_length" | "branch_length"; readonly elementId?: string; readonly fuelGasEdition?: string; readonly state?: string }
export interface GasSystemReport {
  readonly ok: boolean; readonly systemId: string; readonly systemName: string; readonly method: string | null; readonly totalMbh: number | null;
  readonly zones: readonly unknown[]; readonly proposals: readonly PlumbingPipeSizeChange[];
  readonly findings: readonly { readonly code?: string; readonly severity: string; readonly message: string; readonly elementId?: string }[];
  readonly issues: readonly { readonly severity: string; readonly message: string }[];
  readonly values: readonly { readonly key: string; readonly label: string; readonly value: unknown; readonly unit: string | null }[];
  readonly detail: unknown; readonly reason?: string;
}
export interface WaterReportOptions {
  readonly elementId?: string; readonly plumbingEdition?: string; readonly state?: string;
  readonly pressure?: {
    readonly supplyKind?: "design_minimum" | "flow_test"; readonly supplyPsi?: number; readonly meterLossPsi?: number;
    readonly backflowLossPsi?: number; readonly backflowDevice?: string; readonly tapLossPsi?: number; readonly prvLossPsi?: number;
    readonly otherLosses?: readonly { readonly label: string; readonly psi: number }[];
    readonly highestFixtureHeight?: Measure | number; readonly staticHeadPsiPerFt?: number;
    readonly criticalFixture?: string; readonly criticalFixturePsi?: number; readonly developedLength?: Measure | number;
  };
}
export interface WaterSystemReport {
  readonly ok: boolean; readonly systemId: string; readonly systemName: string; readonly totalWsfu: number | null;
  readonly designGpm: number | null; readonly curve: string | null; readonly availablePsi: number | null;
  readonly allowablePsiPer100Ft: number | null; readonly developedLengthFt: number | null;
  readonly criticalFixture: string | null; readonly criticalPressurePsi: number | null; readonly hydraulicsPass: boolean | null;
  readonly proposals: readonly PlumbingPipeSizeChange[];
  readonly findings: readonly { readonly code?: string; readonly severity: string; readonly message: string; readonly elementId?: string }[];
  readonly pressureReport: { readonly ok: boolean; readonly availablePsi: number | null; readonly allowablePsiPer100Ft: number | null; readonly values: readonly unknown[]; readonly issues: readonly { readonly severity: string; readonly message: string }[] } | null;
  readonly issues: readonly { readonly severity: string; readonly message: string; readonly elementIds: readonly string[] }[];
  readonly sizingRaw: unknown; readonly hydraulicsRaw: unknown;
}
export interface CombustionVentBranchSpec {
  readonly connectorId?: string; readonly system?: { readonly id: string; readonly kind?: string; readonly name?: string };
  readonly size?: RunSize; readonly diameter?: Measure; readonly material?: PipeMaterial; readonly domain?: "pipe" | "duct";
  readonly points?: readonly { readonly x: Measure; readonly y: Measure; readonly height?: Measure }[]; readonly height?: Measure;
  readonly termination?: { readonly x: Measure; readonly y: Measure; readonly height?: Measure };
  readonly offset?: { readonly x?: Measure; readonly y?: Measure }; readonly riseStyle?: "vertical" | "45" | "60" | "22.5"; readonly capEnd?: boolean; readonly id?: string;
  /** Open end for equipment without this connector (default: an intake starts beside the equipment, clear of its clearance zones; an exhaust on its top, or beside it toward its termination when a clearance zone covers the top). */
  readonly start?: { readonly x: Measure; readonly y: Measure; readonly height?: Measure };
}
export interface ConnectCombustionVentSpec {
  readonly equipment: string | PlacedPart; readonly level: string; readonly toLevel?: string;
  readonly termination: { readonly x: Measure; readonly y: Measure; readonly height?: Measure };
  readonly exhaust?: CombustionVentBranchSpec; readonly intake?: boolean | CombustionVentBranchSpec;
}
export interface ConnectCombustionVentResult { readonly equipmentId: string; readonly exhaust: RouteHandle; readonly intake?: RouteHandle }
export interface MechanicalSystemDesignSpec {
  readonly name?: string; readonly altitude?: Measure | number; readonly temperatureF?: number; readonly temperatureC?: number;
  readonly material?: "galvanized" | "aluminum" | "stainless" | "flex" | "fiberglass";
  readonly frictionMethod?: "colebrook" | "altshul_tsal";
  /** On the system's ducts already drawn and on new runs (null: none). */
  readonly insulation?: { readonly kind: "wrap" | "liner"; readonly thickness: Measure | number; readonly material?: string; readonly rValue?: number; readonly surface?: "faced" | "spray_coated" } | null;
  /** "keep": the ducts already drawn keep their insulation; only new runs get the insulation. */
  readonly existing?: "apply" | "keep";
  readonly sizing?: { readonly frictionInPer100Ft?: number; readonly maxVelocityFpm?: number; readonly maxAspectRatio?: number } | null;
}
export interface SizeDuctsSpec {
  readonly system?: string; readonly segments?: readonly string[]; readonly cfm?: number; readonly shape?: "rect" | "round";
  readonly systemKind?: string; readonly holdHeight?: Measure | number;
  readonly frictionInPer100Ft?: number; readonly maxVelocityFpm?: number; readonly maxAspectRatio?: number;
  readonly apply?: boolean; readonly strict?: boolean; readonly idPrefix?: string;
}
export interface SizeDuctsResult {
  readonly systemId: string | null; readonly applied: boolean; readonly appliedCount: number;
  readonly segments: readonly { readonly segmentId: string | null; readonly cfm: number; readonly shape: "rect" | "round"; readonly current: RunSize | null; readonly suggested: RunSize; readonly changed: boolean; readonly applied: boolean; readonly velocityFpm: number | null; readonly frictionInPer100Ft: number | null }[];
  readonly skipped: readonly { readonly segmentId: string; readonly reason: string }[];
}
export interface AirBalanceSpec { readonly scope?: "model" | "level" | "zone"; readonly level?: string; readonly zoneId?: string; readonly system?: string }
export interface AirBalanceResult {
  readonly ok: boolean; readonly scope: "model" | "level" | "zone";
  readonly building: { readonly netCfm: number | null; readonly exhaustCfm: number | null; readonly makeupCfm: number | null; readonly outdoorCfm: number | null; readonly state: string | null } | null;
  readonly zones: readonly unknown[]; readonly issues: readonly { readonly severity: string; readonly message: string }[];
  readonly pressure?: { readonly systemId: string; readonly requiredEspInWc: number | null; readonly totalPa: number | null; readonly criticalEnd: string | null; readonly issues: readonly { readonly severity: string; readonly message: string }[] };
  readonly raw: unknown;
}
export type DamperKind = "volume" | "fire" | "smoke" | "fire_smoke" | "backdraft";
export interface PlaceDamperSpec {
  readonly segment: string; readonly kind?: DamperKind; readonly at?: Measure | number; readonly fromEnd?: Measure | number; readonly fraction?: number;
  readonly typeId?: string; readonly mark?: string; readonly flip?: boolean; readonly id?: string;
}
export interface PlaceMechanicalAccessorySpec {
  readonly segment: string; readonly typeId?: string; readonly partType?: PartTypeDefinition; readonly family?: string;
  readonly params?: Readonly<Record<string, number | string>>;
  readonly at?: Measure | number; readonly fromEnd?: Measure | number; readonly fraction?: number;
  readonly mark?: string; readonly flip?: boolean; readonly id?: string;
}
export interface PlaceMechanicalAccessoryResult {
  readonly id: string; readonly segmentId: string; readonly atMm: number; readonly mode: "inline_part" | "accessory";
  readonly typeId?: string; readonly family?: string;
}
export type DiffuserRef = string | PlacedPart | { readonly elementId: string; readonly port?: string; readonly cfm?: number } | { readonly part: PlacedPart; readonly port?: string; readonly cfm?: number };
export interface ConnectDiffusersSpec { readonly from: readonly DiffuserRef[]; readonly into: string; readonly port?: string; readonly id?: string }
export interface ConnectDiffusersResult {
  readonly idPrefix: string; readonly connectedCount: number;
  readonly terminals: readonly { readonly elementId: string; readonly port: string; readonly cfm?: number }[];
}
export type NodeRef = { readonly kind: string; readonly id: string; readonly provider?: string };
export interface InputRef { readonly label?: string; readonly key?: string; readonly value?: number | string | boolean; readonly unit?: string; readonly source?: string }
export interface ProposedEdit { readonly removedIds?: readonly string[]; readonly changedIds?: readonly string[]; readonly after?: Readonly<Record<string, unknown>>; readonly label?: string }
export interface StorybookEntry {
  readonly id: string; readonly subjectId: string; readonly key: string; readonly title: string; readonly value: string;
  readonly status: string; readonly decidedBy: string; readonly decidedAt: string; readonly hasPublicNote: boolean;
  readonly publicNote?: string; readonly privateNote?: string; readonly supersedes?: string; readonly supersededBy?: string;
}
export interface StorybookIndex {
  readonly strictProvenance: boolean; readonly activeCount: number; readonly supersededCount: number;
  readonly total: number; readonly returned: number; readonly more: number; readonly entries: readonly StorybookEntry[];
}
export interface DecisionImpactSummary {
  readonly kind: "determination" | "rule" | "requirement_state"; readonly id: string; readonly subjectId: string;
  readonly key: string; readonly title: string; readonly status: string; readonly publicNote?: string; readonly privateNote?: string;
}
export interface ScriptDetailImpact {
  readonly viewId: string; readonly viewName: string; readonly matchedElementIds: readonly string[];
  readonly matchedSystemIds: readonly string[]; readonly deletedElementIds: readonly string[]; readonly notice: string;
}
export interface GraphEdge { readonly from: NodeRef; readonly to: NodeRef; readonly kind: string; readonly cause: string }
export interface RankedItem { readonly node: NodeRef; readonly label: string; readonly cause: string; readonly weight: number; readonly edges?: readonly GraphEdge[] }
export interface RankedAnswer { readonly items: readonly RankedItem[]; readonly more: number; readonly empty?: string }
export interface QuantityDelta { readonly measure: string; readonly group: string; readonly delta: number; readonly unit: string; readonly label: string }
export interface DependsOnAnswer extends RankedAnswer { readonly quantityDeltas: readonly QuantityDelta[] }
export interface RecordDecisionInput {
  readonly determinationId?: string;
  readonly subject: { readonly kind: "space" | "zone" | "element" | "model"; readonly id?: string };
  readonly key: string; readonly value: number | string | boolean; readonly unit?: string; readonly title?: string;
  readonly inputs?: readonly InputRef[]; readonly reasoning: string; readonly publicNote?: string; readonly privateNote?: string;
  readonly decidedBy: string; readonly decidedAt?: string; readonly edition?: string;
  readonly confidence?: "high" | "medium" | "low"; readonly status?: "draft" | "recorded";
}
export interface SupersedeDecisionInput {
  readonly determinationId: string; readonly newDeterminationId?: string; readonly value: number | string | boolean;
  readonly unit?: string; readonly title?: string; readonly inputs?: readonly InputRef[]; readonly reasoning: string;
  readonly publicNote?: string; readonly privateNote?: string; readonly decidedBy: string; readonly decidedAt?: string;
  readonly edition?: string; readonly confidence?: "high" | "medium" | "low";
}
export interface DecisionQueryFilter {
  readonly elementIds?: readonly string[]; readonly subjectId?: string; readonly key?: string;
  readonly includeModelWide?: boolean; readonly includePrivateNotes?: boolean; readonly limit?: number;
}
export interface ScriptWhyResult { readonly target: NodeRef; readonly requirements: RankedAnswer; readonly storybook: readonly StorybookEntry[] }
export interface ScriptDependsOnResult {
  readonly targetIds: readonly string[]; readonly requirements: DependsOnAnswer;
  readonly decisions: readonly DecisionImpactSummary[]; readonly detailImpacts: readonly ScriptDetailImpact[];
  readonly serviceLinks: readonly string[];
}
export interface PlaceCalcBlockOptions {
  readonly id?: string; readonly subjectId?: string; readonly title?: string; readonly caption?: string;
  readonly useBuiltinFallback?: boolean; readonly options?: Readonly<Record<string, unknown>>; readonly textSize?: Measure;
}
export interface SlopeRatioFormatOptions { readonly decimals?: number; readonly separator?: string; readonly suffix?: string }
export interface BearingDmsFormatOptions { readonly secondsDecimals?: number; readonly compact?: boolean }
export interface SiteCrsBenchmarkSpec {
  readonly id: string; readonly name: string; readonly elevation: Measure;
  readonly easting?: Measure; readonly northing?: Measure; readonly description?: string;
}
export interface SiteCrsSpec {
  readonly crsCode?: string; readonly crsLabel?: string;
  readonly horizontalDatum?: string; readonly verticalDatum?: string;
  readonly linearUnit?: "m" | "ft" | "ftUS"; readonly gridScaleFactor?: number;
  readonly benchmarks?: readonly SiteCrsBenchmarkSpec[];
}
export interface ReflexVertex {
  readonly index: number;
  readonly point: { readonly x: number; readonly y: number };
  readonly interiorAngleDeg: number;
}
export interface ParsedThermalValue {
  readonly kind: "u_value" | "r_value" | "shgc";
  readonly source: "numeric" | "legacy_text" | "unparseable_text" | "missing";
  readonly parsedNumericSi?: number;
  readonly originalText?: string;
  readonly needsUpgrade: boolean;
  readonly detectedUnit?: string;
}
export interface SpaceVerticalBounds {
  readonly baseElevationMm: number;
  readonly topElevationMm: number;
  readonly heightMm: number;
  readonly source: "ceiling_height" | "slab_to_slab" | "roof_surface" | "ceiling_surface" | "level_to_level" | "wall_height" | "default";
  readonly hasRoofAbove: boolean;
  readonly roofElementId?: string;
  readonly ceilingElementId?: string;
  readonly isAmbiguousDefault: boolean;
}
export interface AnalyticalSubSurface {
  readonly id: string;
  readonly elementId: string;
  readonly hostSurfaceId: string;
  readonly openingType: string;
  readonly role: "fill" | "open";
  readonly verticesMm: readonly (readonly [number, number, number])[];
  readonly normal: readonly [number, number, number];
  readonly grossAreaM2: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly sillMm: number;
  readonly alongStartMm: number;
  readonly alongEndMm: number;
  readonly withinHostBounds: boolean;
  readonly overlapsSiblingIds: readonly string[];
  readonly uValue: ParsedThermalValue;
  readonly shgc: ParsedThermalValue;
}
export interface AnalyticalSurface {
  readonly id: string;
  readonly spaceId?: string;
  readonly category: "exterior_wall" | "interior_wall" | "air_wall" | "floor_ground" | "floor_interior" | "floor_exterior" | "roof" | "ceiling" | "shading";
  readonly adjacency: { readonly kind: "outside" } | { readonly kind: "ground" } | { readonly kind: "adiabatic" } | { readonly kind: "surface"; readonly adjacentSpaceId: string };
  readonly verticesMm: readonly (readonly [number, number, number])[];
  readonly normal: readonly [number, number, number];
  readonly grossAreaM2: number;
  readonly netAreaM2: number;
  readonly tiltDeg: number;
  readonly azimuthDeg: number;
  readonly sourceElementId?: string;
  readonly materialLayerSetId?: string;
  readonly assemblyThermal?: AssemblyThermalSummary;
  readonly uValue?: ParsedThermalValue;
  readonly rValue?: ParsedThermalValue;
  readonly subSurfaces: readonly AnalyticalSubSurface[];
}
export interface SpaceAnalyticalBoundaries {
  readonly spaceId: string;
  readonly spaceNumber: string;
  readonly spaceName: string;
  readonly levelId?: string;
  readonly verticalBounds: SpaceVerticalBounds;
  readonly surfaces: readonly AnalyticalSurface[];
  readonly closureFluxM2: number;
  readonly watertight: boolean;
  readonly volumeM3: number;
  readonly floorAreaM2: number;
  readonly exteriorWallGrossAreaM2: number;
  readonly exteriorWallNetAreaM2: number;
  readonly windowAreaM2: number;
  readonly wwr: number;
  readonly isConvex: boolean;
  readonly reflexVertices: readonly ReflexVertex[];
}
export interface BuildingSpaceBoundariesReport {
  readonly spaces: readonly SpaceAnalyticalBoundaries[];
  readonly shadingSurfaces: readonly AnalyticalSurface[];
  readonly totals: {
    readonly spaceCount: number;
    readonly floorAreaM2: number;
    readonly volumeM3: number;
    readonly exteriorWallGrossAreaM2: number;
    readonly exteriorWallNetAreaM2: number;
    readonly windowAreaM2: number;
    readonly wwr: number;
    readonly watertightCount: number;
    readonly nonConvexCount: number;
  };
}
export interface EnvelopeAuditReport {
  readonly totals: BuildingSpaceBoundariesReport["totals"] & { readonly shadingSurfaceCount: number };
  readonly nonConvexSpaces: readonly { readonly spaceId: string; readonly spaceNumber: string; readonly spaceName: string; readonly reflexVertices: readonly ReflexVertex[] }[];
  readonly unclosedSpaces: readonly { readonly spaceId: string; readonly spaceNumber: string; readonly spaceName: string; readonly reason: "no_outline" | "open_boundary" }[];
  readonly ambiguousHeightSpaces: readonly { readonly spaceId: string; readonly spaceNumber: string; readonly spaceName: string; readonly fallbackHeightMm: number }[];
  readonly legacyThermalValues: readonly { readonly elementId: string; readonly surfaceCategory: string; readonly field: "uValue" | "rValue" | "shgc"; readonly originalText: string; readonly parsedNumericSi?: number }[];
  readonly openingGeometryIssues: readonly { readonly elementId: string; readonly hostSurfaceId: string; readonly withinHostBounds: boolean; readonly overlapsSiblingIds: readonly string[] }[];
}
export interface SiteCrs {
  readonly crsCode?: string; readonly crsLabel?: string;
  readonly horizontalDatum?: string; readonly verticalDatum?: string;
  readonly linearUnit?: "m" | "ft" | "ftUS"; readonly gridScaleFactor?: number;
  readonly benchmarks?: readonly {
    readonly id: string; readonly name: string; readonly elevationMm: number;
    readonly eastingMm?: number; readonly northingMm?: number; readonly description?: string;
  }[];
}
export interface SurfaceElevationSpec { readonly x: Measure; readonly y: Measure; readonly surfaceId?: string }
export interface SurfaceSample {
  readonly elevationMm: number; readonly surfaceId: string;
  readonly slope?: { readonly dx: number; readonly dy: number; readonly grade: number; readonly aspectDeg: number };
}
export interface PsychrometricAirInput {
  readonly dryBulb?: Measure | number;
  readonly relativeHumidity?: number;
  readonly wetBulb?: Measure | number;
  readonly dewPoint?: Measure | number;
  readonly humidityRatio?: Measure | number;
  readonly enthalpy?: Measure | number;
}
export interface PsychrometricPressureInput {
  readonly barometricPressure?: Measure | number;
  readonly elevation?: Measure | number;
}
export type PsychrometricsSpec =
  | (PsychrometricAirInput & PsychrometricPressureInput & { readonly op: "state" })
  | (PsychrometricPressureInput & { readonly op: "siteCondition"; readonly idOrBasis: string })
  | (PsychrometricPressureInput & { readonly op: "mix"; readonly streams: readonly (PsychrometricAirInput & { readonly label?: string; readonly airflow: Measure | number })[] })
  | (PsychrometricPressureInput & { readonly op: "coil"; readonly entering: PsychrometricAirInput; readonly leaving: PsychrometricAirInput; readonly airflow: Measure | number })
  | (PsychrometricPressureInput & { readonly op: "erv"; readonly outdoor: PsychrometricAirInput; readonly exhaust: PsychrometricAirInput; readonly airflow: Measure | number; readonly sensibleEffectiveness: number; readonly latentEffectiveness?: number });
export interface PsychrometricsResult {
  readonly ok: boolean;
  readonly op: PsychrometricsSpec["op"];
  readonly values: Readonly<Record<string, string | number | boolean | null>>;
  readonly detail: unknown;
  readonly issues: readonly { readonly severity: string; readonly message: string }[];
  readonly raw: unknown;
}
export interface MultiZoneVentilationZoneSpec {
  readonly zoneId: string;
  readonly name: string;
  readonly voz: Measure | number;
  readonly primaryAirflow: Measure | number;
  readonly dischargeAirflow?: Measure | number;
  readonly ez?: number;
  readonly primaryAirFractionEp?: number;
  readonly localRecirculationEr?: number;
  readonly rpPzCfm?: number;
  readonly raAzCfm?: number;
}
export interface VentilationMultiZoneSpec {
  readonly unitId?: string;
  readonly systemLabel?: string;
  readonly standard?: "ashrae_62_1" | "imc";
  readonly method?: "simplified" | "appendix_a";
  readonly occupantDiversityD?: number;
  readonly systemPrimaryAirflow?: Measure | number;
  readonly unitOutdoorAir?: Measure | number | null;
  readonly unitMinOutdoorAir?: Measure | number | null;
  readonly unitExhaust?: Measure | number | null;
  readonly zones?: readonly MultiZoneVentilationZoneSpec[];
}
export interface VentilationMultiZoneResult {
  readonly ok: boolean;
  readonly ev: number | null;
  readonly xs: number | null;
  readonly vouCfm: number | null;
  readonly vpsCfm: number | null;
  readonly votCfm: number | null;
  readonly criticalZoneName: string | null;
  readonly unitComparison: string;
  readonly conflicts: readonly string[];
  readonly issues: readonly { readonly severity: string; readonly message: string }[];
  readonly detail: unknown;
  readonly raw: unknown;
}
export interface DesignDayLoadsSpec {
  readonly spaceIds?: readonly string[];
  readonly unitId?: string;
  readonly indoorCoolingF?: number;
  readonly indoorHeatingF?: number;
  readonly indoorRhPct?: number;
  readonly supplyDeltaTF?: number;
  readonly infiltrationAch?: number;
  readonly includeUnconditioned?: boolean;
  readonly apply?: boolean;
}
export interface DesignDayLoadsResult {
  readonly ok: boolean;
  readonly coolingTotalBtuh: number;
  readonly coolingTons: number;
  readonly coolingSensibleBtuh: number;
  readonly coolingLatentBtuh: number;
  readonly heatingTotalBtuh: number;
  readonly supplyCfm: number;
  readonly ft2PerTon: number | null;
  readonly appliedLoadPoints: number;
  readonly spaces: readonly Record<string, unknown>[];
  readonly issues: readonly { readonly severity: string; readonly message: string }[];
  readonly detail: unknown;
  readonly raw: CalcRun;
}
export interface ProfileViewInputSpec {
  readonly id?: string; readonly name: string; readonly discipline?: string;
  readonly horizontalScale: number; readonly verticalScale: number;
  readonly startStation: Measure; readonly endStation: Measure;
  readonly minElevation: Measure; readonly maxElevation: Measure;
  readonly stationMajorStep?: Measure; readonly elevationMajorStep?: Measure;
  readonly stationStyle?: "us_feet" | "metric"; readonly alignmentId?: string;
  readonly series?: readonly {
    readonly id: string; readonly label: string;
    readonly points: readonly { readonly station: Measure; readonly elevation: Measure }[];
    readonly style?: "solid" | "dashed" | "halftone"; readonly pen?: "thin" | "medium" | "wide" | "heavy";
  }[];
  readonly structures?: readonly {
    readonly id: string; readonly label: string; readonly station: Measure;
    readonly top: Measure; readonly bottom: Measure; readonly width?: Measure;
    readonly inverts?: readonly { readonly label: string; readonly elevation: Measure }[];
  }[];
  readonly runs?: readonly {
    readonly id: string; readonly label?: string;
    readonly startStation: Measure; readonly startInvert: Measure;
    readonly endStation: Measure; readonly endInvert: Measure;
    readonly diameter: Measure; readonly slopeLabel?: string;
  }[];
  readonly crossings?: readonly {
    readonly id: string; readonly label: string; readonly station: Measure;
    readonly elevation: Measure; readonly diameter: Measure;
  }[];
  readonly bands?: readonly {
    readonly label: string; readonly values: readonly { readonly station: Measure; readonly text: string }[];
  }[];
}
export type RunResult = { readonly ok: true; readonly run: CalcRun } | { readonly ok: false; readonly reason: string };
export type CivilFeatureLineRole =
  | "building_pad" | "curb_top" | "curb_bottom" | "gutter" | "sidewalk" | "swale"
  | "retaining_wall_top" | "retaining_wall_bottom" | "daylight" | "breakline"
  | "ada_route" | "ada_stall" | "ada_ramp" | "parcel_boundary";
export interface CivilImportLandXmlSpec {
  readonly landXml: string; readonly level?: string;
  readonly roles?: Readonly<Record<string, "existing" | "proposed" | "unassigned">>;
}
export interface CivilFeatureLineVertexSpec {
  readonly x: Measure | number; readonly y: Measure | number;
  readonly elevation?: Measure | number; readonly gradePctFromPrev?: number;
  readonly relativeToSurfaceId?: string; readonly offset?: Measure | number; readonly label?: string;
}
export interface CivilFeatureLineSpec {
  readonly id?: string; readonly name: string; readonly role: CivilFeatureLineRole;
  readonly closed?: boolean; readonly vertices: readonly CivilFeatureLineVertexSpec[];
  readonly site?: string; readonly priority?: number; readonly crossSlopePct?: number;
  readonly parentFeatureLineId?: string; readonly targetSurfaceId?: string; readonly level?: string;
}
export interface CivilGradingSpotSpec {
  readonly id?: string; readonly x: Measure | number; readonly y: Measure | number;
  readonly elevation: Measure | number; readonly priority?: number;
}
export interface CivilBuildGradingSurfaceSpec {
  readonly id?: string; readonly name: string; readonly role?: "existing" | "proposed" | "unassigned";
  readonly linearUnit?: "ft" | "m" | "mm" | "in"; readonly featureLineIds?: readonly string[];
  readonly spotPoints?: readonly CivilGradingSpotSpec[];
  readonly padExclusions?: readonly (readonly { readonly x: Measure | number; readonly y: Measure | number }[])[];
  readonly outerBoundary?: readonly { readonly x: Measure | number; readonly y: Measure | number }[];
  readonly hideBoundaries?: readonly (readonly { readonly x: Measure | number; readonly y: Measure | number }[])[];
  readonly compositeBaseSurfaceId?: string; readonly level?: string;
}
export interface CivilEarthworkSpec {
  readonly existingId: string; readonly proposedId: string;
  readonly topsoilDepth?: Measure | number; readonly cutShrinkFactor?: number; readonly fillSwellFactor?: number;
  readonly strata?: readonly { readonly id?: string; readonly name: string; readonly depth: Measure | number; readonly outline: readonly { readonly x: Measure | number; readonly y: Measure | number }[] }[];
  readonly zones?: readonly { readonly id: string; readonly name: string; readonly phase?: string; readonly outline: readonly { readonly x: Measure | number; readonly y: Measure | number }[] }[];
}
export interface CivilTimeOfConcentrationSpec {
  readonly method: "kirpich" | "tr55"; readonly length?: Measure | number; readonly slopeFtPerFt?: number;
  readonly segments?: readonly Record<string, unknown>[]; readonly minInletTimeMin?: number;
  readonly returnPeriodYr?: number; readonly subareas?: readonly Record<string, unknown>[];
}
export interface CivilStormHydraulicsSpec {
  readonly returnPeriodYr?: number; readonly useIdf?: boolean;
  readonly tailwaterElev?: Measure | number; readonly minFreeboard?: Measure | number;
}
export interface CivilHec22SegmentSpec {
  readonly id?: string; readonly from: string; readonly to: string;
  readonly diameter: Measure | number; readonly flowCfs: number; readonly length: Measure | number;
  readonly invUpper: Measure | number; readonly invLower: Measure | number; readonly manningN?: number;
  readonly rimElev?: Measure | number; readonly deflectionDeg?: number; readonly accessHoleDiam?: Measure | number;
}
export interface CivilHec22Spec {
  readonly segments: readonly CivilHec22SegmentSpec[]; readonly tailwaterElev?: Measure | number;
  readonly benching?: "flat" | "depressed" | "half" | "full"; readonly minFreeboard?: Measure | number;
}
export interface CivilInletCapacitySpec {
  readonly placement: "sag" | "on_grade"; readonly inletType: "grate" | "curb" | "combo";
  readonly flowCfs: number; readonly longitudinalSlope?: number; readonly crossSlope?: number;
  readonly gutterManningN?: number; readonly maxSpread?: Measure | number; readonly cloggingFactor?: number;
  readonly grateWidth?: Measure | number; readonly grateLength?: Measure | number; readonly openAreaFt2?: number;
  readonly perimeter?: Measure | number; readonly curbLength?: Measure | number; readonly curbHeight?: Measure | number;
  readonly head?: Measure | number;
}
export interface CivilDetentionRoutingSpec {
  readonly area: Measure | number; readonly rainfallIn: number; readonly curveNumber: number;
  readonly tcMin: number; readonly dtMin?: number;
  readonly basin: Record<string, unknown>; readonly outlets: readonly Record<string, unknown>[];
}
export interface CivilInletChartBoxSpec {
  readonly x: Measure; readonly y: Measure; readonly width: Measure; readonly height: Measure;
}
export interface CivilInletChartOptions { readonly id?: string; readonly title?: string; readonly curveId?: string; readonly autoZoom?: boolean; readonly maxHeadFt?: number; readonly maxFlowCfs?: number; readonly designHeadFt?: number; readonly designFlowCfs?: number; }
export interface CivilFireFlowSpec {
  readonly areaFt2?: number; readonly area?: Measure | number; readonly constructionType?: string;
  readonly occupancyFactor?: number; readonly sprinklerReductionPct?: number; readonly minimumFloorGpm?: number;
  readonly isSprinklered?: boolean; readonly buildingType?: string;
}
export interface CivilUtilityDemandSpec {
  readonly uses?: readonly { readonly label?: string; readonly useType: string; readonly areaFt2?: number; readonly count?: number; readonly customGpd?: number }[];
  readonly readModelSpaces?: boolean; readonly defaultModelUseType?: string;
  readonly waterPeakDayFactor?: number; readonly waterPeakHourFactor?: number; readonly sanitaryReturnFraction?: number;
}
export interface CivilPressureHydraulicsSpec {
  readonly length: Measure | number; readonly diameter: Measure | number; readonly flowGpm: number;
  readonly material?: string; readonly hazenWilliamsC?: number; readonly inletPressurePsi?: number;
  readonly elevationGain?: Measure | number; readonly fitting?: string; readonly testPressurePsi?: number;
  readonly soilBearingPsf?: number; readonly coverDepth?: Measure | number;
}
export interface CivilSanitaryHydraulicsSpec {
  readonly diameter: Measure | number; readonly slopePct: number; readonly peakFlowGpm?: number;
  readonly peakFlowCfs?: number; readonly material?: string; readonly manningN?: number;
  readonly pipeRole?: "main" | "lateral" | "force_main";
}
export interface CivilSiteUtilitiesSpec { readonly includeStorm?: boolean; readonly minCoverFt?: number; readonly minHorizontalSepFt?: number; readonly minVerticalSepIn?: number; }
export interface CivilImportLandXmlPipeNetworksSpec {
  readonly landXml: string; readonly level?: string; readonly idPrefix?: string;
  readonly includeAlignments?: boolean; readonly systemKindOverride?: string;
}
export interface CivilExportLandXmlSpec {
  readonly linearUnit?: "foot" | "meter"; readonly includeSurfaces?: boolean;
  readonly includeAlignments?: boolean; readonly projectName?: string;
}
`;

function member(e: KitEntry): string {
  return `  /** ${e.summary} */\n  ${e.signature};`;
}

function ctxMembers(entries: readonly KitEntry[]): string {
  const direct: string[] = [];
  const nested = new Map<string, { summary: string; signature: string }[]>();
  const directEntries: { rest: string; entry: KitEntry }[] = [];
  for (const e of entries) {
    const rest = e.name.slice("ctx.".length);
    const dot = rest.indexOf(".");
    if (dot >= 0) {
      const sub = rest.slice(0, dot);
      if (e.signature.startsWith(`${sub}.`)) {
        const list = nested.get(sub) ?? [];
        list.push({ summary: e.summary, signature: e.signature.slice(sub.length + 1) });
        nested.set(sub, list);
        continue;
      }
    }
    directEntries.push({ rest, entry: e });
  }
  for (const { rest, entry } of directEntries) {
    if (nested.has(rest)) continue;
    direct.push(member(entry));
  }
  for (const [sub, items] of nested) {
    const body = items.map((i) => `    /** ${i.summary} */\n    ${i.signature};`).join("\n");
    direct.push(`  readonly ${sub}: {\n${body}\n  };`);
  }
  return direct.join("\n");
}

/** The kit as TypeScript declarations (`declare module "@permitzip/bim-script"`), the commands generated from the kernel's schemas. */
export function kitDeclarations(): string {
  const commands = scriptCommands().map((c) => `  | ${jsonSchemaToTs(jsonSchemaOf(c.schema), "  ")}`);
  const groups = new Map<string, KitEntry[]>();
  const top: KitEntry[] = [];
  for (const e of KIT_ENTRIES) {
    const dot = e.name.indexOf(".");
    if (dot < 0) top.push(e);
    else {
      const ns = e.name.slice(0, dot);
      groups.set(ns, [...(groups.get(ns) ?? []), e]);
    }
  }
  const ctx = groups.get("ctx") ?? [];
  const builder = groups.get("PartBuilder") ?? [];
  const namespaces = [...groups.entries()].filter(([ns]) => ns !== "ctx" && ns !== "PartBuilder");
  return [
    "// Generated by @permitzip/bim-script kitDeclarations(): the kit a MutinyBIM script imports.",
    'declare module "@permitzip/bim-script" {',
    "/** Every single edit `ctx.edit` takes: the kernel's commands and the add-ons' in force. */",
    `export type EditCommand =\n${commands.join("\n")};`,
    KIT_PRELUDE,
    `export interface ScriptContext {\n  readonly kind: "part" | "layout" | "route";\n${ctxMembers(ctx)}\n}`,
    `export interface PartBuilder {\n${builder.map(member).join("\n")}\n}`,
    // Already ambient inside `declare module`: a second `declare` is an error (TS1038).
    ...top.map((e) => `/** ${e.summary} */\nexport ${e.signature};`),
    ...namespaces.map(([ns, entries]) => `export const ${ns}: {\n${entries.map(member).join("\n")}\n};`),
    "}",
    "",
  ].join("\n");
}

/** The reference as plain markdown, for agents and people outside a host app. */
export function referenceMarkdown(): string {
  const out: string[] = [
    "# MutinyBIM script kit reference",
    "",
    "Generated from the kit and the kernel's command schemas. A script imports only `@permitzip/bim-script`, reads only what it declares, and returns edits or part types; nothing lands until a person approves it.",
    "",
    "Workflow: reference → write → check → run (preview) → Approve.",
    "",
    "## Start here: whole example scripts",
    "",
    `Copy one and change it. Each runs as one bim_run_script → check → apply; the files are in \`${KIT_EXAMPLES_PATH}\`.`,
    "",
    ...KIT_EXAMPLES.map((x) => `- **${x.title}** (\`${x.name}\`): ${x.builds}`),
    "",
    "## Recipes",
    "",
  ];
  for (const r of [...KIT_RECIPES, connectorEndTypesRecipe(), systemKindsRecipe()]) out.push(`### ${r.name}`, "", r.summary, "", ...r.steps.map((s, i) => `${i + 1}. ${s}`), "", `Uses: ${r.uses.map((u) => `\`${u}\``).join(", ")}`, "");
  out.push("## Kit functions", "");
  for (const e of KIT_ENTRIES) out.push(`### \`${e.name}\``, "", e.summary, "", "```ts", e.signature, "```", "", "```ts", e.example.trimEnd(), "```", "");
  out.push("## Commands (`ctx.edit`)", "");
  for (const c of scriptCommands()) {
    const f = commandFields(c.type);
    out.push(`### \`${c.type}\`${c.from === "kernel" ? "" : ` (${c.from})`}`, "", ...(f?.fields ?? []).map((l) => `- ${l}`), "");
  }
  return out.join("\n");
}
