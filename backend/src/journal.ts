import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export type JournalKind = 'read' | 'write' | 'shell' | 'auth';
export type Outcome = 'ok' | 'error' | 'denied';

export interface JournalInput {
  requestId?: string;
  user: string;
  clientIp?: string;
  kind: JournalKind;
  /** Namespace the action targeted (absent for auth events). */
  namespace?: string;
  /** e.g. "pods.list", "deployment.scale", "pod.exec" */
  action: string;
  /** e.g. "pod/web-7f9c" */
  target?: string;
  params?: Record<string, unknown>;
  /** The HTTP call received by kubops (method + path). */
  api?: string;
  outcome: Outcome;
  status?: number;
  durationMs: number;
  error?: string;
  /** Shell-only: command result. */
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
}

export interface JournalEntry extends JournalInput {
  id: string;
  seq: number;
  ts: string;
  /** sha256(prevHash + canonical entry): makes edits/deletions in the file detectable. */
  prevHash: string;
  hash: string;
}

export interface JournalQuery {
  kind?: JournalKind;
  namespace?: string;
  user?: string;
  q?: string;
  before?: number;
  limit?: number;
}

const GENESIS = '0'.repeat(64);

function computeHash(entry: Omit<JournalEntry, 'hash'>): string {
  return createHash('sha256').update(entry.prevHash).update(JSON.stringify(entry)).digest('hex');
}

/**
 * Append-only, hash-chained JSON-lines journal.
 * Every entry is also written to stdout so cluster log collectors pick it up.
 */
export class Journal {
  private entries: JournalEntry[] = [];
  private lastHash = GENESIS;
  private seq = 0;

  constructor(
    private readonly file: string,
    private readonly opts: { echo?: boolean; memoryLimit?: number } = {},
  ) {
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        const e = JSON.parse(line) as JournalEntry;
        this.remember(e);
        this.lastHash = e.hash;
        this.seq = e.seq;
      }
    }
  }

  record(input: JournalInput): JournalEntry {
    const base = {
      id: randomUUID(),
      seq: ++this.seq,
      ts: new Date().toISOString(),
      ...input,
      prevHash: this.lastHash,
    };
    const entry: JournalEntry = { ...base, hash: computeHash(base) };
    appendFileSync(this.file, JSON.stringify(entry) + '\n');
    this.lastHash = entry.hash;
    this.remember(entry);
    if (this.opts.echo !== false) {
      const { stdout, stderr, ...summary } = entry;
      process.stdout.write(JSON.stringify({ journal: summary }) + '\n');
    }
    return entry;
  }

  query(q: JournalQuery = {}): JournalEntry[] {
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 500);
    const needle = q.q?.toLowerCase();
    const out: JournalEntry[] = [];
    for (let i = this.entries.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.entries[i];
      if (q.before !== undefined && e.seq >= q.before) continue;
      if (q.kind && e.kind !== q.kind) continue;
      if (q.namespace && e.namespace !== q.namespace) continue;
      if (q.user && e.user !== q.user) continue;
      if (needle && !`${e.action} ${e.target ?? ''} ${e.user} ${JSON.stringify(e.params ?? {})}`.toLowerCase().includes(needle)) continue;
      out.push(e);
    }
    return out;
  }

  /** Re-reads the file and checks the hash chain. */
  verify(): { ok: boolean; count: number; brokenAt?: number } {
    let prev = GENESIS;
    let count = 0;
    if (!existsSync(this.file)) return { ok: true, count };
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const e = JSON.parse(line) as JournalEntry;
      const { hash, ...rest } = e;
      if (e.prevHash !== prev || computeHash(rest) !== hash) return { ok: false, count, brokenAt: e.seq };
      prev = hash;
      count++;
    }
    return { ok: true, count };
  }

  private remember(e: JournalEntry) {
    this.entries.push(e);
    const max = this.opts.memoryLimit ?? 10_000;
    if (this.entries.length > max) this.entries.splice(0, this.entries.length - max);
  }
}
