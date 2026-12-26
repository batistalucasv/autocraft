// The repo-scoped routes a maintainer with write access uses (src/dash/api/admin.ts): the toolchain override, CI on or off, the CI
// rerun and the extra CI scripts. A reader without write access is refused; each change is audited; a refusal says why.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ciRerunRoute, setCiRoute, setCiScriptsRoute, setToolchainRoute } from "../src/dash/api/admin.ts";
import { createEnv } from "../src/build/envs.ts";
import { listAuditPage } from "../src/data/control/index.ts";
import { connectDb } from "./helpers/raw-db.ts";
import { putRepos } from "./helpers/repos.ts";

const T = "2026-11-01T00:00:00.000Z";

/** A request by `login` as a maintainer, with write access to the tracked repos when `writes` (and read access to all). */
const as = (role: string, writes: boolean, json?: unknown) => ({
  method: "POST", path: "", params: {}, query: new URLSearchParams(), form: new URLSearchParams(), csrf: "", nonce: "", json,
  user: { login: "fred", role, canWrite: async () => writes, canRead: async () => true },
}) as never;

async function instance(): Promise<Awaited<ReturnType<typeof connectDb>>> {
  const db = await connectDb(":memory:");
  await putRepos(db, [{ name: "app", visibility: "public" }, { name: "secret", visibility: "private" }]);
  await db.run(db.k.insertInto("tracked_repos").values([{ name: "app", added_by: "op", added_at: T, pipeline: 1 }, { name: "secret", added_by: "op", added_at: T, pipeline: 1 }]));
  return db;
}

const refusal = async (p: Promise<unknown>): Promise<{ status?: number; message: string } | null> => {
  try {
    await p;
    return null;
  } catch (e) {
    return { status: (e as { status?: number }).status, message: (e as Error).message };
  }
};

const actions = async (db: Awaited<ReturnType<typeof connectDb>>, action: string) => (await listAuditPage(db, { limit: 50, offset: 0 })).rows.filter((r) => r.action === action);

test("a maintainer with write access overrides the toolchain to a registered one, and the change is audited", async () => {
  const db = await instance();
  await createEnv(db, { id: "pods", label: "Pods", kind: "kubernetes", slots: 2, settings: { image: "autocraft:test", toolchainImages: { "node-24": "node-24:test" } } }, "op");
  assert.equal((await refusal(setToolchainRoute(db, as("maintainer", false, { name: "app", toolchain: "node-24" }))))?.status, 403, "a reader without write is refused");
  const unregistered = await refusal(setToolchainRoute(db, as("maintainer", true, { name: "app", toolchain: "rust-nightly" })));
  assert.equal(unregistered?.status, 400);
  assert.match(unregistered!.message, /no build environment has a rust-nightly image/);
  const set = await setToolchainRoute(db, as("maintainer", true, { name: "app", toolchain: "node-24" }));
  assert.deepEqual(set, { repo: "app", override: "node-24", toolchain: "node-24", source: "setting" });
  assert.equal((await actions(db, "repo-toolchain")).length, 1);
});

test("a maintainer with write access turns CI on for a public repo only, and a reader cannot", async () => {
  const db = await instance();
  assert.equal((await refusal(setCiRoute(db, as("maintainer", false, { name: "app", on: true}))))?.status, 403);
  assert.deepEqual(await setCiRoute(db, as("maintainer", true, { name: "app", on: true })), { repo: "app", on: true, changed: true });
  assert.equal((await setCiRoute(db, as("maintainer", true, { name: "app", on: true }))).changed, false, "the same value changes nothing");
  const priv = await refusal(setCiRoute(db, as("maintainer", true, { name: "secret", on: true })));
  assert.equal(priv?.status, 400);
  assert.match(priv!.message, /is not public/);
  assert.equal((await actions(db, "ci-setting")).length, 1);
});

test("extra CI scripts must be defined by the default branch's package.json, and @postgres needs an environment with a postgres image", async () => {
  const db = await instance();
  const defined = async () => new Set(["e2e", "smoke"]);
  assert.equal((await refusal(setCiScriptsRoute(db, as("maintainer", false, { name: "app", scripts: "test" }), defined)))?.status, 403);
  const unknown = await refusal(setCiScriptsRoute(db, as("maintainer", true, { name: "app", scripts: "smoke,nosuch" }), defined));
  assert.equal(unknown?.status, 400);
  assert.match(unknown!.message, /nosuch is not a package.json script/);
  const pg = await refusal(setCiScriptsRoute(db, as("maintainer", true, { name: "app", scripts: "e2e@postgres" }), defined));
  assert.equal(pg?.status, 400);
  assert.match(pg!.message, /no build environment has a postgres image/);
  const ok = await setCiScriptsRoute(db, as("maintainer", true, { name: "app", scripts: "e2e,smoke" }), defined);
  assert.deepEqual(ok, { repo: "app", scripts: [{ script: "e2e", postgres: false }, { script: "smoke", postgres: false }], changed: true });
  assert.equal((await actions(db, "ci-scripts-setting")).length, 1);
});

test("a CI rerun is refused to a reader without write access, and names what it cannot rerun", async () => {
  const db = await instance();
  assert.equal((await refusal(ciRerunRoute(db, as("maintainer", false, { target: "app#9" }))))?.status, 403);
  const unknown = await refusal(ciRerunRoute(db, as("maintainer", true, { target: "app#9" })));
  assert.equal(unknown?.status, 400);
  assert.match(unknown!.message, /is not a pull request AutoCraft knows/);
  assert.equal((await refusal(ciRerunRoute(db, as("maintainer", true, { target: "app" }))))?.status, 400, "a target names a pull request or the default branch");
});
