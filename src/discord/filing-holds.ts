// In-process holds on filings from Discord. A "Submit for me" or "File it" press holds its repo while it runs, so removing that repo
// from the filing-only list (or re-adding it under another owner) is refused until the filing ends: the destination the draft was
// checked against is the one the write goes to. A press also holds its draft, so the same draft sent twice at once files once.
// Holds live in this process only: the Discord gateway and its commands run in the service process, and the CLI's removal does not
// see them.
import { createHash } from "node:crypto";

const repoHolds = new Map<string, number>();
const draftHolds = new Set<string>();

const repoKey = (repo: string): string => repo.toLowerCase();

/** Whether a filing into this repo (`owner/name` or the filing-only name) is running now. */
export function repoHeld(repo: string): boolean {
  return (repoHolds.get(repoKey(repo)) ?? 0) > 0;
}

/** Holds the repo until the returned release runs. Holds count, so two filings into one repo each hold it. */
export function holdRepo(repo: string): () => void {
  const k = repoKey(repo);
  repoHolds.set(k, (repoHolds.get(k) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (repoHolds.get(k) ?? 1) - 1;
    if (n > 0) repoHolds.set(k, n);
    else repoHolds.delete(k);
  };
}

/**
 * Holds one draft: the reporter, the repo and the title and body. Null when the same draft is already being filed, so the second press
 * is refused and files nothing. Draft text is hashed; it is not kept.
 */
export function holdDraft(reporter: string, repo: string, title: string, body: string): (() => void) | null {
  const key = createHash("sha256").update(JSON.stringify([reporter, repoKey(repo), title, body])).digest("hex");
  if (draftHolds.has(key)) return null;
  draftHolds.add(key);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    draftHolds.delete(key);
  };
}
