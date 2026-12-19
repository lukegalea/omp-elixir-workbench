// Per-session gate state, keyed by sessionId (module globals are shared
// across subagent bindings, so every factory binding must hit the same map).
// Edit/evidence state is further keyed by the Mix project root the edit landed
// in: a session (or a subagent) can edit several checkouts, and each one needs
// its own verification evidence for its own HEAD and working tree.

import type { BranchEntry } from "./omp-types.ts";

export const EVIDENCE_CUSTOM_TYPE = "io.github.lukegalea.omp-elixir-workbench.evidence";

/** One ex_check run, persisted via appendEntry and matched by the stop gate. */
export interface EvidenceRecord {
  ts: number;
  level: "fast" | "focused" | "complete";
  passed: boolean;
  head: string;
  /** Mix project root the run verified; absent on entries persisted before roots existed. */
  root?: string;
  dirtyCount: number | null;
  checks: unknown[];
  remainingRisks: string[];
}

export interface SessionState {
  recentTools: string[];
  lastEditTs: number;
  ashEdits: boolean;
  elixirEdits: boolean;
  editedPaths: string[];
  blockCount: number;
  blockDigest: string | null;
  latestEvidence: EvidenceRecord | null;
  /** path of the in-flight edit/write/apply_patch attempt (tool_result attribution). */
  pendingEditPath?: string;
}

export function newState(): SessionState {
  return {
    recentTools: [],
    lastEditTs: 0,
    ashEdits: false,
    elixirEdits: false,
    editedPaths: [],
    blockCount: 0,
    blockDigest: null,
    latestEvidence: null,
  };
}

export class StateStore {
  private states = new Map<string, SessionState>();
  private editRoots = new Map<string, Set<string>>();

  private key(sessionId: string, root?: string): string {
    return root === undefined ? sessionId : `${sessionId}\u0000${root}`;
  }

  /** Session-level state, or the state of one Mix root when `root` is given. */
  get(sessionId: string, root?: string): SessionState {
    const key = this.key(sessionId, root);
    let state = this.states.get(key);
    if (!state) {
      state = newState();
      this.states.set(key, state);
    }
    return state;
  }

  /** Mix roots this session has edited Elixir/Ash files in. */
  editedRoots(sessionId: string): string[] {
    return [...(this.editRoots.get(sessionId) ?? [])];
  }

  recordTool(sessionId: string, toolName: string, lookback: number): void {
    const state = this.get(sessionId);
    state.recentTools.push(toolName);
    while (state.recentTools.length > lookback) state.recentTools.shift();
  }

  recordEdit(sessionId: string, relPath: string, kind: "ash" | "elixir", ts: number, root?: string): void {
    const state = this.get(sessionId, root);
    if (root !== undefined) {
      const roots = this.editRoots.get(sessionId) ?? new Set<string>();
      roots.add(root);
      this.editRoots.set(sessionId, roots);
    }
    if (kind === "ash") state.ashEdits = true;
    else state.elixirEdits = true;
    if (!state.editedPaths.includes(relPath)) state.editedPaths.push(relPath);
    state.lastEditTs = Math.max(state.lastEditTs, ts);
  }

  recordEvidence(sessionId: string, evidence: EvidenceRecord, root?: string): void {
    this.get(sessionId, root).latestEvidence = evidence;
  }

  noteBlock(sessionId: string, digestKey: string, root?: string): void {
    const state = this.get(sessionId, root);
    if (state.blockDigest === digestKey) {
      state.blockCount += 1;
    } else {
      state.blockDigest = digestKey;
      state.blockCount = 1;
    }
  }

  /** Rebuild from persisted evidence entries; latest per root wins. Entries without a root belong to `defaultRoot`. */
  restoreFromBranch(sessionId: string, entries: BranchEntry[], defaultRoot?: string): void {
    const latest = new Map<string | undefined, EvidenceRecord>();
    for (const entry of entries) {
      if (entry.type === "custom" && entry.customType === EVIDENCE_CUSTOM_TYPE) {
        const candidate = entry["data"];
        if (isEvidenceShaped(candidate)) latest.set(candidate.root ?? defaultRoot, candidate);
      }
    }
    for (const [root, evidence] of latest) this.get(sessionId, root).latestEvidence = evidence;
  }
}

export function isEvidenceShaped(data: unknown): data is EvidenceRecord {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
  const rec = data as Record<string, unknown>;
  return typeof rec["ts"] === "number" && typeof rec["passed"] === "boolean" && typeof rec["head"] === "string";
}

export function sessionIdOf(ctx: { sessionManager?: { getSessionId?(): string | undefined } }): string {
  return ctx.sessionManager?.getSessionId?.() ?? "default";
}
