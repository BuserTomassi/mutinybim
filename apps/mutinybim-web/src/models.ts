/**
 * The models this app serves. Each model runs in this process behind the
 * same sync protocol the model server speaks (bim-sync's in-memory host:
 * sequencer, hub, branches and versions), opened on first use. After every
 * change the whole model is written to one file: Main and its history, every
 * branch with its own edits, and every saved version. It is read back when
 * the model is next opened, so all of it survives a restart.
 *
 * "Saved" means "in that file". Other people see an edit at once; its author
 * is answered, and pages are told its revision is durable, only when the
 * write holding it has landed. Changes that arrive during a write share the
 * next one.
 *
 * This is the single-machine store. A deployment that outgrows it points the
 * editor at a model server with a Postgres commit store instead.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { canonicalJson, DEFAULT_SETTINGS, executeCommand, isBuildingStoryLevel, modelSetupOf, parseBranchModelId, type ModelState, type Sheet } from "@permitzip/bim-kernel";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { InMemoryBranchHost, type InMemoryHostSnapshot, type SyncHub } from "@permitzip/bim-sync";

/** A model with one level, the same start the tool server gives a new model. */
export function blankModel(modelId: string): ModelState {
  const empty: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = executeCommand(empty, { type: "create_level", levelId: "level-1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(`[mutinybim-web] the blank model couldn't be made: ${made.error.message}`);
  return { ...made.model, revision: 0 as ModelState["revision"] };
}

/** The hosted app's two registered starters, used for both creation and discovery. */
const STARTERS = {
  blank: { label: "A blank model", build: blankModel },
  sample: { label: "The sample building showcase", build: createShowcaseDemoModel },
} as const;

export type StarterKind = keyof typeof STARTERS;
export const DEFAULT_STARTER: StarterKind = "blank";

export function isStarterKind(value: string): value is StarterKind {
  return Object.hasOwn(STARTERS, value);
}

export function starterModel(modelId: string, kind: StarterKind): ModelState {
  if (!isStarterKind(kind)) throw new Error("[mutinybim-web] that model starter is not registered");
  return STARTERS[kind].build(modelId);
}

export interface StarterPreview {
  readonly kind: StarterKind;
  readonly label: string;
  readonly levels: readonly { readonly name: string; readonly datum: boolean }[];
  readonly sheets: readonly { readonly number: string; readonly title: string }[];
  readonly pins: readonly { readonly id: string; readonly version: string }[];
}

const starterPreviews = new Map<StarterKind, StarterPreview | null>();

/** Read each detached built-in fixture once per process. No account, reservation or model volume is touched. */
export function previewOfStarter(kind: StarterKind): StarterPreview | null {
  const cached = starterPreviews.get(kind);
  if (cached !== undefined) return cached;
  try {
    const fixture = starterModel(`starter-preview-${kind}`, kind);
    const elements = Object.values(fixture.elements);
    const preview: StarterPreview = {
      kind, label: STARTERS[kind].label,
      levels: elements.filter((el) => el.kind === "level").sort((a, b) => a.elevationMm - b.elevationMm || a.name.localeCompare(b.name))
        .map((level) => ({ name: level.name, datum: !isBuildingStoryLevel(level) })),
      sheets: elements.filter((el): el is Sheet => el.kind === "sheet" && !el.deleted).sort((a, b) => a.number.localeCompare(b.number) || a.title.localeCompare(b.title))
        .map(({ number, title }) => ({ number, title })),
      pins: modelSetupOf(fixture).pins.map(({ id, version }) => ({ id, version })),
    };
    starterPreviews.set(kind, preview);
    return preview;
  } catch (error) {
    console.error("[mutinybim-web] starter preview could not read its fixture", { kind, error });
    starterPreviews.set(kind, null);
    return null;
  }
}

export function previewsOfStarters(): readonly StarterPreview[] {
  return (Object.keys(STARTERS) as StarterKind[]).map(previewOfStarter).filter((preview) => preview !== null);
}

/** Available in every model on this host. These are not starter-specific model pins. */
export const HOST_STARTER_ADDONS = FIRST_PARTY_ADDONS.map(({ manifest: { id, name, version } }) => ({ id, name, version }));

/** The file's shape. A bare model (the first files this app wrote) still opens, with no branches or history. */
const FILE_FORMAT = "mutinybim-web/model@2";
interface ModelFile {
  readonly format: typeof FILE_FORMAT;
  readonly host: InMemoryHostSnapshot;
}

function isModelFile(value: unknown): value is ModelFile {
  if (typeof value !== "object" || value === null || !("format" in value) || value.format !== FILE_FORMAT || !("host" in value)) return false;
  const host = value.host;
  return typeof host === "object" && host !== null && "main" in host && "registry" in host && "copies" in host && typeof host.main === "object" && host.main !== null && "head" in host.main && isModelState(host.main.head);
}

function isModelState(value: unknown): value is ModelState {
  return typeof value === "object" && value !== null && "modelId" in value && typeof value.modelId === "string" && "elements" in value && typeof value.elements === "object" && "revision" in value && typeof value.revision === "number";
}

export interface ModelSummary {
  readonly revision: number;
  readonly elements: number;
  readonly byKind: Readonly<Record<string, number>>;
  readonly levels: readonly string[];
  readonly connections: number;
}

export function summarize(model: ModelState): ModelSummary {
  const byKind: Record<string, number> = {};
  const levels: string[] = [];
  for (const element of Object.values(model.elements)) {
    byKind[element.kind] = (byKind[element.kind] ?? 0) + 1;
    if (element.kind === "level" && "name" in element && typeof element.name === "string") levels.push(element.name);
  }
  return { revision: model.revision, elements: Object.keys(model.elements).length, byKind, levels, connections: model.connections.length };
}

/** Writes a model's file so that a reader has the old file or the new one, never part of one. */
export type ModelFileWriter = (target: string, data: string) => Promise<void>;

async function writeThenRename(target: string, data: string): Promise<void> {
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, data);
  await rename(temp, target);
}

/** A failed write is tried again after this long, doubling up to the cap. */
const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 5_000;

/** One model's file writes, one at a time. */
class Saver {
  /** Settles when the write under way has ended, either way. */
  private writing: Promise<void> = Promise.resolve();
  /** The write that starts when that one ends. */
  private next: Promise<void> | null = null;
  private stopped: "deleted" | "stopping" | null = null;
  private wake: (() => void) | null = null;

  constructor(
    private readonly modelId: string,
    private readonly write: () => Promise<void>,
  ) {}

  /**
   * Resolves once a write that began after this call has landed, so whatever
   * was in memory at the call is in the file. Calls made while a write is out
   * share the next one. A write that fails is tried again until it lands;
   * this rejects only for a model that was deleted, or when the app is
   * stopping and the write still fails.
   */
  save(): Promise<void> {
    if (this.stopped === "deleted") return Promise.reject(new Error(`[mutinybim-web] model ${this.modelId} was deleted; it is not saved again`));
    if (this.next) return this.next;
    const next = this.writing.then(() => {
      // From here the write reads the model: a later call needs a write of its own.
      this.next = null;
      return this.untilWritten();
    });
    this.next = next;
    this.writing = next.catch(() => {});
    return next;
  }

  private async untilWritten(): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      if (this.stopped === "deleted") throw new Error(`[mutinybim-web] model ${this.modelId} was deleted; it is not saved again`);
      try {
        await this.write();
        return;
      } catch (err) {
        const again = this.stopped === null;
        console.error(`[mutinybim-web] saving a model failed; ${again ? "it stays in memory, nobody is told it is saved, and the write is tried again" : "the app is stopping, so its last changes are not on disk"}`, { modelId: this.modelId, attempt: attempt + 1, err });
        if (!again) throw err;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** attempt));
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = null;
      }
    }
  }

  /** `deleted`: nothing more is written. `stopping`: a write that fails is not tried again. */
  stop(why: "deleted" | "stopping"): void {
    if (this.stopped !== "deleted") this.stopped = why;
    this.wake?.();
  }

  /** Nothing is being written and nothing is waiting to be. */
  async idle(): Promise<void> {
    for (;;) {
      const waiting = this.next;
      if (waiting) await waiting.catch(() => {});
      await this.writing;
      if (!this.next) return;
    }
  }
}

interface Open {
  readonly host: InMemoryBranchHost;
  readonly saver: Saver;
  readonly stopSaving: () => void;
}

export class ModelStore {
  private readonly open = new Map<string, Promise<Open>>();

  constructor(
    private readonly dir: string,
    private readonly onSaved: (modelId: string) => void = () => {},
    private readonly writeFileSafely: ModelFileWriter = writeThenRename,
  ) {}

  private file(modelId: string): string {
    if (!/^[a-z0-9-]{8,64}$/.test(modelId)) throw new Error(`[mutinybim-web] "${modelId}" is not a model id this app made`);
    return path.join(this.dir, `${modelId}.json`);
  }

  /** Writes a new model's first snapshot. */
  async create(modelId: string, kind: StarterKind): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.file(modelId), canonicalJson(starterModel(modelId, kind)), { flag: "wx" });
  }

  private async load(modelId: string): Promise<{ readonly head: ModelState; readonly host: InMemoryHostSnapshot | null }> {
    const raw = await readFile(this.file(modelId), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (isModelFile(parsed)) return { head: parsed.host.main.head, host: parsed.host };
    if (isModelState(parsed)) return { head: parsed, host: null };
    throw new Error(`[mutinybim-web] the saved file for model ${modelId} is not a model`);
  }

  private async persist(modelId: string, host: InMemoryBranchHost): Promise<void> {
    const file: ModelFile = { format: FILE_FORMAT, host: await host.snapshot() };
    await this.writeFileSafely(this.file(modelId), JSON.stringify(file));
    this.onSaved(modelId);
  }

  private async openModel(modelId: string): Promise<Open> {
    const saved = await this.load(modelId);
    const started: { host: InMemoryBranchHost | null } = { host: null };
    const saver = new Saver(modelId, async () => {
      if (started.host) await this.persist(modelId, started.host);
    });
    // An edit is durable, and its author answered, once the write that holds it has landed.
    const host = await InMemoryBranchHost.start(saved.head, {}, null, {}, saved.host ?? undefined, { save: () => saver.save() });
    started.host = host;
    // Branches, copies and saved versions are not edits with a revision to wait on: they are written as soon as they change.
    const stopSaving = host.onChange((what) => {
      if (what === "records") void saver.save().catch(() => {});
    });
    return { host, saver, stopSaving };
  }

  private served(modelId: string): Promise<Open> {
    let opened = this.open.get(modelId);
    if (!opened) {
      opened = this.openModel(modelId);
      this.open.set(modelId, opened);
      opened.catch((err: unknown) => {
        console.error("[mutinybim-web] a model couldn't be opened", { modelId, err });
        this.open.delete(modelId);
      });
    }
    return opened;
  }

  /** The hub for Main or one of its branches (`<model>~<branch>`); null for a branch this process doesn't have. */
  async hubFor(baseModelId: string, requested: string | null): Promise<SyncHub | null> {
    const opened = await this.served(baseModelId);
    if (requested === null || requested === baseModelId) return opened.host.main.hub;
    const branch = await opened.host.open(requested);
    if (branch) return branch.hub;
    return parseBranchModelId(requested) ? null : opened.host.main.hub;
  }

  /** Main, its branches and saved versions for one model, opened if it isn't already. */
  async host(modelId: string): Promise<InMemoryBranchHost> {
    return (await this.served(modelId)).host;
  }

  async head(modelId: string): Promise<ModelState> {
    const opened = this.open.get(modelId);
    if (opened) return (await opened).host.main.sequencer.head();
    return (await this.load(modelId)).head;
  }

  /** Head state for Main or one of its branches (`<model>~<branch>`); null when a requested branch does not exist. */
  async headFor(baseModelId: string, requested: string | null): Promise<ModelState | null> {
    if (requested === null || requested === baseModelId) return this.head(baseModelId);
    const opened = await this.served(baseModelId);
    const branch = await opened.host.open(requested);
    if (branch) return branch.sequencer.head();
    return parseBranchModelId(requested) ? null : opened.host.main.sequencer.head();
  }

  /** Stops serving a deleted model and sets its file aside (renamed, not erased, so a mistake can be undone by hand). */
  async remove(modelId: string): Promise<void> {
    const pending = this.open.get(modelId);
    this.open.delete(modelId);
    if (pending) {
      const opened = await pending;
      opened.stopSaving();
      // A page still connected can no longer save: its edits are refused as not saved, and the file is not written again.
      opened.saver.stop("deleted");
      await opened.saver.idle();
    }
    await rename(this.file(modelId), `${this.file(modelId)}.deleted-${Date.now()}`);
  }

  /** Waits until every open model's changes are in its file (shutdown). A write that fails now is not tried again. */
  async flush(): Promise<void> {
    for (const [modelId, pending] of this.open) {
      const opened = await pending;
      opened.saver.stop("stopping");
      await opened.host.drain().catch((err: unknown) => console.error("[mutinybim-web] a model's last edits could not be saved before stopping", { modelId, err }));
      await opened.saver.idle();
    }
  }
}
