// The MCP tools for the Discord spend caps and a repo's CI and toolchain (src/dash/mcp/index.ts): an operator or a maintainer with write
// access changes them; a reader without it is refused with the reason, and the change is audited.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { handleMcp, type McpEnv } from "../src/dash/mcp/index.ts";
import type { Role } from "../src/dash/types.ts";
import { trackRepo } from "../src/repos.ts";
import { listAuditPage } from "../src/data/control/index.ts";
import { connectDb } from "./helpers/raw-db.ts";
import { putRepos } from "./helpers/repos.ts";
import { SCRATCH } from "./scratch.ts";

mkdirSync(SCRATCH, { recursive: true });
const db = await connectDb(join(mkdtempSync(join(SCRATCH, "mcp-operator-repo-")), "t.db"));
await putRepos(db, [{ name: "photocraft", visibility: "public" }]);
await trackRepo(db, "op", "home-org/photocraft");

const env = (login: string, role: Role, writes: boolean): McpEnv => ({
  db, baseUrl: null, credential: "connector", canAnswer: true, expensive: () => 0, commandItems: () => 0,
  user: async () => ({ login, role, canWrite: async () => writes, canRead: async () => true }) as never,
});
const call = (e: McpEnv, name: string, args: unknown) => handleMcp(e, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) as Promise<{ result: { isError?: boolean; content: { text: string }[] } }>;
const auditOf = async (action: string) => (await listAuditPage(db, { limit: 50, offset: 0 })).rows.filter((r) => r.action === action);

test("an operator sets the Discord spend caps over MCP, and the reply gives them; a maintainer is refused", async () => {
  const refused = await call(env("mia", "maintainer", true), "set_discord_spend_caps", { reviews_per_day: 5 });
  assert.equal(refused.result.isError, true);
  const ok = await call(env("op", "operator", false), "set_discord_spend_caps", { reviews_per_day: 5, issue_daily_usd: 4 });
  assert.equal(ok.result.isError, undefined);
  assert.match(ok.result.content[0]!.text, /new-issue drafts 4 USD a day, attention signals 1 USD a day, 5 reviews a person a day/);
  const [row] = await auditOf("discord-spend-caps");
  assert.equal((row!.details as { via?: string }).via, "mcp");
});

test("a maintainer with write access sets the repo's CI and toolchain; without write access the call is refused with the reason", async () => {
  const noWrite = await call(env("vic", "maintainer", false), "set_repo_ci", { repo: "photocraft", on: true });
  assert.equal(noWrite.result.isError, true);
  assert.match(noWrite.result.content[0]!.text, /write access/);
  const on = await call(env("mia", "maintainer", true), "set_repo_ci", { repo: "photocraft", on: true });
  assert.equal(on.result.isError, undefined);
  assert.match(on.result.content[0]!.text, /AutoCraft CI is on for photocraft/);
  assert.equal((await auditOf("ci-setting")).length, 1);
  const tc = await call(env("mia", "maintainer", true), "set_repo_toolchain", { repo: "photocraft", toolchain: "rust-nightly" });
  assert.equal(tc.result.isError, true, "a toolchain no build environment has an image for is refused");
  assert.match(tc.result.content[0]!.text, /no build environment has a rust-nightly image/);
  const rerun = await call(env("vic", "maintainer", false), "rerun_ci", { target: "photocraft#3" });
  assert.equal(rerun.result.isError, true);
  assert.match(rerun.result.content[0]!.text, /only an operator, or a maintainer with write access/);
});

test("list_repos gives a writer each repo's toolchain and the toolchains set_repo_toolchain takes; a reader gets neither", async () => {
  const writer = await call(env("mia", "maintainer", true), "list_repos", {});
  assert.equal(writer.result.isError, undefined);
  assert.match(writer.result.content[0]!.text, /"toolchainSource"/);
  assert.match(writer.result.content[0]!.text, /Toolchains set_repo_toolchain accepts: /);
  const reader = await call(env("vic", "maintainer", false), "list_repos", {});
  assert.doesNotMatch(reader.result.content[0]!.text, /toolchain/);
});

test("set_discord_spend_caps is listed to operators only, and a call from a maintainer or viewer is refused", async () => {
  const listed = async (e: McpEnv) => ((await handleMcp(e, { jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  assert.ok((await listed(env("op", "operator", false))).includes("set_discord_spend_caps"));
  assert.ok(!(await listed(env("mia", "maintainer", true))).includes("set_discord_spend_caps"), "not listed to a maintainer");
  assert.ok(!(await listed(env("vic", "viewer", false))).includes("set_discord_spend_caps"), "not listed to a viewer");
  const viewer = await call(env("vic", "viewer", false), "set_discord_spend_caps", { reviews_per_day: 5 });
  assert.equal(viewer.result.isError, true);
  assert.match(viewer.result.content[0]!.text, /only operators change the Discord settings/);
});
