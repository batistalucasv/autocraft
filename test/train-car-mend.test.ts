// The repair of an entry's merge in a red car (src/train/car-mend*.ts): which verdicts start it, that a train that only watches it decides as
// without it, the limits a repair is held to on a real git repo, and that a repair nobody made in time ends as none.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EMPTY_TREE, exec, Git } from "../src/github/git.ts";
import type { Reach } from "../src/train/ask.ts";
import { MEND_LINES, mendCheck } from "../src/train/car-mend-limits.ts";
import { mendJob } from "../src/train/car-mend.ts";
import { mendKey, MEND_MS, NO_REPAIR_IN_TIME } from "../src/train/car-mend-rules.ts";
import { decide } from "../src/train/decide.ts";
import type { Rows } from "../src/train/io.ts";
import type { Action, Answer, Attempt, CarChecked, Commit, Job, Snapshot, Train, Verdict } from "../src/train/types.ts";

const MIN = 60_000, NOW = 1_000 * MIN;
const known = <T>(value: T): Answer<T> => ({ is: "known", value });
const commit = (sha: string): Commit => ({ sha, tree: `tree-${sha}` });
const TIP = "c".repeat(40);
const ERROR = "src/shape.rs: error[E0063]: missing field `depth` in initializer of `Shape`";

type Car = { error?: string; stage?: "build" | "tests"; test?: Attempt["state"]; verdict?: Partial<Verdict> | null; train?: Partial<Train>; jobs?: Job[] };
/** A car of two entries whose build check failed with `error`; its test check runs, or ended as `test` says. Entry 2 is named. */
function snapshot(o: Car = {}): Snapshot {
  const error = o.error ?? ERROR, stage = o.stage ?? "build";
  const failed: Attempt = { n: 1, state: "failed", startedAt: NOW - 9 * MIN, endedAt: NOW - 2 * MIN, failure: known({ stage, tests: [error], complete: stage === "tests" }) };
  const tests: Attempt = o.test === undefined || o.test === "running" ? { n: 1, state: "running", startedAt: NOW - 9 * MIN, endedAt: null, failure: null } : { n: 1, state: o.test, startedAt: NOW - 9 * MIN, endedAt: NOW - MIN, failure: null };
  const verdict: Verdict = { sha: TIP, signature: `build\n${error}`, cause: "entry", entries: [2], confidence: 0.9, reason: "#102 adds the field and #101 builds the struct without it", source: "model", at: NOW - MIN, ...o.verdict };
  const ids = [1, 2];
  return {
    train: { version: 7, format: 1, paused: false, losses: 0, branch: "main", depth: 2, carSize: 25, expected: [{ name: "build", app: "ci", usualMs: 20 * MIN }, { name: "test", app: "ci", usualMs: 60 * MIN }], strict: known(false), dailyLimit: null, ...o.train },
    entries: ids.map((id) => ({ id, pr: 100 + id, sha: `sha${id}`, seq: id, rode: true, admittedAt: NOW - 60 * MIN, approval: { by: "ann", at: NOW - 60 * MIN, how: "merge" }, needsPin: null, state: "riding", carId: "1.1", out: null, cleared: [] })),
    cars: [{ id: "1.1", kind: "train", parent: null, members: ids, tip: commit(TIP), createdAt: NOW - 60 * MIN, replaces: null, on: "main0", sync: null, pin: null, base: commit("main0"), state: "testing", endCause: null }],
    tips: [{ ...commit(TIP), pull: known({ number: 900, state: "open", openedAt: NOW - 60 * MIN, lacked: known("nothing") }), checks: known([{ name: "build", app: "ci", attempts: [failed] }, { name: "test", app: "ci", attempts: [tests] }]), conflict: known(false), behind: known("nothing") }],
    weights: {}, culprits: [], verdicts: o.verdict === null ? [] : [verdict], jobs: o.jobs ?? [], waits: [], told: [], head: known(commit("main0")), rooted: known(true), landedToday: 0, leftovers: [],
    prs: Object.fromEntries(ids.map((id) => [id, known({ at: NOW, state: "open", draft: false, base: "main", head: `sha${id}`, hold: null, changesRequested: null, approval: "stands", newerApproval: null, commitExists: known(true), inDefault: known(false) })])),
  };
}
type Mend = Extract<Job, { kind: "car mend" }>;
const isMend = (act: Action): act is Action & { do: "job"; job: Mend } => act.do === "job" && act.job.kind === "car mend";
const mends = (s: Snapshot) => decide(s, NOW).filter(isMend).map(({ job }) => job);
const watch = (o: Car = {}): Snapshot => snapshot({ ...o, train: { carMend: "watch", ...o.train } });

test("a sure verdict on a compile error asks one repair at once, while the rest of the car's CI runs, and the train decides as without it", () => {
  for (const test of ["running", "success", "failed"] as const) {
    const off = decide(snapshot({ test }), NOW), watched = decide(watch({ test }), NOW);
    const asked = watched.filter(isMend).map(({ job }) => job);
    assert.deepEqual(asked.map(({ key, input }) => ({ key, input })), [{ key: mendKey(2), input: { entry: 2, tip: TIP, on: "main0", signature: `build\n${ERROR}`, reason: "#102 adds the field and #101 builds the struct without it", verdictAt: NOW - MIN } }], test);
    assert.deepEqual(watched.filter((act) => !isMend(act)), off, test);
    assert.ok(!off.some(isMend));
  }
  // The limits of clippy on a function's size and a file that is not formatted are small errors too.
  for (const error of ["src/big.rs: error: this function has too many lines (/100)", "src/shape.rs: not formatted"]) assert.equal(mends(watch({ error })).length, 1, error);
});

test("a failing test, an unsure verdict, an error in no file, a verdict on two entries or on one admitted after it, and a train with the switch off start nothing", () => {
  const cases: [string, Snapshot][] = [
    ["a failing test", watch({ error: "shape::tests::depth", stage: "tests" })],
    ["confidence 0.7", watch({ verdict: { confidence: 0.7 } })],
    ["an error that names no file", watch({ error: "error[E0063]: missing field `depth` in initializer of `Shape`" })],
    ["a log that names no error", watch({ error: "(build)" })],
    ["two entries", watch({ verdict: { entries: [1, 2] } })],
    ["a verdict before the entry", watch({ verdict: { at: NOW - 61 * MIN } })],
    ["no verdict", watch({ verdict: null })],
    ["off", snapshot()],
  ];
  for (const [what, s] of cases) assert.deepEqual(mends(s), [], what);
});

test("an entry is repaired once, whatever its car fails with later", () => {
  const before: Mend = { key: mendKey(2), requestedAt: NOW - 40 * MIN, kind: "car mend", input: { entry: 2, tip: "e".repeat(40), on: "main0", signature: "build\nsrc/a.rs: error: x", reason: "r", verdictAt: NOW - 41 * MIN }, result: { at: NOW - 30 * MIN, errors: [], task: null, mended: false, why: NO_REPAIR_IN_TIME } };
  assert.deepEqual(mends(watch({ jobs: [before] })), []);
  assert.deepEqual(mends(watch({ jobs: [{ ...before, result: null }] })), []);
});

test("what the check of the build pods found starts a repair only where that check decides, and only for lint and format in a named file", () => {
  const found = (one: Partial<CarChecked["failed"][number]>): Job => ({
    key: "car check:1", requestedAt: NOW - 30 * MIN, kind: "car check", input: { sha: TIP, on: "main0" },
    result: { ran: ["fmt", "lint", "tests"], failed: [{ step: "lint", file: "src/big.rs", line: 3, name: "clippy::too_many_lines", text: "error: this function has too many lines", ...one }], task: 1 },
  });
  const of = (one: Partial<CarChecked["failed"][number]>, carCheck: "watch" | "on") => {
    const step = one.step ?? "lint", file = one.file === undefined ? "src/big.rs" : one.file, name = one.name ?? "clippy::too_many_lines";
    const signature = `\n${step}: ${step === "tests" ? name : [file, name].filter(Boolean).join(" ")}`;
    return mends(watch({ train: { carCheck }, jobs: [found(one)], verdict: { signature, source: "check" } }));
  };
  assert.equal(of({}, "on").length, 1);
  assert.equal(of({ step: "fmt", name: "" }, "on").length, 1);
  assert.deepEqual(of({}, "watch"), [], "a check that is only watched decides nothing");
  assert.deepEqual(of({ file: null }, "on"), [], "no file");
  assert.deepEqual(of({ step: "tests", name: "shape::tests::depth" }, "on"), [], "a test");
});

/** A git repo with one commit of these files on top of `parent`. */
async function repo(root: string) {
  const git = new Git(exec, root, "demo");
  await git.init();
  const who = { name: "Test", email: "test@invalid" };
  const at = async (files: Record<string, string>, parents: string[] = []) =>
    await git.commitMerge(await git.withFiles(EMPTY_TREE, Object.entries(files).map(([path, content]) => ({ path, mode: "100644", content })), join(root, `index-${Math.random()}`)), parents, "c\n", who);
  return { git, at };
}

test("a repair is held to its lines, its files and the checks' configuration, against the car's merge", async () => {
  const root = mkdtempSync(join(tmpdir(), "car-mend-"));
  try {
    const { git, at } = await repo(root);
    const code = Array.from({ length: 60 }, (_, i) => `let v${i} = ${i};`).join("\n");
    const files = { "src/shape.rs": `${code}\n`, "src/other.rs": "fn other() {}\n", "Cargo.toml": "[package]\nname = \"demo\"\n\n[lints.clippy]\ntoo_many_lines = \"deny\"\n" };
    const merged = await at(files), allowed = new Set(["src/shape.rs", "Cargo.toml"]);
    const check = async (more: Record<string, string>) => await mendCheck(git, merged, await at({ ...files, ...more }, [merged]), allowed);
    const small = await check({ "src/shape.rs": `${code}\nlet depth = 0;\n` });
    assert.deepEqual([small.lines, small.problems], [1, []]);
    assert.match(small.diff, /\+let depth = 0;/);
    const lines = (n: number) => `${code.split("\n").map((line, i) => (i < n ? `${line} // changed` : line)).join("\n")}\n`;
    assert.deepEqual((await check({ "src/shape.rs": lines(MEND_LINES / 2) })).problems, [], "at the limit");
    const over = await check({ "src/shape.rs": lines(MEND_LINES / 2 + 1) });
    assert.ok(over.lines > MEND_LINES && over.problems.some((p) => p.includes(`at most ${MEND_LINES}`)), over.problems.join("; "));
    assert.ok((await check({ "src/other.rs": "fn other(depth: u8) {}\n" })).problems.some((p) => p.startsWith("src/other.rs is neither named")));
    const config = await check({ "clippy.toml": "too-many-lines-threshold = 400\n" });
    assert.ok(config.problems.some((p) => p.includes("configures a lint")), config.problems.join("; "));
    assert.ok((await check({ "Cargo.toml": files["Cargo.toml"].replace("deny", "allow") })).problems.some((p) => p.includes("[lints]")));
    assert.deepEqual((await check({ "Cargo.toml": files["Cargo.toml"].replace("name = \"demo\"", "name = \"demo\"\nversion = \"0.1.0\"") })).problems, [], "the rest of a manifest may change");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a repair that cannot be made in its time ends as none, and one for an entry the train no longer has ends at once", async () => {
  const entry = snapshot().entries[1]!;
  const job: Mend = { key: mendKey(2), requestedAt: Date.now() - MEND_MS - MIN, kind: "car mend", input: { entry: 2, tip: TIP, on: "main0", signature: `build\n${ERROR}`, reason: "r", verdictAt: Date.now() - MEND_MS - 2 * MIN }, result: null };
  const rows = { repo: "app", entries: [entry], culprits: [], jobs: [] } as unknown as Rows;
  // The car's commits cannot be fetched any more.
  const reach = { git: { repo: "app", have: async (shas: string[]) => new Map(shas.map((sha) => [sha, { is: "unknown", why: "offline" }])) } } as unknown as Reach;
  const ended = await mendJob(reach, rows, job);
  assert.ok(ended.is === "known" && ended.value[0]?.is === "job" && ended.value[0].result !== null && typeof ended.value[0].result === "object" && "mended" in ended.value[0].result, JSON.stringify(ended));
  assert.deepEqual(ended.value[0].result.mended === false && ended.value[0].result.why, NO_REPAIR_IN_TIME);
  // Within its time the same is tried again later.
  assert.equal((await mendJob(reach, rows, { ...job, requestedAt: Date.now() })).is, "unknown");
  const gone = await mendJob(reach, { ...rows, entries: [] } as Rows, job);
  assert.ok(gone.is === "known" && gone.value[0]?.is === "job" && JSON.stringify(gone.value[0].result).includes("not in the train"));
});
