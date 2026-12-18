import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mixRootOf } from "../src/ashfile.ts";
import { aggregateStopDecisions, shouldBlockSession } from "../src/gates.ts";
import { EVIDENCE_CUSTOM_TYPE, StateStore, type EvidenceRecord } from "../src/state.ts";
import { makeExCheck, type ToolDeps } from "../src/tools.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import type { ToolEventCtx } from "../src/omp-types.ts";
import type { ZodLike } from "../src/zodlike.ts";

let base: string;
let sessionRoot: string; // the session cwd: a Mix project
let sibling: string; // another checkout, as a subagent's worktree would be

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "exwb-roots-"));
  sessionRoot = join(base, "platform");
  sibling = join(base, "wb", "lib_repo");
  for (const root of [sessionRoot, sibling]) {
    await mkdir(join(root, "lib", "deep"), { recursive: true });
    await writeFile(join(root, "mix.exs"), "defmodule M.MixProject do\nend\n");
  }
  await mkdir(join(base, "notes"), { recursive: true });
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

const evidence = (root: string | undefined, over: Partial<EvidenceRecord> = {}): EvidenceRecord => ({
  ts: 100,
  level: "focused",
  passed: true,
  head: "aaa",
  ...(root === undefined ? {} : { root }),
  dirtyCount: 1,
  checks: [],
  remainingRisks: [],
  ...over,
});

describe("mixRootOf", () => {
  test("a file resolves to the nearest ancestor holding mix.exs", async () => {
    expect(await mixRootOf(join(sibling, "lib", "deep", "x.ex"))).toBe(sibling);
  });

  test("a directory resolves to itself or its project, and not-yet-created paths walk up", async () => {
    expect(await mixRootOf(sibling)).toBe(sibling);
    expect(await mixRootOf(join(sibling, "lib"))).toBe(sibling);
    expect(await mixRootOf(join(sibling, "lib", "new_dir", "new.ex"))).toBe(sibling);
  });

  test("a path outside every Mix project is null", async () => {
    // The injected probe stops the walk short of any real mix.exs above the tmp dir.
    expect(await mixRootOf(join(base, "notes", "a.ex"), async () => false)).toBeNull();
  });
});

describe("per-root gate state", () => {
  const digest = { head: "aaa", dirtyCount: 1 };

  test("evidence for the session root does not satisfy an edit in another checkout", () => {
    const store = new StateStore();
    store.recordEdit("s", "lib/a.ex", "elixir", 50, sibling);
    store.recordEvidence("s", evidence(sessionRoot), sessionRoot);
    expect(shouldBlockSession(store.get("s", sibling), digest, DEFAULT_CONFIG)?.action).toBe("block");
  });

  test("evidence for the edited root satisfies it, and other roots stay independent", () => {
    const store = new StateStore();
    store.recordEdit("s", "lib/a.ex", "elixir", 50, sibling);
    store.recordEdit("s", "lib/b.ex", "elixir", 50, sessionRoot);
    store.recordEvidence("s", evidence(sibling), sibling);
    expect(shouldBlockSession(store.get("s", sibling), digest, DEFAULT_CONFIG)).toBeNull();
    expect(shouldBlockSession(store.get("s", sessionRoot), digest, DEFAULT_CONFIG)?.action).toBe("block");
    expect(store.editedRoots("s").sort()).toEqual([sessionRoot, sibling].sort());
  });

  test("an edit after the evidence in that root blocks again", () => {
    const store = new StateStore();
    store.recordEdit("s", "lib/a.ex", "elixir", 50, sibling);
    store.recordEvidence("s", evidence(sibling), sibling);
    store.recordEdit("s", "lib/a.ex", "elixir", 150, sibling);
    expect(shouldBlockSession(store.get("s", sibling), digest, DEFAULT_CONFIG)?.action).toBe("block");
  });

  test("restore keys persisted evidence by root; rootless entries belong to the default root", () => {
    const store = new StateStore();
    const entry = (data: EvidenceRecord) => ({ type: "custom", customType: EVIDENCE_CUSTOM_TYPE, data });
    store.restoreFromBranch(
      "s",
      [entry(evidence(sibling, { head: "old" })), entry(evidence(sibling, { head: "new" })), entry(evidence(undefined))],
      sessionRoot,
    );
    expect(store.get("s", sibling).latestEvidence?.head).toBe("new");
    expect(store.get("s", sessionRoot).latestEvidence?.head).toBe("aaa");
  });
});

describe("aggregateStopDecisions", () => {
  test("any blocked root blocks and names every blocked root", () => {
    const d = aggregateStopDecisions([
      { root: "/r/a", decision: null },
      { root: "/r/b", decision: { action: "block", reason: "x" } },
      { root: "/r/c", decision: { action: "block", reason: "y" } },
    ]);
    expect(d?.action).toBe("block");
    const reason = d?.action === "block" ? d.reason : "";
    expect(reason).toContain("/r/b");
    expect(reason).toContain("/r/c");
    expect(reason).not.toContain("/r/a");
    expect(reason).toContain("dir");
  });

  test("advisories alone continue; nothing alone is null", () => {
    expect(aggregateStopDecisions([{ root: "/r/a", decision: { action: "continue", additionalContext: "state it" } }])).toEqual({
      action: "continue",
      additionalContext: "/r/a: state it",
    });
    expect(aggregateStopDecisions([{ root: "/r/a", decision: null }])).toBeNull();
    expect(aggregateStopDecisions([])).toBeNull();
  });
});

describe("ex_check dir", () => {
  // A chainable stand-in for the host's zod builder: the tool only declares its schema with it.
  const zod: ZodLike = new Proxy({} as ZodLike, { get: () => () => zod });

  function harness() {
    const recorded: Array<{ root: string; evidence: EvidenceRecord }> = [];
    const appended: unknown[] = [];
    const deps = {
      exec: async () => ({ stdout: "abc123\n", stderr: "", code: 0, killed: false }),
      env: {},
      appendEntry: (_t: string, data: unknown) => void appended.push(data),
      recordEdit: () => {},
      recordEvidence: (_s: string, ev: EvidenceRecord, root: string) => void recorded.push({ root, evidence: ev }),
    } as unknown as ToolDeps;
    const ctx = { cwd: sessionRoot, sessionManager: { getSessionId: () => "s" } } as unknown as ToolEventCtx;
    return { deps, ctx, recorded, appended };
  }

  test("dir verifies another checkout and records evidence under that root, not the session cwd", async () => {
    const { deps, ctx, recorded, appended } = harness();
    const tool = makeExCheck(deps, zod);
    await tool.execute("id", { level: "fast", dir: join(sibling, "lib") }, undefined, undefined, ctx);
    expect(recorded.map((r) => r.root)).toEqual([sibling]);
    expect(recorded[0]!.evidence.root).toBe(sibling);
    expect((appended[0] as EvidenceRecord).root).toBe(sibling);
  });

  test("without dir the session cwd's project is checked", async () => {
    const { deps, ctx, recorded } = harness();
    await makeExCheck(deps, zod).execute("id", { level: "fast" }, undefined, undefined, ctx);
    expect(recorded.map((r) => r.root)).toEqual([sessionRoot]);
  });

  test("a dir outside any Mix project is refused and records nothing", async () => {
    const { deps, ctx, recorded } = harness();
    const result = await makeExCheck(deps, zod).execute("id", { level: "fast", dir: "/" }, undefined, undefined, ctx);
    expect(recorded).toEqual([]);
    expect(JSON.stringify(result)).toContain("mix");
  });
});
