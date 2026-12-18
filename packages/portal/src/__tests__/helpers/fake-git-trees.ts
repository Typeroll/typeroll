import { createHash } from 'node:crypto';

/**
 * Git object ids for GitHub doubles, written independently of the publisher.
 * publishTree computes every directory's tree id itself and refuses one GitHub
 * answers differently, so a double must answer create-tree with the real id.
 */
export type GitTreeEntry = { mode: string; type: string; sha: string };

export const gitBlobId = (content: string) => createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex');

export function gitTreeId(entries: Map<string, GitTreeEntry>): string {
  const sorted = [...entries].map(([name, entry]) => ({ key: Buffer.from(entry.type === 'tree' ? `${name}/` : name), name, entry }))
    .sort((a, b) => Buffer.compare(a.key, b.key));
  const body = Buffer.concat(sorted.flatMap(({ name, entry }) => [Buffer.from(`${entry.mode.replace(/^0/, '')} ${name}\0`), Buffer.from(entry.sha, 'hex')]));
  return createHash('sha1').update(`tree ${body.length}\0`).update(body).digest('hex');
}

/**
 * Answers GitHub's create-tree request ({ base_tree?, tree }) with the id GitHub
 * would return. A base_tree this store did not create is taken as empty, as a
 * double that lists the parent tree with no entries describes it.
 */
export function fakeGitTrees() {
  const trees = new Map<string, Map<string, GitTreeEntry>>();
  return (body: { base_tree?: string; tree: { path: string; mode: string; type: string; sha?: string | null; content?: string }[] }) => {
    const entries = new Map(body.base_tree ? trees.get(body.base_tree) ?? [] : []);
    for (const item of body.tree) {
      if (item.sha === null) entries.delete(item.path);
      else entries.set(item.path, { mode: item.mode, type: item.type, sha: item.sha ?? gitBlobId(item.content ?? '') });
    }
    const sha = gitTreeId(entries);
    trees.set(sha, entries);
    return sha;
  };
}
