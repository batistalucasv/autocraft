// The conflict task that repairs a PR's merge in a red merge train car (TaskTrigger.carMend), on a real git clone: the session is seeded at
// the car's merge, a repair over its limits goes back to the session without a review, the one within them is always reviewed, kept on
// AutoCraft's branch for car repairs and in the result, and never recorded as the PR's resolution.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolutionAt } from "../src/data/landing/index.ts";
import { EMPTY_TREE, exec, Git } from "../src/github/git.ts";
import type { CarMendAsk } from "../src/item/contract.ts";
import type { ResolutionReviewInput } from "../src/prompts/tasks.ts";
import type { GateInput, SessionReport, Task, TaskRun } from "../src/task/contract.ts";
import { runConflict } from "../src/task/kinds/conflict.ts";
import type { SessionDeps } from "../src/task/session.ts";
import { commitDiff, type WorkspaceDeps } from "../src/task/workspace.ts";
import { putRepos } from "./helpers/repos.ts";
import { testDatabase } from "./test-db.ts";

const who = { name: "Test", email: "test@invalid" };
const run: TaskRun = {
  id: 1, taskId: 1, try: 1, runner: { login: "maintainer", helper: null }, callId: null, workspaceId: null, claimedAt: "2026-01-01T00:00:00Z",
  endedAt: null, end: null, gate: [], turns: 0, cost: 0, transcript: null,
};

test("a repair is seeded at the car's merge, held to its limits, always reviewed, and kept apart from the PR's branch and resolutions", async () => {
  const root = mkdtempSync(join(tmpdir(), "car-mend-task-"));
  const t = await testDatabase();
  const db = await t.open({ app: true });
  try {
    await putRepos(db, { name: "demo" });
    const git = new Git(exec, root, "demo");
    await git.init();
    const at = async (files: Record<string, string>, parents: string[]) =>
      await git.commitMerge(await git.withFiles(EMPTY_TREE, Object.entries(files).map(([path, content]) => ({ path, mode: "100644", content })), join(root, `index-${Math.random()}`)), parents, "c\n", who);
    // The PR ahead of this one adds a field; this one builds the struct without it. Each builds alone, the car does not.
    const old = { "src/shape.rs": "pub struct Shape { pub width: u8 }\n", "src/use.rs": "fn one() -> Shape { Shape { width: 1 } }\n", "src/other.rs": "fn other() {}\n" };
    const main = await at(old, []);
    const below = await at({ ...old, "src/shape.rs": "pub struct Shape { pub width: u8, pub depth: u8 }\n" }, [main]);
    const head = await at({ ...old, "src/use.rs": "fn one() -> Shape { Shape { width: 1 } }\nfn two() -> Shape { Shape { width: 2 } }\n" }, [main]);
    const broken = { "src/shape.rs": "pub struct Shape { pub width: u8, pub depth: u8 }\n", "src/use.rs": "fn one() -> Shape { Shape { width: 1 } }\nfn two() -> Shape { Shape { width: 2 } }\n", "src/other.rs": "fn other() {}\n" };
    const merged = await at(broken, [below, head]);
    await db.prepare("INSERT INTO items (repo, number, kind, state, title, body, head_oid, head_repo) VALUES ('demo', 7, 'pr', 'OPEN', 'Two shapes', 'b', ?, 'home-org/demo')").run(head);
    await db.prepare(`INSERT INTO item_state (repo, number, kind, state, goal, approved_by, approved_at, accepted_head, updated_at) VALUES ('demo', 7, 'pr', 'working', 'merge', 'maintainer', ?, ?, ?)`).run(run.claimedAt, head, run.claimedAt);
    await db.prepare("INSERT INTO tasks (id, repo, number, kind, pushes, state, head_at_start, created_at) VALUES (1, 'demo', 7, 'conflict', 1, 'running', ?, ?)").run(head, run.claimedAt);
    const mend: CarMendAsk = {
      key: "car mend:x", tip: "f".repeat(40), base: below, merged, errors: ["src/use.rs: error[E0063]: missing field `depth` in initializer of `Shape`"],
      log: "error[E0063]: missing field `depth`\n --> src/use.rs:1:20", diagnosis: "#7 builds Shape without the field the PR ahead of it added", files: ["src/use.rs", "src/shape.rs"],
    };
    const repaired = { ...broken, "src/use.rs": "fn one() -> Shape { Shape { width: 1, depth: 0 } }\nfn two() -> Shape { Shape { width: 2, depth: 0 } }\n" };
    // First a change in a file it may not change, then the repair.
    const changes = [{ ...repaired, "src/other.rs": "fn other(depth: u8) {}\n" }, repaired];
    const prompts: string[] = [], seeds: string[] = [];
    const workspace: WorkspaceDeps = {
      async workspaceFor(_db, s, seed) { seeds.push((await git.must(["rev-parse", `${seed.ref!}^{tree}`])).trim()); return { id: "1", repo: s.item.repo, head: seed.ref! }; },
      async placeInputs() {},
      async readChange(_db, _ws, base) { const made = await at(changes.shift() ?? repaired, [base]); return { commit: made, diff: await commitDiff(git, base, made) }; },
      async releaseWorkspace() {},
    };
    const session: SessionDeps = {
      async turn(request) { prompts.push(request.prompt); return { callId: String(prompts.length), report: { outcome: "pushed", summary: "Add the depth" } satisfies SessionReport, cost: 0 }; },
      taskState: async () => "running", workspace, recordGate: async () => {},
      inputs: {
        item: async () => ({ title: "Two shapes", body: "", comments: [] }), parts: async () => [], question: async () => null,
        prDiff: async () => ({ ok: true, text: "diff --git a/src/use.rs b/src/use.rs\n" }), ciLogs: async () => [], ownerStatements: async () => [],
      },
    };
    const reviewed: ResolutionReviewInput[] = [], kept: GateInput[] = [];
    const task: Task = {
      id: 1, item: { repo: "demo", number: 7 }, kind: "conflict", scope: null, pushes: true, instruction: null, trigger: { batchResolve: true, base: below, ownFaults: true, carMend: mend }, requestedBy: null,
      headAtStart: head, state: "running", outcome: null, result: null, pushedHead: null, tries: 0, infraFailures: 0, notBefore: null, sessionId: null, createdAt: run.claimedAt, endedAt: null,
    };
    const end = await runConflict(db, task, run, {
      session, identity: async () => who, knownFailures: async () => null, source: async () => ({ git, head, defaultBranch: "main", defaultHead: main }),
      gate: { tree: async () => git, lint: async () => [], pushCheck: async () => [], push: async (i) => ({ ok: true, head: i.commit }), licences: async () => new Map(), npmLicences: async () => new Map() },
      resolutionReview: async (_db, _task, input) => { reviewed.push(input); return []; },
      resolutionPush: async (_db, i) => { kept.push(i); return { ok: true, head: i.commit, remote: "acme/demo", branch: "autocraft/car-mend-7" }; },
    });
    assert.ok(end.end === "outcome" && end.outcome === "pushed", JSON.stringify(end));
    assert.deepEqual([...new Set(seeds)], [(await git.must(["rev-parse", `${merged}^{tree}`])).trim()], "the session starts from the car's merge");
    assert.match(prompts[0]!, /missing field `depth`/);
    assert.match(prompts[0]!, /src\/use\.rs/);
    assert.match(prompts.join("\n"), /src\/other\.rs is neither named by an error/, "the session hears why its first change was refused");
    assert.equal(reviewed.length, 1, "only the repair within the limits is reviewed, and it is");
    assert.equal(reviewed[0]!.kind, "car-fix");
    assert.match(reviewed[0]!.diff, /depth: 0/);
    assert.equal(kept.length, 1);
    const made = end.result.carMend!;
    assert.deepEqual({ ...made, commit: "" }, { commit: "", base: below, remote: "acme/demo", branch: "autocraft/car-mend-7", lines: 4 });
    assert.equal(made.commit, kept[0]!.commit);
    assert.deepEqual((await git.must(["rev-list", "--parents", "-n", "1", made.commit])).trim().split(" ").slice(1), [head, below], "the repaired merge has the car's parents");
    assert.equal(end.pushedHead ?? null, null, "nothing is pushed to the PR's branch");
    assert.equal(end.result.resolution, undefined);
    assert.equal(await resolutionAt(db, task.item, head), null, "it is no resolution of the PR");
  } finally {
    await t.close();
    rmSync(root, { recursive: true, force: true });
  }
});
