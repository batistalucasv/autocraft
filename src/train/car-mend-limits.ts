// The limits of a repair of an entry's merge in a car (car-mend.ts), checked in code by the conflict task's gate (src/task/kinds/conflict.ts)
// and again by the train before it stores the repair: a few lines against the car's merge of the entry, only in the files that the errors
// name or that the entry changes, no binary file and no change to what configures a lint or a formatter. The gate's own path and test rules
// apply beside these.
import type { Git } from "../github/git.ts";

/** Changed lines at most, added and removed, against the car's merge of the entry. */
export const MEND_LINES = 40;
/** The most of a repair's diff that is kept with it. */
const DIFF_CHARS = 20_000;

type GitRun = Pick<Git, "git">;

/** Files that configure a lint, a formatter or the compiler's checks, by name: a repair never changes what the checks are. */
const LINT_CONFIG = /(^|\/)(\.?rustfmt\.toml|\.?clippy\.toml|deny\.toml|\.cargo\/config(\.toml)?|\.editorconfig|(ts|js)config[^/]*\.json|biome\.jsonc?|\.?oxlintrc[^/]*|oxlint\.config\.[^/]+|\.eslintrc[^/]*|eslint\.config\.[^/]+|\.prettierrc[^/]*|prettier\.config\.[^/]+|\.?ruff\.toml|\.flake8|\.pylintrc|\.golangci[^/]*|\.clang-(format|tidy)|\.markdownlint[^/]*)$/i;

/** The `[lints]` tables of a Cargo manifest, as text: a repair keeps them as they are. */
export function lintTables(manifest: string): string {
  const out: string[] = [];
  let inLints = false;
  for (const line of manifest.split("\n")) {
    const table = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?/.exec(line)?.[1];
    if (table !== undefined) inLints = /^(workspace\.)?lints(\.|$)/.test(table);
    if (inLints) out.push(line.trim());
  }
  return out.filter(Boolean).join("\n");
}

export type MendCheck = { lines: number; diff: string; problems: string[] };

/**
 * The changed lines of `repair` against `merged` (the car's merge commit of the entry), its diff cut to DIFF_CHARS, and what breaks a
 * limit, each in a sentence. `allowed`: the files that the errors name or that the entry changes. Throws when git cannot compare them.
 */
export async function mendCheck(git: GitRun, merged: string, repair: string, allowed: ReadonlySet<string>): Promise<MendCheck> {
  const numstat = await git.git(["diff", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv", "-z", merged, repair]);
  if (numstat.code !== 0) throw new Error(`git diff --numstat ${merged} ${repair} failed: ${numstat.stderr.trim().slice(0, 300)}`);
  const problems: string[] = [];
  let lines = 0;
  for (const row of numstat.stdout.split("\0").filter(Boolean)) {
    const [added = "", removed = "", path = ""] = row.split("\t");
    if (added === "-" || removed === "-") problems.push(`${path} is a binary file`);
    else lines += Number(added) + Number(removed);
    if (!allowed.has(path)) problems.push(`${path} is neither named by an error of the car nor changed by the pull request`);
    if (LINT_CONFIG.test(path)) problems.push(`${path} configures a lint, a formatter or the compiler's checks`);
    if (/(^|\/)Cargo\.toml$/.test(path)) {
      const [before, after] = await Promise.all([merged, repair].map(async (rev) => { const r = await git.git(["cat-file", "blob", `${rev}:${path}`]); return r.code === 0 ? r.stdout : ""; }));
      if (lintTables(before ?? "") !== lintTables(after ?? "")) problems.push(`${path} changes its [lints] table`);
    }
  }
  if (lines > MEND_LINES) problems.push(`it changes ${lines} lines against the car's merge of the pull request; a repair changes at most ${MEND_LINES}`);
  const diff = await git.git(["diff", "--no-renames", "--no-ext-diff", "--no-textconv", merged, repair]);
  const text = diff.code === 0 ? diff.stdout : "";
  return { lines, diff: text.length > DIFF_CHARS ? `${text.slice(0, DIFF_CHARS)}\n[cut at ${DIFF_CHARS} characters]\n` : text, problems };
}
