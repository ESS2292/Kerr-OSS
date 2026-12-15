// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import {
  canApproveMobileCopy,
  createActiveJobLoader,
  readActiveJobId,
  readAskDraft,
  readChatDocDraft,
  readJobViewState,
  readScopedDraft,
  saveAskDraft,
  saveChatDocDraft,
  saveJobViewState,
  saveScopedDraft,
  setActiveJobId,
  type JobRecord,
} from "./jobs-client";
import { readFavoriteModels, toggleFavoriteModel } from "./ModelSelect";

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("Phase 2 cross-view persistence", () => {
  it("preserves active job id, AskBox unsent drafts, Chats manual doc edits, and model favorites", () => {
    expect(readActiveJobId()).toBeNull();
    setActiveJobId("JOB-014");
    expect(readActiveJobId()).toBe("JOB-014");

    saveAskDraft("brain", "Check the mobile padding after r19");
    expect(readAskDraft("brain")).toBe("Check the mobile padding after r19");

    saveChatDocDraft("chat-42", {
      text: "My edited memo",
      baseOutputId: "q-1",
      editedByUser: true,
      revision: 3,
      updatedAt: 500,
    });
    expect(readChatDocDraft("chat-42")).toMatchObject({
      text: "My edited memo",
      editedByUser: true,
      revision: 3,
    });

    expect(readFavoriteModels()).toEqual([]);
    expect(toggleFavoriteModel("claude::claude-opus-4")).toEqual(["claude::claude-opus-4"]);
    expect(readFavoriteModels()).toEqual(["claude::claude-opus-4"]);
    expect(toggleFavoriteModel("claude::claude-opus-4")).toEqual([]);
  });

  it("2.5 & 2.8: ignores stale active-job responses resolved last, isolates scoped drafts with conflicts, restores view state, and refuses stale offline mobile approval", async () => {
    // 2.5a: Out-of-order getJob responses — stale response resolves LAST and MUST be ignored.
    let resolveFirst!: (job: JobRecord | null) => void;
    let resolveSecond!: (job: JobRecord | null) => void;
    const makeJob = (id: string, rev: number): JobRecord => ({
      id,
      title: `Job ${id}`,
      instruction: "",
      requestedBy: "Owner",
      host: "Local",
      destination: "",
      revision: rev,
      contentHash: `hash-${id}-r${rev}`,
      draftText: "Draft",
      unsentNotes: "",
      checks: [],
      approval: { status: "pending", action: "approve", destination: "", revision: rev, contentHash: `hash-${id}-r${rev}` },
      delivery: "unsent",
      pins: [],
      provenance: [],
      createdAt: 100,
      updatedAt: 100,
    });
    const loader = createActiveJobLoader((id) => new Promise<JobRecord | null>((resolve) => {
      if (id === "JOB-001") resolveFirst = resolve;
      else resolveSecond = resolve;
    }));
    const seen: string[] = [];
    const p1 = loader.load("JOB-001", (job) => { if (job) seen.push(job.id); });
    const p2 = loader.load("JOB-002", (job) => { if (job) seen.push(job.id); });
    resolveSecond(makeJob("JOB-002", 1));
    await p2;
    resolveFirst(makeJob("JOB-001", 1));
    await p1;
    expect(seen).toEqual(["JOB-002"]);

    // 2.5b: Job view state restoration (thread, artifact, revision, selection, unsent notes, scroll, focus).
    saveJobViewState("JOB-002", {
      threadId: "t-2",
      artifactId: "art-9",
      revision: 3,
      selection: "Paragraph 2",
      unsentNotes: "Check width",
      scrollTop: 420,
      focusSelector: "#note-input",
    });
    expect(readJobViewState("JOB-002")).toMatchObject({
      threadId: "t-2",
      artifactId: "art-9",
      revision: 3,
      selection: "Paragraph 2",
      unsentNotes: "Check width",
      scrollTop: 420,
      focusSelector: "#note-input",
    });

    // 2.5c: Scoped drafts isolated by project, job, and author; conflicts preserve BOTH versions.
    saveScopedDraft({ projectId: "proj-a", jobId: "JOB-002", author: "emilio" }, { text: "My local draft", baseRevision: 1 });
    saveScopedDraft({ projectId: "proj-b", jobId: "JOB-002", author: "emilio" }, { text: "Other project draft", baseRevision: 1 });
    expect(readScopedDraft({ projectId: "proj-a", jobId: "JOB-002", author: "emilio" })?.text).toBe("My local draft");
    expect(readScopedDraft({ projectId: "proj-b", jobId: "JOB-002", author: "emilio" })?.text).toBe("Other project draft");
    const conflicted = saveScopedDraft(
      { projectId: "proj-a", jobId: "JOB-002", author: "emilio" },
      { text: "Incoming", baseRevision: 2, incomingConflict: { text: "Remote update", revision: 2, author: "agent" } },
    );
    expect(conflicted.text).toBe("My local draft");
    expect(conflicted.conflictIncoming?.text).toBe("Remote update");

    // 2.8: Offline or stale mobile copy MUST be refused before sending approval.
    const liveJob = makeJob("JOB-002", 2);
    expect(canApproveMobileCopy({
      online: false,
      job: liveJob,
      expectedRevision: 2,
      expectedContentHash: liveJob.contentHash,
    })).toMatchObject({ ok: false, code: "offline" });
    expect(canApproveMobileCopy({
      online: true,
      job: liveJob,
      expectedRevision: 1,
      expectedContentHash: "old-hash",
    })).toMatchObject({ ok: false, code: "stale_copy" });
    expect(canApproveMobileCopy({
      online: true,
      job: liveJob,
      expectedRevision: 2,
      expectedContentHash: liveJob.contentHash,
    })).toEqual({ ok: true });
  });
});
