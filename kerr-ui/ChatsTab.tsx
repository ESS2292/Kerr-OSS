// Chats: a room of models. Consensus answers, discusses and votes; Evidence answers from given evidence and checks
// citations; Debate argues two positions and ends in a neutral synthesis.
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Markdown as ChatMarkdown } from "./lazy-tabs";
import { copyText } from "@/lib/copy-text";
import { quotaNote } from "./quota";
import {
  ask, createChat, deleteChat, listChats, loadChat, loadRoom, memberKey, MODE_LABEL, modeOf, patchChat, peekWarmChat, pick, prefetchChat, stop,
  type Chat, type ChatMember, type ChatPayer, type ChatSummary, type FamilyChoice, type MemberState, type Mode, type Question, type Side,
  connectZai, waitForChat, warmRoom, ZAI, OPEN_CHAT_EVENT, takeOpenChat,
} from "./chats-client";
import { badge, chatTime, chatTitle, rows, tug, turnoutLine, turnoutRows, waitingOn } from "./chats-view";
import { MicButton } from "./Composer";
import { BILLING_CHANGED, type Billing } from "./org-client";
import { saveMemoryPage } from "./ai-memory-client";
import { activePresetId, buildSeatPresets, downloadMarkdown, formatCouncilMarkdown } from "./chats-presets";
import { speakText, speechAvailable, useSpeakingId } from "./voice";
import { toast, undoable } from "./Toasts";
import { useElasticPill } from "./motion";
import { FROM_CHATS_EVENT } from "./ops";
import * as Icon from "./Icons";
import { signatureColor } from "./model-signature";
import { sortProviderModels } from "@/lib/model-priority";
import { elapsedSeconds, ThinkingRow } from "./thinking";
import { displayName } from "@/lib/display-name";
import { estimateLine, estimateRun, PAYER_LABEL, tokenText } from "./run-estimate";
import { chatMarkdown } from "./chat-share";
import { SharePreview } from "./SharePreview";
import { lastMode as lastUsedMode, orderedOutcomes, rememberMode } from "./mode-finder";
import { ExperimentPanel } from "./ExperimentPanel";
import { DecisionExperimentLedger } from "./DecisionExperimentLedger";
import { discardChatExperiments } from "./experiments";
import { TryBothSheet } from "./TryBothSheet";
import { downloadPage } from "./share-page";
import {
  clearSubmittedChatDraft, discardChatDraft, getChatDraft, lockChatSend, moveNewChatDraft, RESUME_CHAT_DRAFT_EVENT,
  takeResumeChatDraft, updateChatDraft, useChatDraft, useChatSending, type ChatDraft, type DraftEvidence,
} from "./chat-drafts";
import {
  CHATS_VIEWS, isUnread, markSeen, parseMentions, quoteDraft, readChatsView, readPinned, readSeen, readSteering, saveChatsView, saveSteering, togglePinned,
  type ChatsView,
} from "./chats-insights";
import { ChatsSidePanel } from "./ChatsSide";
import { patchJob, readChatDocDraft, resolveOrCreateJob, saveChatDocDraft, type ChatDocDraft } from "./jobs-client";
import { QuestionChips, SeatTargets, SteeringPill } from "./ChatsExtras";
import { LanesQuestion } from "./ChatsLanes";
import { ChatInsights } from "./ChatsInsights";
import { ChatsMission } from "./ChatsMission";

const STEP_LABEL: Record<Question["step"], string> = {
  answer: "answering", discuss1: "discussing", discuss2: "discussing", final: "settling final answers", vote: "voting",
  review: "checking citations", frame: "framing the debate", opening: "opening", rebuttal: "rebutting", synthesis: "writing the synthesis",
  remix: "remixing top seeds", rank: "ranking the top 5", lens: "responding from their lenses", brief: "writing the brief",
  risks: "hunting failure modes", draft: "writing the first draft", critique: "critiquing the draft", polish: "polishing the final piece",
  estimate: "making independent estimates", revise: "updating estimates (Round 2)", search: "searching the live web",
};

type ModeSpec = { id: Mode; tag: string; fast?: boolean; short: string; hint: string; placeholder: string };
const MODE_GROUPS: { category: string; items: ModeSpec[] }[] = [
  {
    category: "Decide & Verify",
    items: [
      { id: "consensus", tag: "Discuss + Vote", short: "All seats answer, discuss openly, and vote on the strongest answer.", hint: "Every model answers, they discuss, then vote on the best answer.", placeholder: "Ask the room…" },
      { id: "evidence", tag: "Citations", short: "Answer strictly from supplied sources; only supported claims win.", hint: "Every model answers from the evidence you give, citing it. Only supported answers can win.", placeholder: "Ask about the evidence…" },
      { id: "debate", tag: "2 Sides + Judge", short: "Two sides argue and rebut; neutral judge writes the synthesis.", hint: "Two sides argue opposing positions, rebut each other, and a neutral synthesis closes it. No vote.", placeholder: "Pose a question to debate…" },
      { id: "research", tag: "Live Web", short: "Retrieves live web sources [W1–W6], seats cross-check & cite → Research Brief.", hint: "Searches the live web first, feeds numbered sources to every seat, and writes a cited Web Research Brief.", placeholder: "What should the room research on the live web?…" },
    ],
  },
  {
    category: "Explore & Create",
    items: [
      { id: "compare", tag: "1 Round · Fast", fast: true, short: "All seats answer once in parallel (~1/4 tokens). Pin or escalate.", hint: "Every seat answers once in parallel and stops — pick a winner or escalate.", placeholder: "Ask all seats for fast side-by-side takes…" },
      { id: "brainstorm", tag: "Top 5 Ranked", short: "Divergent non-cliché pitches → remix best seeds → ranked shortlist.", hint: "Diverge without clichés, remix the sharpest seeds, then rank a Top 5 shortlist.", placeholder: "What are we brainstorming?…" },
      { id: "workshop", tag: "Draft → Polish", short: "1 seat drafts → room critiques clarity & tone → 1 polished final piece.", hint: "One seat drafts, the room critiques in parallel, and an editor weaves the polished final piece.", placeholder: "What should the room draft and polish?…" },
    ],
  },
  {
    category: "Strategize & Stress-Test",
    items: [
      { id: "boardroom", tag: "Expert Lenses", short: "Each seat gets a unique lens (Strategist, Skeptic, ROI…) → Decision Brief.", hint: "Assigns non-overlapping executive lenses across the room, then synthesizes a Decision Brief.", placeholder: "Pose a decision for the boardroom…" },
      { id: "premortem", tag: "Risk Audit", short: "Assume it failed 6 months from now → rank failure modes & fixes.", hint: "Assumes your plan failed 6 months out to expose blind spots and bulletproof fixes.", placeholder: "Describe the plan or idea to stress-test…" },
      { id: "forecast", tag: "Delphi Panel", short: "Independent estimates → 1 update round → median, range & swing factors.", hint: "Two-round Delphi forecast returning the panel median, spread, and key swing factors.", placeholder: "Ask a probability or numeric forecast question…" },
    ],
  },
];
const ALL_MODES: ModeSpec[] = MODE_GROUPS.flatMap((g) => g.items);
const modeSpec = (id: Mode): ModeSpec => ALL_MODES.find((m) => m.id === id) ?? ALL_MODES[0]!;
const MAX_EVIDENCE = 20;
const blankEvidence: DraftEvidence[] = [{ label: "", text: "" }];

function Badge({ label, size = 30, dim = false, index }: { label: string; size?: number; dim?: boolean; index?: number }) {
  const b = badge(label.replace(/\s*\(.*?\)/g, "") || label, index);
  return (
    <span className={`chat-badge${dim ? " dim" : ""}`} aria-hidden style={{ width: size, height: size, fontSize: Math.max(12, size * 0.38), background: `hsl(${b.hue} ${b.sat}% 22%)`, color: `hsl(${b.hue} ${Math.min(90, b.sat + 20)}% 80%)`, borderColor: `hsl(${b.hue} ${b.sat}% 40%)` }}>
      {b.text}
    </span>
  );
}

/** A member's colour as --lane: the left edge of its replies, and its dot on the orbit while the room works. */
function laneStyle(label: string, index?: number): CSSProperties {
  const b = badge(label.replace(/\s*\(.*?\)/g, "") || label, index);
  return { "--lane": `hsl(${b.hue} ${b.sat}% 62%)` } as CSSProperties;
}

const payerAccessClass = (payer?: ChatPayer) =>
  payer === "plan" ? "subscription" : payer === "metered" ? "pay-per-use" : payer === "local" ? "local" : "";

const experimentAnchor = (chatId: string, questionId: string) => `experiment-${chatId}-${questionId}`;
let consumedExperimentsRequest = 0;

export function ChatsTab({ experimentsRequest = 0 }: { experimentsRequest?: number } = {}) {
  const [list, setList] = useState<ChatSummary[]>([]);
  const [chat, setChat] = useState<Chat | null>(null);
  const [members, setMembers] = useState<MemberState[]>([]);
  const [billing, setBilling] = useState<Billing>();
  const [families, setFamilies] = useState<FamilyChoice[]>([]);
  const [room, setRoom] = useState<ChatMember[]>([]);
  const [generalRoom, setGeneralRoom] = useState<ChatMember[]>([]);
  const [zaiOpen, setZaiOpen] = useState(false);
  const [zaiKey, setZaiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [seatsOpen, setSeatsOpen] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [experimentsOpen, setExperimentsOpen] = useState(false);
  const [tryBothOpen, setTryBothOpen] = useState(false);
  const [experimentTarget, setExperimentTarget] = useState<{ chatId: string; questionId: string; sequence: number } | null>(null);
  const experimentsOpener = useRef<HTMLButtonElement>(null);
  const [opening, setOpening] = useState(false);
  const [view, setViewState] = useState<ChatsView>(readChatsView);
  const setView = (next: ChatsView) => { setViewState(next); saveChatsView(next); };
  const [listFilter, setListFilter] = useState<"all" | "running" | "unread" | "pinned">("all");
  const [targets, setTargets] = useState<string[] | null>(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [docOpen, setDocOpen] = useState(false);
  const [docSeed, setDocSeed] = useState<{ id: string; text: string; seq: number } | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const [steering, setSteeringState] = useState(readSteering);
  const setSteering = (next: string) => { setSteeringState(next); saveSteering(next); };
  const [seen, setSeen] = useState<Record<string, number>>(readSeen);
  const [pinned, setPinned] = useState<string[]>(readPinned);
  const [quote, setQuote] = useState<{ text: string; x: number; y: number } | null>(null);
  const openingRef = useRef(false);
  const navigation = useRef(0);
  const mounted = useRef(false);
  const [focusDraft, setFocusDraft] = useState(0);
  const focusedDraft = useRef(0);
  const question = useRef<HTMLTextAreaElement>(null);
  const channelRef = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [showJump, setShowJump] = useState(false);
  const modeId = useId();
  const modeTrigger = useRef<HTMLButtonElement>(null);
  const modeDone = useRef<HTMLButtonElement>(null);
  const chatId = chat?.id ?? null;
  const chatDraft = useChatDraft(chatId);
  const sending = useChatSending(chatId);
  const lastQuestion = chat?.questions.at(-1);
  const mode = chatDraft?.mode ?? (lastQuestion ? modeOf(lastQuestion) : "compare");
  const evidence = chatDraft?.evidence.length ? chatDraft.evidence : blankEvidence;
  const draft = chatDraft?.text ?? "";
  const title = chat?.title ?? "New chat";
  const setDraft = useCallback((text: string) => {
    if (openingRef.current) return;
    updateChatDraft(chatId, title, mode, { text });
    if (text.trim()) warmOnce(chatId ?? undefined);
  }, [chatId, title, mode]);
  const setMode = (next: Mode) => updateChatDraft(chatId, title, mode, { mode: next });
  const setEvidence = (next: DraftEvidence[]) => updateChatDraft(chatId, title, mode, { evidence: next });

  const closeMode = () => {
    setModeOpen(false);
    modeTrigger.current?.focus({ preventScroll: true });
  };
  const escapeMode = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !modeOpen) return;
    event.preventDefault();
    event.stopPropagation();
    closeMode();
  };
  useEffect(() => { if (modeOpen) modeDone.current?.focus({ preventScroll: true }); }, [modeOpen]);
  useEffect(() => {
    if (experimentsRequest && experimentsRequest !== consumedExperimentsRequest) {
      consumedExperimentsRequest = experimentsRequest;
      setExperimentsOpen(true);
    }
  }, [experimentsRequest]);
  useEffect(() => {
    if (!experimentTarget || opening || chat?.id !== experimentTarget.chatId) return;
    const position = document.getElementById(experimentAnchor(chat.id, experimentTarget.questionId));
    if (position) {
      position.focus({ preventScroll: true });
      position.scrollIntoView?.({ block: "start" });
    } else setError("The original Chats result is unavailable.");
  }, [chat?.id, experimentTarget, opening]);
  useEffect(() => {
    if (opening || focusDraft === focusedDraft.current) return;
    focusedDraft.current = focusDraft;
    question.current?.focus({ preventScroll: true });
  }, [focusDraft, opening]);

  const refreshList = useCallback(() => listChats().then(setList, () => undefined), []);
  const roomRequest = useRef(0);
  const reloadRoom = useCallback(async (force = false) => {
    const request = ++roomRequest.current;
    const r = await loadRoom({ force });
    if (request === roomRequest.current) {
      setBilling(r.billing); setMembers(r.members); setFamilies(r.families);
      setRoom(r.room); setGeneralRoom(r.generalRoom);
    }
    return r;
  }, []);
  useEffect(() => {
    const changed = () => { void reloadRoom(true).catch(e => setError(String(e))); };
    window.addEventListener(BILLING_CHANGED, changed);
    return () => window.removeEventListener(BILLING_CHANGED, changed);
  }, [reloadRoom]);
  useEffect(() => { void refreshList(); reloadRoom().catch(() => undefined); }, [refreshList, reloadRoom]);
  /** The seat a member sits in (Meta, ChatGPT, Claude, GitHub, ...), if any: one member per seat. */
  const familyOf = (m: Pick<ChatMember, "instanceId" | "model">) => families.find((f) => f.options.some((o) => o.instanceId === m.instanceId && o.model === m.model));
  // Before the first question: the General department seats (or highest usable seats), live from the server.
  const roomPreview: ChatMember[] = room.length ? room : members.filter((m) => m.usable);
  const seat = (m: ChatMember, keep?: Pick<ChatMember, "seatId" | "seatName">): ChatMember => ({
    instanceId: m.instanceId, model: m.model, label: m.label, engine: m.engine, direct: m.direct,
    ...(keep?.seatId ?? m.seatId ? { seatId: keep?.seatId ?? m.seatId } : {}),
    ...(keep?.seatName ?? m.seatName ? { seatName: keep?.seatName ?? m.seatName } : {}),
  });
  const rowIdOf = (m: ChatMember) => m.seatId ?? memberKey(m);

  const running = lastQuestion?.state === "running";
  const serverRunning = Boolean(running && lastQuestion && !lastQuestion.id.startsWith("opt-"));
  const updateShownChat = useCallback((next: Chat) => setChat((current) => {
    if (!current || current.id !== next.id) return current;
    const hasOptimistic = current.questions.some((q) => q.id.startsWith("opt-"));
    return hasOptimistic || current.updatedAt <= next.updatedAt ? next : current;
  }), []);
  useEffect(() => {
    if (!chat || !running || opening || lastQuestion?.id.startsWith("opt-")) return;
    // Long-poll: the server answers as soon as a post lands, so replies show instantly with no idle requests.
    const stop = new AbortController();
    const id = chat.id;
    let seen = chat.updatedAt;
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const next = await waitForChat(id, seen, stop.signal);
          if (stop.signal.aborted) return;
          if (next.updatedAt !== seen) {
            seen = next.updatedAt;
            updateShownChat(next);
          }
          if (next.questions.at(-1)?.state !== "running") { void refreshList(); return; }
        } catch {
          if (stop.signal.aborted) return;
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    })();
    return () => stop.abort();
  }, [chat?.id, running, opening, lastQuestion?.id, refreshList, updateShownChat]);
  const lastPostCount = chat?.questions.at(-1)?.posts.length ?? 0;
  const questionCount = chat?.questions.length ?? 0;
  useEffect(() => {
    const el = channelRef.current;
    if (!el) { end.current?.scrollIntoView({ block: "end" }); return; }
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (dist < 240) {
      end.current?.scrollIntoView({ block: "end" });
      setShowJump(false);
    }
  }, [lastPostCount, questionCount]);
  useEffect(() => { setShowJump(false); }, [chat?.id]);

  const act = (work: () => Promise<unknown>) => {
    const action = navigation.current;
    setError(null);
    void work().catch((e: Error) => { if (mounted.current && action === navigation.current) setError(e.message); });
  };
  const navigate = useCallback((getChat: () => Promise<Chat | null>, options: { keepDraft?: boolean; focus?: boolean } = {}) => {
    const action = ++navigation.current;
    openingRef.current = true;
    setOpening(true);
    setError(null);
    setModeOpen(false);
    setSeatsOpen(false);
    setSwitching(null);
    setAdding(false);
    setSharing(false);
    void getChat().then(next => {
      if (!mounted.current || action !== navigation.current) return;
      if (next && options.keepDraft) moveNewChatDraft(next.id, next.title);
      setChat(next);
      if (options.focus) setFocusDraft(value => value + 1);
    }).catch((e: Error) => {
      if (mounted.current && action === navigation.current) setError(e.message);
    }).finally(() => {
      if (!mounted.current || action !== navigation.current) return;
      openingRef.current = false;
      setOpening(false);
    });
  }, []);
  const open = useCallback((id: string | null, focus = false) => {
    if (!id) {
      navigate(() => Promise.resolve(null), { focus });
      return;
    }
    const warm = peekWarmChat(id);
    if (warm) {
      const action = ++navigation.current;
      openingRef.current = false;
      setOpening(false);
      setError(null);
      setModeOpen(false);
      setSeatsOpen(false);
      setSwitching(null);
      setAdding(false);
      setSharing(false);
      setChat(warm);
      if (focus) setFocusDraft((value) => value + 1);
      // Revalidate silently in the background so switching cached chats is instant on frame 0.
      void loadChat(id).then((fresh) => {
        if (mounted.current && action === navigation.current) updateShownChat(fresh);
      }).catch(() => undefined);
      return;
    }
    navigate(() => loadChat(id), { focus });
  }, [navigate, updateShownChat]);
  // A chat started from the Brain opens here, whether this tab was already mounted or mounts for it.
  useEffect(() => {
    mounted.current = true;
    const show = () => { const id = takeOpenChat(); if (id) { void refreshList(); open(id); } };
    const resumeDraft = () => { const target = takeResumeChatDraft(); if (target) open(target.chatId, true); };
    show();
    resumeDraft();
    window.addEventListener(OPEN_CHAT_EVENT, show);
    window.addEventListener(RESUME_CHAT_DRAFT_EVENT, resumeDraft);
    return () => {
      mounted.current = false;
      window.removeEventListener(OPEN_CHAT_EVENT, show);
      window.removeEventListener(RESUME_CHAT_DRAFT_EVENT, resumeDraft);
    };
  }, [open, refreshList]);
  // Runs on a click or a send, after the render that defined `presets`.
  const starterSeats = (): ChatMember[] | undefined => (presets.fast4.length ? presets.fast4.map((m) => seat(m)) : undefined);
  const makeChat = async (seats?: ChatMember[]) => {
    const created = await createChat(seats);
    void refreshList();
    return created;
  };
  const fresh = () => navigate(() => makeChat(starterSeats()));
  const forkWith = (seats: ChatMember[], text: string) => navigate(async () => {
    const created = await makeChat(seats.map((m) => seat(m)));
    updateChatDraft(created.id, created.title, mode, { text });
    return created;
  }, { focus: true });
  const followUpSeat = (key: string) => {
    setTargets([key]);
    question.current?.focus();
  };
  const pickQuote = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? "";
    const node = sel?.anchorNode;
    const el = node instanceof Element ? node : node?.parentElement;
    if (!text || text.length < 3 || !el?.closest(".post-text") || !sel?.rangeCount) { setQuote(null); return; }
    const box = sel.getRangeAt(0).getBoundingClientRect();
    setQuote({ text: text.slice(0, 1200), x: box.left + box.width / 2, y: box.top });
  };
  const askAboutQuote = (only?: string[]) => {
    if (!quote) return;
    if (only) setTargets(only);
    setDraft(quoteDraft(quote.text, draft));
    setQuote(null);
    window.getSelection()?.removeAllRanges();
    question.current?.focus();
  };
  const filled = filledEvidence(evidence);
  const presetPool = useMemo(() => (generalRoom.length ? generalRoom : roomPreview), [generalRoom, roomPreview]);
  const presets = useMemo(() => buildSeatPresets(presetPool), [presetPool]);
  const shown = chat?.members ?? (presets.fast4.length ? presets.fast4 : roomPreview);
  const previewSeats = shown.map(seat => ({
    ...seat, payer: members.find(m => m.instanceId === seat.instanceId)?.models.find(m => m.id === seat.model)?.payer,
  }));
  const ineligible = billing === "subscriptions-only" ? previewSeats.filter(m => m.payer !== "local" && m.payer !== "plan") : [];
  const billingBlock = ineligible.length ? `Choose a subscription or local model for ${ineligible.map(m => m.seatName ?? m.label).join(", ")} before sending.` : null;
  const canAnswer = shown.filter((m) => members.find((x) => x.instanceId === m.instanceId)?.usable ?? true).length;
  const blocked = billingBlock ?? (mode === "evidence" && !filled.length ? "Add at least one piece of evidence."
    : mode === "debate" && canAnswer < 2 ? `Debate needs at least 2 models that can answer now; this room has ${canAnswer}. Add a model or pick another mode.` : null);
  const runPrompt = (text: string, useMode: Mode, submitted?: ChatDraft, only?: string[] | null) => {
    if (!text || running || openingRef.current) return;
    if (billingBlock) { setError(billingBlock); return; }
    const releaseStart = lockChatSend(chatId);
    if (!releaseStart) return;
    const action = navigation.current;
    const seats = chat ? undefined : starterSeats();
    const optimisticId = `opt-${Date.now().toString(36)}`;
    const optimisticQuestion: Question = {
      id: optimisticId,
      text,
      mode: useMode,
      at: Date.now(),
      state: "running",
      step: "answer",
      posts: [],
      votes: [],
      out: [],
      ...(only?.length ? { only } : {}),
      ...(steering ? { steering } : {}),
    };
    setError(null);
    if (chat) {
      setChat((cur) => (cur && cur.id === chat.id ? { ...cur, questions: [...cur.questions, optimisticQuestion] } : cur));
      requestAnimationFrame(() => end.current?.scrollIntoView({ block: "end" }));
    }
    void (async () => {
      let releaseCreated: (() => void) | null = null;
      let draftOwner = chatId;
      let createdId: string | null = null;
      try {
        const current = chat ?? await makeChat(seats);
        if (!chat) {
          createdId = current.id;
          releaseCreated = lockChatSend(current.id);
          if (mounted.current && action === navigation.current) {
            moveNewChatDraft(current.id, current.title);
            draftOwner = current.id;
            setChat({ ...current, questions: [...current.questions, optimisticQuestion] });
          }
        }
        const sources = submitted ? filledEvidence(submitted.evidence) : [];
        const asked = await ask(current.id, text, {
          mode: useMode, ...(useMode === "evidence" ? { evidence: sources } : {}),
          ...(only?.length ? { only } : {}), ...(steering ? { steering } : {}),
        });
        if (submitted) clearSubmittedChatDraft(draftOwner, submitted.revision, useMode === "evidence");
        const next = asked.chat ?? await loadChat(current.id);
        updateShownChat(next);
        void refreshList();
      } catch (e) {
        const targetId = chat?.id ?? createdId;
        if (targetId && mounted.current) {
          setChat((cur) => (cur && cur.id === targetId ? { ...cur, questions: cur.questions.filter((q) => q.id !== optimisticId) } : cur));
        }
        if (mounted.current && action === navigation.current) setError(e instanceof Error ? e.message : String(e));
      } finally {
        releaseCreated?.();
        releaseStart();
      }
    })();
  };
  const send = () => {
    const snapshot = getChatDraft(chatId);
    if (!snapshot) return;
    const text = snapshot.text.trim();
    if (!text || running || sending || blocked || openingRef.current) return;
    setModeOpen(false);
    setSeatsOpen(false);
    const seatNames = (chat?.members ?? []).map((m) => ({ key: memberKey(m), names: [m.seatName, familyOf(m)?.label, m.label].filter((n): n is string => !!n) }));
    const mention = parseMentions(text, seatNames);
    const only = mention.only ?? targets;
    if (!mention.text) return;
    runPrompt(mention.text, snapshot.mode, snapshot, only);
    setTargets(null);
  };
  // Seats can be changed any time, before the first question too: update immediately and roll back on error.
  const setMembersOf = (next: ChatMember[]) => {
    if (openingRef.current || sending) return;
    if (chat) {
      const prev = chat.members;
      const targetId = chat.id;
      setChat((cur) => (cur && cur.id === targetId ? { ...cur, members: next } : cur));
      act(async () => {
        try {
          updateShownChat(await patchChat(targetId, { members: next }));
        } catch (e) {
          setChat((cur) => (cur && cur.id === targetId ? { ...cur, members: prev } : cur));
          throw e;
        }
      });
    } else {
      setRoom(next);
      navigate(() => makeChat(next), { keepDraft: true });
    }
  };
  const syncGeneralSeats = () => act(async () => {
    const r = await reloadRoom();
    if (chat) {
      updateShownChat(await patchChat(chat.id, { syncGeneral: true }));
    } else if (r.generalRoom.length) {
      setRoom(r.generalRoom);
    }
    setSwitching(null);
    setAdding(false);
  });
  const currentPreset = useMemo(() => activePresetId(shown, presets), [shown, presets]);
  const zai = () => act(async () => {
    await connectZai(zaiKey);
    setZaiKey(""); setZaiOpen(false); setAdding(false);
    const r = await reloadRoom();
    const best = r.families.find((f) => f.id === "glm")?.options.find((o) => !o.paid && /z\.ai/i.test(o.engine));
    if (best) setMembersOf([...shown.filter((m) => r.families.find((f) => f.id === "glm")?.options.every((o) => memberKey(o) !== memberKey(m)) ?? true), seat(best)]);
  });
  const indexOf = (key: string) => chat ? chat.members.findIndex((m) => memberKey(m) === key) : -1;
  const nameOf = useMemo(() => {
    const names = new Map<string, string>();
    for (const m of members) names.set(memberKey(m), m.label);
    for (const m of chat?.members ?? []) names.set(memberKey(m), m.seatName ? `${m.seatName} · ${m.label}` : m.label);
    return (key: string) => names.get(key) ?? key.split("::")[1] ?? key;
  }, [members, chat?.members]);

  useEffect(() => {
    if (!list.length) return;
    const now = readSeen();
    const fresh = list.filter((c) => now[c.id] === undefined);
    if (fresh.length) { let next = now; for (const c of fresh) next = markSeen(c.id, c.updatedAt); setSeen(next); }
  }, [list]);
  useEffect(() => {
    if (chat && view !== "mission") setSeen(markSeen(chat.id, chat.updatedAt));
  }, [chat?.id, chat?.updatedAt, view]);
  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === ";" && rootRef.current?.offsetParent) { e.preventDefault(); setSideOpen((v) => !v); }
    };
    const onNewChat = () => { setView("workspace"); freshRef.current(); };
    window.addEventListener("keydown", key);
    window.addEventListener("kerr:chats-new", onNewChat);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("kerr:chats-new", onNewChat);
    };
  }, []);
  useEffect(() => { setTargets(null); setQuote(null); }, [chat?.id]);

  const pinnedSet = useMemo(() => new Set(pinned), [pinned]);
  const runningCount = useMemo(() => list.reduce((n, c) => n + (c.running ? 1 : 0), 0), [list]);
  const unreadCount = useMemo(() => list.reduce((n, c) => n + (isUnread(c, seen) ? 1 : 0), 0), [list, seen]);
  const visibleChats = useMemo(
    () => [...list]
      .sort((a, b) => Number(pinnedSet.has(b.id)) - Number(pinnedSet.has(a.id)))
      .filter((c) => listFilter === "all" || (listFilter === "running" ? c.running : listFilter === "unread" ? isUnread(c, seen) : pinnedSet.has(c.id))),
    [list, pinnedSet, listFilter, seen],
  );

  const chatsRail = useElasticPill<HTMLUListElement>(`${chat?.id ?? ""}:${visibleChats.length}`, { selector: "button.on" });

  return (
    <section ref={rootRef} className={`chats view-${view}`}>
      <aside className="chats-list">
        <button className="chats-new" onClick={fresh} disabled={opening}>New chat</button>
        <div className="chats-tools-row">
          <button ref={experimentsOpener} type="button" className={`chats-tool-btn${experimentsOpen ? " on" : ""}`}
            onClick={() => setExperimentsOpen(value => !value)} aria-expanded={experimentsOpen}>Experiments</button>
          <button type="button" className={`chats-tool-btn${tryBothOpen ? " on" : ""}`} data-testid="try-both-toggle"
            onClick={() => setTryBothOpen(value => !value)} aria-expanded={tryBothOpen}>Try both</button>
        </div>
        <div className="chats-filter" role="group" aria-label="Show chats">
          <button type="button" className={listFilter === "all" ? "on" : ""} aria-pressed={listFilter === "all"} onClick={() => setListFilter("all")}>All</button>
          <button type="button" className={listFilter === "running" ? "on" : ""} aria-pressed={listFilter === "running"} onClick={() => setListFilter("running")}>Running{runningCount ? ` · ${runningCount}` : ""}</button>
          <button type="button" className={listFilter === "unread" ? "on" : ""} aria-pressed={listFilter === "unread"} onClick={() => setListFilter("unread")}>Unread{unreadCount ? ` · ${unreadCount}` : ""}</button>
          <button type="button" className={listFilter === "pinned" ? "on" : ""} aria-pressed={listFilter === "pinned"} onClick={() => setListFilter("pinned")}>Pinned</button>
        </div>
        <ul ref={chatsRail.containerRef} className="elastic-host elastic-vertical">
          <i ref={chatsRail.pillRef} className="elastic-pill" aria-hidden />
          {visibleChats.map((c) => {
            const isPinned = pinnedSet.has(c.id);
            return (
            <li key={c.id} className={`chat-row${isPinned ? " pinned" : ""}${isUnread(c, seen) && chat?.id !== c.id ? " unread" : ""}`}>
              <button className={chat?.id === c.id && view !== "mission" ? "on" : ""} onPointerEnter={() => prefetchChat(c.id)} onClick={() => { if (view === "mission") setView("workspace"); open(c.id); }}>
                <span className="chat-row-title" title={chatTitle(c.title, c.updatedAt)}>{c.title}</span>
                <time className="chat-row-time" dateTime={new Date(c.updatedAt).toISOString()}>{chatTime(c.updatedAt)}</time>
                {c.running && <i className="live-dot" aria-label="Working" />}
              </button>
              <button type="button" className="chat-pin" aria-pressed={isPinned} aria-label={isPinned ? `Unpin ${c.title}` : `Pin ${c.title}`}
                title={isPinned ? "Unpin" : "Pin to the top"} onClick={() => setPinned(togglePinned(c.id))}>
                <Icon.Pin size={12} aria-hidden />
              </button>
            </li>
            );
          })}
        </ul>
        {!list.length && <p className="quiet">Ask anything. Several models answer side by side; pick a mode to have them debate, research or vote.</p>}
      </aside>

      <div className="chats-main">
        <header className="chats-head">
          <h1>{view === "mission" ? "Mission control" : chat?.title ?? "New chat"}</h1>
          <div className="chats-head-actions">
            <div className="chats-views" role="tablist" aria-label="Chats view">
              {CHATS_VIEWS.map((v) => (
                <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={view === v.id ? "on" : ""} onClick={() => setView(v.id)}>{v.label}</button>
              ))}
            </div>
            {chat && view !== "mission" && (
              <>
                <button type="button" className={`ghost small${docOpen ? " on" : ""}`} aria-pressed={docOpen} title="Keep an editable document or preview beside this conversation while preserving manual edits" onClick={() => { setSideOpen(false); setDocOpen((v) => !v); }}>Draft</button>
                <button type="button" className={`ghost small${sideOpen ? " on" : ""}`} aria-pressed={sideOpen} title="Ask one seat about this chat without adding to it (Ctrl+;)" onClick={() => { setDocOpen(false); setSideOpen((v) => !v); }}>Side chat</button>
              </>
            )}
            {chat && chat.questions.length > 0 && view !== "mission" && (
              <button type="button" className="ghost small" title="Start a new chat with the same seats and your last question ready to edit" onClick={() => forkWith(chat.members, chat.questions.at(-1)!.text)}>Fork</button>
            )}
            <button type="button" className="seats-summary" onClick={() => setSeatsOpen((v) => !v)} aria-expanded={seatsOpen}>{shown.length} {shown.length === 1 ? "seat" : "seats"}</button>
            {chat && chat.questions.length > 0 && (
              <>
                <button className="ghost small" title="Copy the whole chat, with every model's reasoning, as Markdown" onClick={() => {
                  void copyText(chatMarkdown(chat, nameOf)).then(() => toast("Copied the chat as Markdown"), () => toast("Could not reach the clipboard", { tone: "error" }));
                }}>Copy as Markdown</button>
                <button className="ghost small" title="Download the whole chat as a Markdown file" onClick={() => { downloadMarkdown(chat.title, chatMarkdown(chat, nameOf)); toast("Downloaded the chat"); }}>Download .md</button>
                <button className="ghost small" title="Save the chat as one web page file you can open in any browser, email or post anywhere" onClick={() => {
                  const slug = chat.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "chat";
                  void downloadPage(`${slug}.html`, chat.title, chatMarkdown(chat, nameOf)).then(() => toast("Saved the chat as a web page"), () => toast("Could not build the web page", { tone: "error" }));
                }}>Web page</button>
                <button className="ghost small" title="Preview and download a copy without machine paths, keys or transcripts" onClick={() => setSharing(true)}>Share redacted…</button>
              </>
            )}
            {chat && <button className="ghost small" onClick={() => {
                // Gone from the list at once; deleted for good when the Undo toast closes.
                const gone = chat;
                open(null);
                setList((l) => l.filter((c) => c.id !== gone.id));
                undoable(`Deleted "${gone.title}"`, { commit: async () => {
                  await deleteChat(gone.id);
                  discardChatDraft(gone.id);
                  try { discardChatExperiments(gone.id); }
                  catch { toast("Couldn’t clear the chat’s local experiment history", { tone: "error" }); }
                  await refreshList();
                }, undo: () => refreshList() });
              }}>Delete</button>}
          </div>
        </header>

        {tryBothOpen && <TryBothSheet onClose={() => setTryBothOpen(false)} />}
        {experimentsOpen && <DecisionExperimentLedger
          rooms={list} chat={chat}
          onClose={() => { setExperimentsOpen(false); experimentsOpener.current?.focus(); }}
          onSelect={(targetChatId, questionId) => {
            setExperimentsOpen(false);
            setExperimentTarget(previous => ({ chatId: targetChatId, questionId, sequence: (previous?.sequence ?? 0) + 1 }));
            if (chat?.id !== targetChatId) open(targetChatId);
          }}
        />}

        {zaiOpen && (
          <form className="zai-connect" onSubmit={(e) => { e.preventDefault(); if (zaiKey.trim()) zai(); }}>
            <h3>Connect Z.ai</h3>
            <p className="quiet">GLM through your GLM Coding Plan: Kerr uses the plan's own coding endpoint, so answers come out of the plan, not a per-token balance.</p>
            <ol className="quiet">
              <li>Subscribe at <a href={ZAI.subscribe} target="_blank" rel="noreferrer">z.ai/subscribe</a> (skip if you already have a plan).</li>
              <li>Open <a href={ZAI.keys} target="_blank" rel="noreferrer">API Keys</a> and create a key under <b>Personal Coding Plan</b> (not Standard API Key).</li>
              <li>Paste it here.</li>
            </ol>
            <input type="password" autoComplete="off" placeholder="Coding Plan API key" value={zaiKey} onChange={(e) => setZaiKey(e.target.value)} aria-label="Z.ai Coding Plan API key" />
            <div className="row">
              <button type="submit" className="primary" disabled={!zaiKey.trim()}>Connect</button>
              <button type="button" className="ghost" onClick={() => { setZaiOpen(false); setZaiKey(""); }}>Cancel</button>
            </div>
          </form>
        )}

        {view === "mission" ? (
          <ChatsMission list={list} onChanged={() => void refreshList()} onOpen={(id) => { setView("workspace"); open(id); }} onDispatch={() => { setView("workspace"); fresh(); }} />
        ) : (<>
        <div className={`chats-body view-${view}`}>
        <div
          ref={channelRef}
          className="channel"
          onMouseUp={pickQuote}
          onKeyUp={pickQuote}
          onScroll={(e) => {
            setQuote(null);
            const el = e.currentTarget;
            setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight >= 240);
          }}
        >
          {!chat?.questions.length && (
            <div className="channel-empty">
              <h2>Ask the room</h2>
              <p className="quiet channel-empty-sub">Each seat is one AI model. They all get your question.</p>
              <p className="quiet">{mode === "consensus"
                ? `${shown.map((m) => displayName(m.seatName ?? m.label)).join(", ") || "Your models"} will answer, discuss in the open and vote on the best answer.`
                : `${shown.map((m) => displayName(m.seatName ?? m.label)).join(", ") || "Your models"}. ${modeSpec(mode).hint}`}</p>
            </div>
          )}
          {chat && view === "lanes" && chat.questions.map((q) => (
            <div key={`${chat.id}:${q.id}`} id={experimentAnchor(chat.id, q.id)} tabIndex={-1}>
              <LanesQuestion q={q} chat={chat} nameOf={nameOf} indexOf={indexOf} running={running}
                onPick={(key) => act(async () => updateShownChat(await pick(chat.id, q.id, key)))}
                onFollowUp={followUpSeat} />
            </div>
          ))}
          {view === "workspace" && chat?.questions.map((q) => (
            <QuestionView
              key={`${chat.id}:${q.id}`}
              q={q}
              chat={chat}
              nameOf={nameOf}
              indexOf={indexOf}
              running={running}
              experimentRequest={experimentTarget?.chatId === chat.id && experimentTarget.questionId === q.id ? experimentTarget.sequence : 0}
              onPick={(key) => act(async () => updateShownChat(await pick(chat.id, q.id, key)))}
              onEscalate={(text, target) => runPrompt(text, target)}
              onOpenDraft={(id, text) => {
                setSideOpen(false);
                setDocOpen(true);
                setDocSeed((prev) => ({ id, text, seq: (prev?.seq ?? 0) + 1 }));
              }}
            />
          ))}
          {chat && lastQuestion && lastQuestion.state !== "running" && (
            <QuestionChips q={lastQuestion} chat={chat} nameOf={nameOf} indexOf={indexOf} disabled={running || opening || sending}
              onRun={(text, opts) => runPrompt(text, opts.mode ?? mode, undefined, opts.only)} />
          )}
          <div ref={end} />
          {showJump && (
            <button type="button" className="jump-live" onClick={() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); setShowJump(false); }}>
              {running ? "Jump to live ↓" : "Jump to latest ↓"}
            </button>
          )}
        </div>
        {docOpen && chat ? (
          <ChatsDocPane chat={chat} incoming={docSeed} onClose={() => setDocOpen(false)} />
        ) : sideOpen && chat ? (
          <ChatsSidePanel chat={chat} nameOf={nameOf} indexOf={indexOf} onChat={updateShownChat} onClose={() => setSideOpen(false)} />
        ) : view === "workspace" && chat && chat.questions.length > 0 && (
          <ChatInsights chat={chat} nameOf={nameOf} indexOf={indexOf} onJump={(id) => document.getElementById(experimentAnchor(chat.id, id))?.scrollIntoView({ behavior: "smooth", block: "start" })} />
        )}
        </div>
        {quote && (
          <div className="quote-ask" style={{ left: quote.x, top: quote.y } as CSSProperties} onMouseDown={(e) => e.preventDefault()} role="group" aria-label="Ask about the selected text">
            <button type="button" onClick={() => askAboutQuote()}>Ask the room</button>
            {chat?.members.map((m, i) => (
              <button key={memberKey(m)} type="button" className="quote-seat" title={`Ask only ${nameOf(memberKey(m))}`} onClick={() => askAboutQuote([memberKey(m)])}
                style={{ "--c": signatureColor(nameOf(memberKey(m)), 62, i) } as CSSProperties}>
                <i aria-hidden />{nameOf(memberKey(m)).split(" · ")[0]}
              </button>
            ))}
          </div>
        )}

        {error && <p className="error chats-error" role="alert">{error}</p>}
        <div className="composer-wrap">
          {seatsOpen && (
            <div className="seats-pop" role="dialog" aria-label="Seats in this chat" onKeyDown={(e) => { if (e.key === "Escape") setSeatsOpen(false); }}>
              <p className="seats-pop-head">
                <span>Seats{generalRoom.length > 0 ? ` (${shown.length})` : ""}</span>
                <span className="seats-pop-actions">
                  {generalRoom.length > 0 && (
                    <button type="button" className="ghost small" onClick={syncGeneralSeats} title="Sync all seats to your General department agents and models">
                      Sync from General
                    </button>
                  )}
                  <button type="button" className="link" onClick={() => setSeatsOpen(false)}>Done</button>
                </span>
              </p>
              {presets.full.length >= 4 && (
                <div className="seat-presets" role="group" aria-label="Seat presets">
                  {presets.fast4.length < presets.full.length && (
                    <button type="button" className={`seat-preset${currentPreset === "fast4" ? " on" : ""}`} onClick={() => setMembersOf(presets.fast4.map((m) => seat(m)))}>
                      Fast {presets.fast4.length}
                    </button>
                  )}
                  {presets.frontier6.length < presets.full.length && presets.frontier6.length > presets.fast4.length && (
                    <button type="button" className={`seat-preset${currentPreset === "frontier6" ? " on" : ""}`} onClick={() => setMembersOf(presets.frontier6.map((m) => seat(m)))}>
                      Frontier {presets.frontier6.length}
                    </button>
                  )}
                  <button type="button" className={`seat-preset${currentPreset === "full" ? " on" : ""}`} onClick={() => setMembersOf(presets.full.map((m) => seat(m)))}>
                    Full {presets.full.length}
                  </button>
                  {currentPreset === "custom" && <span className="seat-preset on muted">Custom ({shown.length})</span>}
                </div>
              )}
              <div className="member-bar" aria-label="Models in this chat">
                {previewSeats.map((m, i) => {
                  const state = members.find((x) => x.instanceId === m.instanceId);
                  const off = state && !state.usable;
                  const family = familyOf(m);
                  const rid = rowIdOf(m);
                  const seatTitle = m.seatName ?? family?.label;
                  const engineModels = state ? sortProviderModels({ instanceId: state.instanceId }, state.models) : [];
                  const seatPayer = m.payer ?? "unknown";
                  const familySubOptions = family ? family.options.filter((o) => !o.paid) : [];
                  const familyApiOptions = family ? family.options.filter((o) => o.paid) : [];
                  return (
                    <span key={rid} className={`member${off ? " off" : ""}`} title={off ? `${seatTitle ? `${seatTitle} · ` : ""}${m.label}: ${memberWhy(state)}` : `${seatTitle ? `${seatTitle} · ` : ""}${m.label} (${PAYER_LABEL[seatPayer]})`}>
                      <button className="member-name" onClick={() => setSwitching(switching === rid ? null : rid)}>
                        <Badge label={seatTitle ?? m.label} size={22} dim={off} index={i} />{seatTitle && <b className="member-family">{seatTitle}</b>}{m.label}
                        <em className={`access ${payerAccessClass(seatPayer)}`}>{PAYER_LABEL[seatPayer]}</em>
                      </button>
                      <button className="member-x" aria-label={`Remove ${seatTitle ?? m.label}`} onClick={() => setMembersOf(shown.filter((x) => rowIdOf(x) !== rid))}>×</button>
                      {switching === rid && (m.seatId && engineModels.length > 0 ? (
                        <div className="menu member-menu">
                          <p className="menu-head">{seatTitle}: {m.engine} <em className={`access ${payerAccessClass(seatPayer)}`}>{PAYER_LABEL[seatPayer]}</em></p>
                          {engineModels.map((o) => (
                            <button key={o.id} className={o.id === m.model ? "on" : ""} onClick={() => { setSwitching(null); setMembersOf(shown.map((x) => rowIdOf(x) === rid ? { ...x, model: o.id, label: o.label } : x)); }}>
                              <span>{o.label}</span>
                              {o.payer && <em className={`access ${payerAccessClass(o.payer)}`}>{PAYER_LABEL[o.payer]}</em>}
                            </button>
                          ))}
                        </div>
                      ) : family ? (
                        <div className="menu member-menu">
                          <p className="menu-head">{family.label}: pick the model for this seat</p>
                          {familySubOptions.length > 0 && (
                            <>
                              <p className={`member-menu-cat ${family.id === "local" ? "local" : "subscription"}`}>
                                {family.id === "local" ? "Local · free on this PC" : "Subscriptions"}
                              </p>
                              {familySubOptions.map((o) => (
                                <button key={memberKey(o)} className={memberKey(o) === memberKey(m) ? "on" : ""} onClick={() => { setSwitching(null); setMembersOf(shown.map((x) => rowIdOf(x) === rid ? seat(o, m) : x)); }}>
                                  <span>{o.label} <span className="quiet">{o.engine}</span></span>
                                  <em className={`access ${family.id === "local" ? "local" : "subscription"}`}>{family.id === "local" ? "Local" : "Subscription"}</em>
                                </button>
                              ))}
                            </>
                          )}
                          {familyApiOptions.length > 0 && (
                            <>
                              <p className="member-menu-cat api">API keys · billed per token</p>
                              {familyApiOptions.map((o) => (
                                <button key={memberKey(o)} className={memberKey(o) === memberKey(m) ? "on" : ""} onClick={() => { setSwitching(null); setMembersOf(shown.map((x) => rowIdOf(x) === rid ? seat(o, m) : x)); }}>
                                  <span>{o.label} <span className="quiet">{o.engine}</span></span>
                                  <em className="access pay-per-use">API key</em>
                                </button>
                              ))}
                            </>
                          )}
                          {family.connect === "zai" && <button onClick={() => { setSwitching(null); setZaiOpen(true); }}>Connect Z.ai (GLM Coding Plan)…</button>}
                        </div>
                      ) : state && (
                        <div className="menu member-menu">
                          <p className="menu-head">{state.engine} <em className={`access ${payerAccessClass(seatPayer)}`}>{PAYER_LABEL[seatPayer]}</em></p>
                          {engineModels.map((o) => (
                            <button key={o.id} className={o.id === m.model ? "on" : ""} onClick={() => { setSwitching(null); setMembersOf(shown.map((x) => rowIdOf(x) === rid ? { ...x, model: o.id, label: o.label } : x)); }}>
                              <span>{o.label}</span>
                              {o.payer && <em className={`access ${payerAccessClass(o.payer)}`}>{PAYER_LABEL[o.payer]}</em>}
                            </button>
                          ))}
                        </div>
                      ))}
                    </span>
                  );
                })}
                <button className="member-add" aria-label="Add a model" onClick={() => setAdding((v) => !v)}>+</button>
                {adding && (() => {
                  const addTeam = generalRoom.filter((g) => !shown.some((x) => rowIdOf(x) === rowIdOf(g)));
                  const addFamilies = families.filter((f) => !shown.some((x) => !x.seatId && familyOf(x)?.id === f.id));
                  const subFamilies = addFamilies.filter((f) => f.options.some((o) => !o.paid) || f.connect === "zai");
                  const apiOnlyFamilies = addFamilies.filter((f) => f.options.length > 0 && f.options.every((o) => o.paid) && f.connect !== "zai");
                  const standalone = members.filter((m) => !familyOf(m) && !shown.some((x) => x.instanceId === m.instanceId));
                  const payerOfMember = (m: MemberState): ChatPayer => m.models.find((o) => o.id === m.model)?.payer ?? m.models[0]?.payer ?? "unknown";
                  const subStandalone = standalone.filter((m) => payerOfMember(m) !== "metered");
                  const apiStandalone = standalone.filter((m) => payerOfMember(m) === "metered");
                  return (
                    <div className="menu member-menu add">
                      {addTeam.length > 0 && (
                        <>
                          <p className="member-menu-cat">Your team</p>
                          {addTeam.map((g) => {
                            const gp = members.find((x) => x.instanceId === g.instanceId)?.models.find((o) => o.id === g.model)?.payer ?? "unknown";
                            return (
                              <button key={rowIdOf(g)} onClick={() => { setAdding(false); setMembersOf([...shown, seat(g)]); }}>
                                <Badge label={g.seatName ?? g.label} size={18} />
                                <span>{g.seatName ?? g.label} <span className="quiet">{g.label} · {g.engine}</span></span>
                                <em className={`access ${payerAccessClass(gp)}`}>{PAYER_LABEL[gp]}</em>
                              </button>
                            );
                          })}
                        </>
                      )}
                      {subFamilies.length > 0 && (
                        <>
                          <p className="member-menu-cat subscription">Model families · Subscriptions &amp; Local</p>
                          {subFamilies.map((f) => {
                            const best = f.options.find((o) => !o.paid) ?? f.options[0];
                            const isLoc = f.id === "local";
                            return (
                              <span key={f.id} className="add-seat">
                                {best && (
                                  <button onClick={() => { setAdding(false); setMembersOf([...shown, seat(best)]); }}>
                                    <Badge label={f.label} size={18} />
                                    <span>{f.label} <span className="quiet">{best.label} · {best.engine}</span></span>
                                    <em className={`access ${best.paid ? "pay-per-use" : isLoc ? "local" : "subscription"}`}>
                                      {best.paid ? "API key" : isLoc ? "Local" : "Subscription"}
                                    </em>
                                  </button>
                                )}
                                {f.connect === "zai" && (
                                  <button onClick={() => { setAdding(false); setZaiOpen(true); }}>
                                    <Badge label={f.label} size={18} />
                                    <span>{f.label} <span className="quiet">Connect Z.ai (GLM Coding Plan)…</span></span>
                                    <em className="access subscription">Subscription</em>
                                  </button>
                                )}
                              </span>
                            );
                          })}
                        </>
                      )}
                      {apiOnlyFamilies.length > 0 && (
                        <>
                          <p className="member-menu-cat api">Model families · API keys</p>
                          {apiOnlyFamilies.map((f) => {
                            const best = f.options[0]!;
                            return (
                              <span key={f.id} className="add-seat">
                                <button onClick={() => { setAdding(false); setMembersOf([...shown, seat(best)]); }}>
                                  <Badge label={f.label} size={18} />
                                  <span>{f.label} <span className="quiet">{best.label} · {best.engine}</span></span>
                                  <em className="access pay-per-use">API key</em>
                                </button>
                              </span>
                            );
                          })}
                        </>
                      )}
                      {subStandalone.length > 0 && (
                        <>
                          <p className="member-menu-cat subscription">Subscription &amp; local engines</p>
                          {subStandalone.map((m) => {
                            const p = payerOfMember(m);
                            return (
                              <button key={memberKey(m)} disabled={!m.usable} title={m.reason ? memberWhy(m) : undefined} onClick={() => { setAdding(false); setMembersOf([...shown, seat(m)]); }}>
                                <Badge label={m.label} size={18} dim={!m.usable} />
                                <span>{m.engine} <span className="quiet">{m.label}{m.reason ? ` · ${memberWhy(m)}` : ""}</span></span>
                                <em className={`access ${payerAccessClass(p)}`}>{PAYER_LABEL[p]}</em>
                              </button>
                            );
                          })}
                        </>
                      )}
                      {apiStandalone.length > 0 && (
                        <>
                          <p className="member-menu-cat api">API key engines · billed per token</p>
                          {apiStandalone.map((m) => (
                            <button key={memberKey(m)} disabled={!m.usable} title={m.reason ? memberWhy(m) : undefined} onClick={() => { setAdding(false); setMembersOf([...shown, seat(m)]); }}>
                              <Badge label={m.label} size={18} dim={!m.usable} />
                              <span>{m.engine} <span className="quiet">{m.label}{m.reason ? ` · ${memberWhy(m)}` : ""}</span></span>
                              <em className="access pay-per-use">API key</em>
                            </button>
                          ))}
                        </>
                      )}
                      {members.length === 0 && <p className="quiet">No connected models can answer yet. Connect engines in Settings › AI, or import them in Settings › Engines and billing.</p>}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
          {sharing && chat && <SharePreview title={chat.title} markdown={chatMarkdown(chat, nameOf)} fileBase={chat.title} onClose={() => setSharing(false)} />}
          {modeOpen && (
            <div id={modeId} className="mode-pop" role="dialog" aria-label="Choose room mode" onKeyDown={escapeMode}>
              <div className="mode-pop-head">
                <strong>Choose room mode · {ALL_MODES.length} protocols</strong>
                <button ref={modeDone} type="button" className="link" onClick={closeMode}>Done</button>
              </div>
              <div className="mode-finder" role="group" aria-label="What do you want from the room?">
                <span className="mode-cat-label">What do you want?</span>
                <div className="mode-finder-chips">
                  {orderedOutcomes(lastUsedMode()).map((o) => (
                    <button key={o.id} type="button" className={`ask-chip${mode === o.mode ? " on" : ""}`} title={o.needs ?? MODE_LABEL[o.mode]}
                      onClick={() => { setMode(o.mode); rememberMode(o.mode); closeMode(); if (o.needs) toast(o.needs); }}>{o.want}</button>
                  ))}
                </div>
              </div>
              <div className="mode-cat-grid">
                {MODE_GROUPS.map((group) => (
                  <div key={group.category} className="mode-cat">
                    <span className="mode-cat-label">{group.category}</span>
                    {group.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`mode-card${mode === item.id ? " on" : ""}`}
                        onClick={() => { setMode(item.id); rememberMode(item.id); closeMode(); }}
                      >
                        <span className="mode-card-head">
                          <strong>{MODE_LABEL[item.id]}</strong>
                          <em className={`mode-tag${item.fast ? " fast" : ""}`}>{item.tag}</em>
                        </span>
                        <small>{item.short}</small>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        <form className="chats-composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <div className="composer-top">
            <button
              ref={modeTrigger}
              type="button"
              className={`mode-trigger${modeOpen ? " on" : ""}`}
              aria-expanded={modeOpen}
              aria-haspopup="dialog"
              aria-controls={modeOpen ? modeId : undefined}
              disabled={running || opening}
              onKeyDown={escapeMode}
              onClick={() => { setSeatsOpen(false); if (modeOpen) closeMode(); else setModeOpen(true); }}
              title="Switch council mode"
            >
              <i className="mode-dot" aria-hidden />
              <span>{MODE_LABEL[mode]}</span>
              <span className="mode-caret" aria-hidden>▾</span>
            </button>
            <span className="quiet mode-hint">{blocked ?? modeSpec(mode).hint}</span>
            <SteeringPill value={steering} onChange={setSteering} />
            <button type="button" className={`seats-toggle${seatsOpen ? " on" : ""}`} aria-expanded={seatsOpen} onClick={() => { setModeOpen(false); setSeatsOpen((v) => !v); }} title="Seats: each seat is one AI model answering in this chat. Click to change them.">
                <span className="seat-stack" aria-hidden>{shown.slice(0, 5).map((m, i) => <Badge key={rowIdOf(m)} label={m.seatName ?? familyOf(m)?.label ?? m.label} size={18} index={i} />)}</span>
                {shown.length} {shown.length === 1 ? "seat" : "seats"}
              </button>
          </div>
          <SeatTargets chat={chat} targets={targets} onChange={setTargets} nameOf={nameOf} indexOf={indexOf} />
          {mode === "evidence" && <EvidenceEditor items={evidence} onChange={setEvidence} disabled={running || opening} />}
          {/* Before Send: what this question will take, who pays, and a cheaper way when there is one. */}
          {draft.trim() && !running && (() => {
            const estimate = estimateRun(mode, previewSeats);
            const cheaper = mode !== "compare" ? estimateRun("compare", previewSeats) : null;
            return (
              <p className="run-estimate" title="A rough estimate from this mode's rounds and the seats in the chat. Actual use depends on answer length.">
                <span>{estimateLine(estimate)}</span>
                {cheaper && <button type="button" className="link" onClick={() => setMode("compare")}>Cheaper: Quick Compare, ~{cheaper.calls} calls, {tokenText(cheaper.tokens)}</button>}
              </p>
            );
          })()}
          <div className={`composer-box${running ? " room-live" : ""}`}>
            {running && (
              <span className="seat-orbit" aria-hidden>
                {shown.map((m, i) => <i key={rowIdOf(m)} style={{ ...laneStyle(m.seatName ?? familyOf(m)?.label ?? m.label, i), animationDelay: `${(-i * 7) / Math.max(shown.length, 1)}s` } as CSSProperties} />)}
              </span>
            )}
            <textarea ref={question} dir="auto" rows={2} value={draft} placeholder={modeSpec(mode).placeholder} aria-label="Question" disabled={opening} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
            <div className="composer-bar">
            {!opening && <MicButton draftId={chatId ?? "new-chat"} text={draft} onText={setDraft} onError={setError} />}
            {serverRunning
              ? <button type="button" className="ghost" onClick={() => chat && act(() => stop(chat.id))}>Stop</button>
              : <button className="primary send-btn" aria-label="Send" title="Send (Enter)" disabled={!draft.trim() || Boolean(blocked) || opening || sending || running}>
                  <Icon.ArrowUp size={15} strokeWidth={2.25} aria-hidden />
                </button>}
            </div>
          </div>
        </form>
        </div>
        </>)}
      </div>
    </section>
  );
}

const POST_LABEL: Partial<Record<Question["step"], string>> = {
  final: "final answer", discuss1: "discussion", discuss2: "discussion", review: "citation check", frame: "positions",
  opening: "opening", rebuttal: "rebuttal", synthesis: "synthesis",
  remix: "remix", rank: "top 5", lens: "lens", brief: "brief", risks: "failure modes",
  draft: "draft", critique: "critique", polish: "polished", estimate: "round 1", revise: "round 2",
};

/** Isolated 500ms grace countdown pill so ticking never re-renders the whole QuestionView tree. */
function GracePill({ graceUntil }: { graceUntil?: number }) {
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!graceUntil) return;
    const bump = () => { if (!document.hidden) setNowTick(Date.now()); };
    setNowTick(Date.now());
    const t = window.setInterval(bump, 500);
    document.addEventListener("visibilitychange", bump);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", bump); };
  }, [graceUntil]);
  if (!graceUntil) return null;
  const left = Math.max(0, Math.ceil((graceUntil - nowTick) / 1000));
  if (left <= 0) return null;
  return <span className="chat-grace-pill">{left}s grace</span>;
}

export const QuestionView = memo(function QuestionView({
  q, chat, nameOf, indexOf, running, onPick, onEscalate, onOpenDraft, experimentRequest = 0,
}: {
  q: Question; chat: Chat; nameOf: (key: string) => string; indexOf: (key: string) => number;
  running: boolean; onPick: (key: string) => void; onEscalate: (text: string, target: Mode) => void;
  onOpenDraft?: (id: string, text: string) => void;
  experimentRequest?: number;
}) {
  const [open, setOpen] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  const done = q.state !== "running";
  const mode = modeOf(q);
  const thoughtSeconds = elapsedSeconds(q.at, q.posts.reduce((latest, post) => Math.max(latest, post.at), q.at));
  const liveDetail = q.stepProgress?.total
    ? `${STEP_LABEL[q.step]} · ${q.stepProgress.done}/${q.stepProgress.total}`
    : STEP_LABEL[q.step];
  const hideLog = `Hide the ${mode === "debate" ? "debate" : mode === "evidence" ? "answers and checks" : "full room log"}`;
  const showLog = mode === "debate" ? "See the openings and rebuttals" : mode === "evidence" ? "See every answer and the citation checks" : "See every seat's replies";
  const o = q.outcome;
  const settledKey = q.picked ?? (o && (o.kind === "winner" || o.kind === "single" || o.kind === "grounded") ? o.memberKey : null);
  const summaryOutcome = o?.kind === "summary" ? o : null;
  const textOf = (key: string) => {
    if (mode === "evidence") { const a = q.posts.find((p) => p.step === "answer" && p.memberKey === key && !p.failed); return a?.grounding?.conclusion || a?.text || ""; }
    return (q.posts.find((p) => p.step === "final" && p.memberKey === key && !p.failed) ?? q.posts.find((p) => p.step === "answer" && p.memberKey === key && !p.failed))?.text ?? "";
  };
  const summaryText = summaryOutcome
    ? q.posts.find((p) => p.step === summaryOutcome.step && p.memberKey === summaryOutcome.memberKey && !p.failed)?.text ?? ""
    : "";
  const working = waitingOn(q, chat.members);
  const all = rows(q);
  const question = all[0]!;
  const sideName = (side?: Side) => side ? ` · side ${side}` : "";
  const lensOf = (key: string) => q.boardroom?.roles[key];
  const speakingId = useSpeakingId();
  const canSpeak = speechAvailable();
  const [savedMem, setSavedMem] = useState(false);
  const [savingMem, setSavingMem] = useState(false);
  const graceUntil = q.state === "running" ? q.stepProgress?.graceUntil : undefined;
  const streamingDrafts = useMemo(() => {
    if (q.state !== "running" || !q.liveDrafts) return [];
    const posted = new Set(q.posts.filter((p) => p.step === q.step).map((p) => p.memberKey));
    return Object.entries(q.liveDrafts)
      .filter(([key, d]) => d.step === q.step && d.text.trim() && !posted.has(key))
      .map(([key, d]) => ({ key, step: d.step, text: d.text }));
  }, [q.state, q.liveDrafts, q.posts, q.step]);
  const saveToMemory = async (title: string, body: string, author?: string) => {
    if (savingMem || !body.trim()) return;
    setSavingMem(true);
    const md = formatCouncilMarkdown({
      modeLabel: MODE_LABEL[mode],
      prompt: question.kind === "question" ? question.text : q.text,
      title,
      author,
      body,
      forecast: q.forecast,
      at: q.at,
    });
    const res = await saveMemoryPage({ title, body: md, mode });
    setSavingMem(false);
    if (res.ok) {
      setSavedMem(true);
      toast(`Saved to ai-memory (${res.path ?? "wiki"})`);
    } else {
      toast(res.error ?? "Could not save to ai-memory", { tone: "error" });
    }
  };
  const exportMd = (title: string, body: string, author?: string) => {
    const md = formatCouncilMarkdown({
      modeLabel: MODE_LABEL[mode],
      prompt: question.kind === "question" ? question.text : q.text,
      title,
      author,
      body,
      forecast: q.forecast,
      at: q.at,
    });
    downloadMarkdown(`${mode}-${title}`, md);
    toast("Exported Markdown");
  };

  return (
    <article className={`question mode-${mode}`} id={experimentAnchor(chat.id, q.id)} tabIndex={-1}>
      {question.kind === "question" && (
        <div className="row you"><span className="chat-badge you" aria-hidden>You</span><div>
          <strong>You</strong> <span className={`mode-chip ${mode}`}>{MODE_LABEL[mode]}</span>{q.only?.length ? <span className="only-chip">to {q.only.map((k) => nameOf(k).split(" · ")[0]).join(", ")}</span> : null}{q.steering ? <span className="only-chip" title={q.steering}>rules on</span> : null}{q.memoryCount ? <span className="mem-recall-pill" title="Recalled durable notes from Kerr's local ai-memory">ai-memory · {q.memoryCount}</span> : null}
          <p>{question.text}</p>
          {q.evidence?.length ? <EvidenceList items={q.evidence} /> : null}
          {q.sources?.length ? (
            <div className="web-sources" aria-label="Live web sources">
              {q.sources.map((s) => (
                <a key={s.id} className="web-source-chip" href={s.url} target="_blank" rel="noreferrer" title={`${s.title}\n${s.snippet || s.url}`}>
                  <b>{s.id}</b> <span>{s.domain}</span>
                </a>
              ))}
            </div>
          ) : null}
        </div></div>
      )}
      {(done || open) && q.boardroom && (
        <div className="boardroom-lenses" aria-label="Assigned boardroom lenses">
          {Object.entries(q.boardroom.roles).map(([key, role]) => (
            <span key={key} className="lens-chip"><b>{nameOf(key).split(" · ")[0]}</b> {role}</span>
          ))}
        </div>
      )}
      {(done || open) && q.debate && (
        <div className="positions">
          {(["A", "B"] as const).map((side) => (
            <div key={side} className={`position side-${side}`}><b>Side {side}</b> {q.debate!.positions[side]}<span className="quiet"> · {q.debate!.sides[side].map(nameOf).join(", ")}</span></div>
          ))}
          <DebateTug q={q} />
          <div className="quiet position-judge">{q.debate.judge ? `Judge: ${nameOf(q.debate.judge)}, who argues neither side.` : "No third model to judge: the summary will not give a verdict."}{q.debate.framed ? "" : " Positions are plain for and against: the framing reply could not be read."}</div>
        </div>
      )}
      {q.state === "running" && (
        <ThinkingRow
          running
          startedAt={q.at}
          detail={liveDetail}
          actionLabel={open ? "Hide live steps" : "Show live steps"}
          onAction={() => setOpen((v) => !v)}
        />
      )}
      {done && q.posts.length > 0 && (
        <ThinkingRow
          running={false}
          seconds={thoughtSeconds}
          actionLabel={mode === "compare" ? undefined : open ? hideLog : showLog}
          onAction={mode === "compare" ? undefined : () => setOpen((v) => !v)}
        />
      )}
      {(open && (mode !== "compare" || !done)) && all.slice(1).map((r) => r.kind === "divider"
        ? <div key={r.id} className="divider"><span>{r.text}</span></div>
        : r.kind === "post" && (
          <div key={r.id} className={`row lane${r.failed ? " failed" : ""}${r.side ? ` side-${r.side}` : ""}`} style={{ ...laneStyle(nameOf(r.memberKey), indexOf(r.memberKey)), "--lane": signatureColor(nameOf(r.memberKey), 60, indexOf(r.memberKey)) } as React.CSSProperties}>
            <Badge label={nameOf(r.memberKey)} index={indexOf(r.memberKey)} />
            <div>
              <strong>{nameOf(r.memberKey)}</strong> <span className="quiet step">{(lensOf(r.memberKey) && r.step === "lens" ? lensOf(r.memberKey)! : (POST_LABEL[r.step] ?? "")) + sideName(r.side)}</span>
              {mode === "evidence" && r.step === "answer" && !r.failed && q.report?.unsupported.includes(r.memberKey) && <span className="tag warn">not supported by the evidence</span>}
              {r.failed ? <p className="quiet">didn't answer ({r.failed})</p> : <div className="post-text md"><ChatMarkdown text={r.text} /></div>}
            </div>
          </div>
        ))}
      {open && q.state === "running" && q.stepProgress && q.stepProgress.total > 0 && (
        <div className="chat-progress" aria-live="polite">
          <div className="chat-progress-row">
            <strong>{q.stepProgress.done}/{q.stepProgress.total}</strong>
            <span className="quiet">complete · {STEP_LABEL[q.step]}</span>
            <GracePill graceUntil={graceUntil} />
          </div>
          <div className="chat-progress-track">
            <i style={{ width: `${Math.min(100, Math.round((q.stepProgress.done / Math.max(1, q.stepProgress.total)) * 100))}%` }} />
          </div>
        </div>
      )}
      {open && streamingDrafts.map((d) => (
        <div key={`live-${d.key}`} className="row lane streaming" style={{ ...laneStyle(nameOf(d.key), indexOf(d.key)), "--lane": signatureColor(nameOf(d.key), 60, indexOf(d.key)) } as React.CSSProperties}>
          <Badge label={nameOf(d.key)} index={indexOf(d.key)} />
          <div>
            <strong>{nameOf(d.key)}</strong> <span className="quiet step">{(lensOf(d.key) && d.step === "lens" ? lensOf(d.key)! : (POST_LABEL[d.step] ?? STEP_LABEL[d.step]))} · streaming</span>
            <div className="post-text md"><ChatMarkdown text={d.text} streaming /><span className="stream-cursor" aria-hidden /></div>
          </div>
        </div>
      ))}
      {open && q.state === "running" && working.length > 0 && (
        <div className="chats-delib-bar" aria-label="Models deliberating">
          {working.map((key) => {
            const seatColor = signatureColor(nameOf(key), 62, indexOf(key));
            return (
              <span key={`delib-${key}`} className="chats-delib-pill live" style={{ "--seat-color": seatColor } as React.CSSProperties}>
                <i aria-hidden />
                {nameOf(key)}
              </span>
            );
          })}
        </div>
      )}
      {open && working.length > 0 && (
        <div className="typing">{working.filter((k) => !streamingDrafts.some((d) => d.key === k)).map((key) => <span key={key}><Badge label={nameOf(key)} size={18} index={indexOf(key)} /> {nameOf(key)}</span>)} <em>{STEP_LABEL[q.step]}</em><i className="dots"><b /><b /><b /></i></div>
      )}
      {done && o?.kind === "compare" && (
        <div className="compare-wrap">
          <div className="compare-grid">
            {o.memberKeys.map((key) => {
              const pinned = q.picked === key;
              const seatColor = signatureColor(nameOf(key), 60, indexOf(key));
              return (
                <div key={key} className={`compare-card seat-signed${pinned ? " pinned" : ""}`} style={{ "--seat-color": seatColor } as React.CSSProperties}>
                  <header>
                    <Badge label={nameOf(key)} size={20} index={indexOf(key)} />
                    <strong>{nameOf(key)}</strong>
                    {pinned && <span className="compare-pin-tag">Pinned</span>}
                  </header>
                  <div className="post-text md"><ChatMarkdown text={textOf(key)} /></div>
                  <div className="compare-card-foot">
                    <button type="button" className={pinned ? "primary small" : "ghost small"} onClick={() => onPick(key)}>
                      {pinned ? "★ Pinned" : "Pin winner"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {question.kind === "question" && (
            <div className="compare-actions">
              <button type="button" className="ghost small" disabled={running} onClick={() => onEscalate(question.text, "consensus")}>Escalate → Consensus</button>
              <button type="button" className="ghost small" disabled={running} onClick={() => onEscalate(question.text, "debate")}>Escalate → Debate</button>
              <button type="button" className="ghost small" disabled={running} onClick={() => onEscalate(question.text, "boardroom")}>Escalate → Boardroom</button>
              {q.picked && (
                <>
                  <button type="button" className="ghost small" title="Start a Code session that builds this pick" onClick={() => { void saveToMemory(`Quick Compare · ${question.text.slice(0, 48)}`, textOf(q.picked!), nameOf(q.picked!)); window.dispatchEvent(new CustomEvent(FROM_CHATS_EVENT, { detail: { question: question.text, answer: textOf(q.picked!), queue: false } })); }}>Do this in Code</button>
                  <button type="button" className="ghost small" title="Add it to the overnight queue" onClick={() => window.dispatchEvent(new CustomEvent(FROM_CHATS_EVENT, { detail: { question: question.text, answer: textOf(q.picked!), queue: true } }))}>Add to the queue</button>
                  <button type="button" className="ghost small" disabled={savingMem} onClick={() => void saveToMemory(`Quick Compare · ${question.text.slice(0, 48)}`, textOf(q.picked!), nameOf(q.picked!))}>
                    {savedMem ? "Saved ✓" : savingMem ? "Saving…" : "Save to ai-memory"}
                  </button>
                  <button type="button" className="ghost small" onClick={() => exportMd(`Quick Compare`, textOf(q.picked!), nameOf(q.picked!))}>
                    Export .md
                  </button>
                  {canSpeak && (
                    <button type="button" className="ghost small" onClick={() => speakText(`chats-${q.id}-pick`, textOf(q.picked!))}>
                      {speakingId === `chats-${q.id}-pick` ? "Stop" : "Speak"}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
      {summaryOutcome && (
        <div className="answer-card pinned">
          <div className="verdict-seal">Synthesis verdict</div>
          <header>
            <span className="star" aria-hidden>★</span> {summaryOutcome.title}
            <span className="quiet"> · synthesized by {nameOf(summaryOutcome.memberKey)}</span>
          </header>
          {q.forecast && <ForecastGauge forecast={q.forecast} nameOf={nameOf} />}
          <div className="post-text md"><ChatMarkdown text={summaryText} /></div>
          {question.kind === "question" && (
            <div className="answer-actions">
              <button className="primary small" title="Start a Code session that builds this answer" onClick={() => { void saveToMemory(summaryOutcome.title, summaryText, nameOf(summaryOutcome.memberKey)); window.dispatchEvent(new CustomEvent(FROM_CHATS_EVENT, { detail: { question: question.text, answer: summaryText, queue: false } })); }}>Do this in Code</button>
              <button className="ghost small" title="Add it to the overnight queue" onClick={() => window.dispatchEvent(new CustomEvent(FROM_CHATS_EVENT, { detail: { question: question.text, answer: summaryText, queue: true } }))}>Add to the queue</button>
              <button className="ghost small" disabled={savingMem} title="Save this outcome as a durable wiki page in Kerr's ai-memory" onClick={() => void saveToMemory(summaryOutcome.title, summaryText, nameOf(summaryOutcome.memberKey))}>
                {savedMem ? "Saved ✓" : savingMem ? "Saving…" : "Save to ai-memory"}
              </button>
              <button className="ghost small" title="Download this outcome as Markdown" onClick={() => exportMd(summaryOutcome.title, summaryText, nameOf(summaryOutcome.memberKey))}>Export .md</button>
              {onOpenDraft && (
                <button type="button" className="ghost small" title="Keep this output beside the conversation and edit safely" onClick={() => onOpenDraft(q.id, summaryText)}>Open in Draft</button>
              )}
              <button type="button" className={`ghost small${whyOpen ? " on" : ""}`} aria-expanded={whyOpen} title="Inspect original instruction, owner, and evidence" onClick={() => setWhyOpen((v) => !v)}>Why this?</button>
              {canSpeak && (
                <button className="ghost small" title="Read this summary aloud" onClick={() => speakText(`chats-${q.id}-summary`, summaryText)}>
                  {speakingId === `chats-${q.id}-summary` ? "Stop" : "Speak"}
                </button>
              )}
            </div>
          )}
          {whyOpen && (
            <dl className="why-this-box" aria-label="Answer provenance">
              <dt>Instruction</dt><dd>{question.kind === "question" ? question.text : q.text}</dd>
              <dt>Owner & mode</dt><dd>{nameOf(summaryOutcome.memberKey)} · {MODE_LABEL[mode]} ({q.posts.filter((p) => !p.failed).length} seat replies)</dd>
              <dt>Evidence</dt><dd>{q.sources?.length ? `${q.sources.length} web sources cited` : q.evidence?.length ? `${q.evidence.length} supplied evidence items` : "Synthesized from seat replies"}</dd>
            </dl>
          )}
        </div>
      )}
      {q.state !== "running" && <ExperimentPanel chatId={chat.id} q={q} nameOf={nameOf} openRequest={experimentRequest} />}
      {q.state === "awaiting-pick" && o?.kind === "tie" && (
        <div className="tie">
          <p>{o.basis === "evidence"
            ? <><strong>Equally supported.</strong> These answers cite the evidence equally well. Pick the one you want pinned.</>
            : <><strong>Tie</strong> at {o.votes} {o.votes === 1 ? "vote" : "votes"} each. Pick the answer you want pinned.</>}</p>
          <div className="tie-grid">
            {o.memberKeys.map((key) => (
              <div key={key} className="answer-card seat-signed" style={{ "--seat-color": signatureColor(nameOf(key), 60, indexOf(key)) } as React.CSSProperties}><header><Badge label={nameOf(key)} size={22} index={indexOf(key)} /> {nameOf(key)}</header><div className="post-text md"><ChatMarkdown text={textOf(key)} /></div><button className="primary small" onClick={() => onPick(key)}>Pick this answer</button></div>
            ))}
          </div>
        </div>
      )}
      {q.state === "awaiting-pick" && o?.kind === "no-quorum" && (
        <div className="tie no-quorum" role="status">
          <p><strong>No verdict.</strong> {turnoutLine(o)}. The answers below are partial results; pick one to pin it, or ask again with more seats.</p>
          <TurnoutList q={q} nameOf={nameOf} />
          <div className="tie-grid">
            {[...new Set(q.posts.filter((p) => !p.failed && (p.step === "final" || p.step === "answer")).map((p) => p.memberKey))].map((key) => (
              <div key={key} className="answer-card seat-signed" style={{ "--seat-color": signatureColor(nameOf(key), 60, indexOf(key)) } as React.CSSProperties}><header><Badge label={nameOf(key)} size={22} index={indexOf(key)} /> {nameOf(key)}{o.memberKeys.includes(key) && o.votes > 0 && <span className="quiet"> · leading with {o.votes}</span>}</header><div className="post-text md"><ChatMarkdown text={textOf(key)} /></div><button className="primary small" onClick={() => onPick(key)}>Pick this answer</button></div>
            ))}
          </div>
        </div>
      )}
      {settledKey && mode !== "compare" && (
        <div className="answer-card pinned">
          <div className="verdict-seal">{q.picked ? "Picked verdict" : mode === "evidence" ? "Grounded verdict" : "Consensus verdict"}</div>
          <header>
            <span className="star" aria-hidden>★</span> {mode === "evidence" ? "Conclusion" : "Answer"}
            {o?.kind === "winner" && !q.picked && <VoteTally votes={o.votes} of={o.of} fresh={Date.now() - (q.posts.at(-1)?.at ?? 0) < 60_000} />}
            <span className="quiet"> · {q.picked ? "your pick" : o?.kind === "winner" ? `${o.votes} of ${o.of} votes` : o?.kind === "grounded" ? groundedNote(o) : "single answer, no vote"} · by {nameOf(settledKey)}</span>
          </header>
          {o?.kind === "winner" && !q.picked && turnoutLine(o) && <p className="turnout-line quiet">{turnoutLine(o)}</p>}
          {o?.kind === "winner" && !q.picked && q.votes.length > 0 && <details className="turnout"><summary>How the room voted</summary><TurnoutList q={q} nameOf={nameOf} /></details>}
          {(mode === "consensus" || o?.kind === "winner") && <Convergence members={[...new Set(q.posts.filter((p) => !p.failed).map((p) => p.memberKey))]} winner={settledKey} votes={o?.kind === "winner" ? o.votes : null} of={o?.kind === "winner" ? o.of : null} nameOf={nameOf} indexOf={indexOf} />}
          <div className="post-text md"><ChatMarkdown text={textOf(settledKey)} /></div>
          {mode === "evidence" && q.report && <EvidenceReportView q={q} nameOf={nameOf} />}
          {question.kind === "question" && (
            <div className="answer-actions">
              <button className="primary small" title="Start a Code session that builds this answer" onClick={() => { void saveToMemory(`${MODE_LABEL[mode]} · ${question.text.slice(0, 48)}`, textOf(settledKey), nameOf(settledKey)); window.dispatchEvent(new CustomEvent(FROM_CHATS_EVENT, { detail: { question: question.text, answer: textOf(settledKey), queue: false } })); }}>Do this in Code</button>
              <button className="ghost small" title="Add it to the overnight queue" onClick={() => window.dispatchEvent(new CustomEvent(FROM_CHATS_EVENT, { detail: { question: question.text, answer: textOf(settledKey), queue: true } }))}>Add to the queue</button>
              <button className="ghost small" disabled={savingMem} title="Save this answer to Kerr's ai-memory wiki" onClick={() => void saveToMemory(`${MODE_LABEL[mode]} · ${question.text.slice(0, 48)}`, textOf(settledKey), nameOf(settledKey))}>
                {savedMem ? "Saved ✓" : savingMem ? "Saving…" : "Save to ai-memory"}
              </button>
              <button className="ghost small" title="Download this answer as Markdown" onClick={() => exportMd(MODE_LABEL[mode], textOf(settledKey), nameOf(settledKey))}>Export .md</button>
              {onOpenDraft && (
                <button type="button" className="ghost small" title="Keep this answer beside the conversation and edit safely" onClick={() => onOpenDraft(q.id, textOf(settledKey))}>Open in Draft</button>
              )}
              <button type="button" className={`ghost small${whyOpen ? " on" : ""}`} aria-expanded={whyOpen} title="Inspect original instruction, owner, and evidence" onClick={() => setWhyOpen((v) => !v)}>Why this?</button>
              {canSpeak && (
                <button className="ghost small" title="Read this answer aloud" onClick={() => speakText(`chats-${q.id}-settled`, textOf(settledKey))}>
                  {speakingId === `chats-${q.id}-settled` ? "Stop" : "Speak"}
                </button>
              )}
            </div>
          )}
          {whyOpen && (
            <dl className="why-this-box" aria-label="Answer provenance">
              <dt>Instruction</dt><dd>{question.kind === "question" ? question.text : q.text}</dd>
              <dt>Owner & mode</dt><dd>{nameOf(settledKey)} · {MODE_LABEL[mode]}{o?.kind === "winner" ? ` · ${o.votes} of ${o.of} votes` : ""}</dd>
              <dt>Evidence</dt><dd>{q.sources?.length ? `${q.sources.length} web sources` : q.evidence?.length ? `${q.evidence.length} supplied evidence items` : `${q.posts.filter((p) => !p.failed).length} seat replies reviewed`}</dd>
            </dl>
          )}
        </div>
      )}
      {mode === "evidence" && o?.kind === "unresolved" && q.report && (
        <div className="answer-card unresolved">
          <header>No conclusion <span className="quiet"> · {UNRESOLVED[o.reason]}</span></header>
          <EvidenceReportView q={q} nameOf={nameOf} />
        </div>
      )}
      {o?.kind === "synthesis" && q.debate?.synthesis && <SynthesisView q={q} nameOf={nameOf} />}
      {o?.kind === "incomplete" && <p className="quiet note">{o.reason}</p>}
      {q.shortened && settledKey && <p className="quiet note">One discussion round, to keep the answer under 2 minutes.</p>}
      {q.state === "stopped" && <p className="quiet note">Stopped. Nothing was pinned.</p>}
      {q.state === "interrupted" && <p className="quiet note">Kerr closed while this was running. The posts so far are kept; nothing was pinned.</p>}
      {done && o?.kind === "none" && <p className="quiet note">No model answered.</p>}
    </article>
  );
});

const UNRESOLVED = {
  insufficient: "most models found the evidence insufficient to answer",
  contradictory: "the models found the evidence contradictory",
  unsupported: "no answer was supported by the evidence",
} as const;

function groundedNote(o: { support: number | null; reviews: number }): string {
  if (!o.reviews) return "the only answer the evidence supports";
  return `supported by the evidence, ${Math.round((o.support ?? 0) * 100)}% from ${o.reviews} ${o.reviews === 1 ? "check" : "checks"}`;
}

function EvidenceList({ items }: { items: NonNullable<Question["evidence"]> }) {
  return (
    <details className="evidence-list">
      <summary>Evidence · {items.length} {items.length === 1 ? "item" : "items"}</summary>
      <ol>{items.map((e) => <li key={e.id}><b>[{e.id}]</b>{e.label ? ` ${e.label}` : ""}<pre>{e.text}</pre></li>)}</ol>
    </details>
  );
}

function EvidenceReportView({ q, nameOf }: { q: Question; nameOf: (key: string) => string }) {
  const r = q.report!;
  const item = (id: string) => q.evidence?.find((e) => e.id === id);
  return (
    <div className="evidence-report">
      <div><b>References</b>{r.references.length
        ? <ul>{r.references.map((id) => <li key={id}><b>[{id}]</b> {item(id)?.label ?? ""} <span className="quiet">{(item(id)?.text ?? "").slice(0, 160)}{(item(id)?.text.length ?? 0) > 160 ? "…" : ""}</span></li>)}</ul>
        : <p className="quiet">None cited.</p>}</div>
      <div><b>Unresolved</b>{r.unresolved.length ? <ul>{r.unresolved.map((u) => <li key={u}>{u}</li>)}</ul> : <p className="quiet">Nothing left open.</p>}</div>
      {r.unsupported.length > 0 && <p className="quiet">Not supported by the evidence, so not eligible: {r.unsupported.map(nameOf).join(", ")}.</p>}
    </div>
  );
}

function SynthesisView({ q, nameOf }: { q: Question; nameOf: (key: string) => string }) {
  const o = q.outcome as { kind: "synthesis"; memberKey: string; independent: boolean };
  const d = q.debate!;
  const s = d.synthesis!;
  const side = d.sides.A.includes(o.memberKey) ? "A" : d.sides.B.includes(o.memberKey) ? "B" : null;
  return (
    <div className="answer-card pinned synthesis">
      <div className="verdict-seal">{o.independent ? "Judge verdict" : "Debate synthesis"}</div>
      <header>
        <span className="star" aria-hidden>★</span> {o.independent ? "Synthesis" : "Neutral summary"}
        <span className="quiet"> · by {nameOf(o.memberKey)}{o.independent ? ", independent judge" : side ? `, who argued side ${side}, so no verdict` : ""}</span>
      </header>
      <div className="synthesis-sides">
        <section><h4>Side A · {d.positions.A}</h4><div className="post-text md"><ChatMarkdown text={s.forA || "Not stated."} /></div></section>
        <section><h4>Side B · {d.positions.B}</h4><div className="post-text md"><ChatMarkdown text={s.forB || "Not stated."} /></div></section>
      </div>
      <section><h4>Both sides agree</h4><div className="post-text md"><ChatMarkdown text={s.agree || "Not stated."} /></div></section>
      <section><h4>Unresolved</h4><div className="post-text md"><ChatMarkdown text={s.unresolved || "Not stated."} /></div></section>
      {o.independent && <section><h4>Judge's verdict</h4><p>{s.verdict ?? "None: neither side clearly prevails."}</p></section>}
    </div>
  );
}

function filledEvidence(evidence: DraftEvidence[]) {
  return evidence.filter(e => e.text.trim()).map(e => ({ ...(e.label.trim() ? { label: e.label.trim() } : {}), text: e.text.trim() }));
}

function EvidenceEditor({ items, onChange, disabled }: { items: DraftEvidence[]; onChange: (next: DraftEvidence[]) => void; disabled: boolean }) {
  const set = (i: number, patch: Partial<DraftEvidence>) => onChange(items.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  return (
    <div className="evidence-editor" aria-label="Evidence">
      {items.map((e, i) => (
        <div key={i} className="evidence-item">
          <span className="evidence-id">E{i + 1}</span>
          <input value={e.label} placeholder="Source (optional): a link, file or test name" aria-label={`Evidence ${i + 1} source`} disabled={disabled} onChange={(ev) => set(i, { label: ev.target.value })} />
          <textarea rows={2} value={e.text} placeholder="Paste a source, an excerpt or test results" aria-label={`Evidence ${i + 1}`} disabled={disabled} onChange={(ev) => set(i, { text: ev.target.value })} />
          {items.length > 1 && <button type="button" className="member-x" aria-label={`Remove evidence ${i + 1}`} disabled={disabled} onClick={() => onChange(items.filter((_, j) => j !== i))}>×</button>}
        </div>
      ))}
      {items.length < MAX_EVIDENCE && <button type="button" className="link" disabled={disabled} onClick={() => onChange([...items, { label: "", text: "" }])}>+ Add evidence</button>}
    </div>
  );
}

/** Why a member cannot answer now: signed out, or out of quota with when it comes back. */
function memberWhy(m: { reason?: string; outUntil?: number }): string {
  return m.outUntil ? quotaNote({ until: m.outUntil }) : m.reason ?? "";
}

const warmedAt = new Map<string, number>();
/** Warm the room's local models at most once a minute per chat (Ollama keeps them loaded for 15 minutes). */
function warmOnce(chatId: string | undefined) {
  if (!chatId) return;
  const now = Date.now();
  if (now - (warmedAt.get(chatId) ?? 0) < 60_000) return;
  warmedAt.set(chatId, now);
  void warmRoom(chatId);
}

/** Debate as a tug of war: the knot leans toward the side that just argued, and settles in the middle at the synthesis. */
function ForecastGauge({ forecast, nameOf }: { forecast: NonNullable<Question["forecast"]>; nameOf: (key: string) => string }) {
  const unit = forecast.unit === "%" ? "%" : "";
  const isPct = forecast.unit === "%";
  const span = Math.max(1e-6, forecast.max - forecast.min);
  const left = isPct ? Math.max(0, Math.min(100, forecast.min)) : 10;
  const width = isPct ? Math.max(2, Math.min(100 - left, forecast.max - forecast.min)) : 80;
  const med = isPct ? Math.max(0, Math.min(100, forecast.median)) : 10 + ((forecast.median - forecast.min) / span) * 80;
  return (
    <div className="forecast-box">
      <div className="forecast-head">
        <strong>{forecast.median}{unit}</strong>
        <span className="quiet">median · range {forecast.min}{unit}–{forecast.max}{unit} · {forecast.estimates.length} {forecast.estimates.length === 1 ? "seat" : "seats"}</span>
      </div>
      <div className="forecast-bar" aria-hidden>
        <i className="forecast-range" style={{ left: `${left}%`, width: `${width}%` }} />
        <i className="forecast-med" style={{ left: `${med}%` }} />
      </div>
      <div className="forecast-pills">
        {forecast.estimates.map((e) => (
          <span key={e.memberKey} className="lens-chip">
            <b>{nameOf(e.memberKey).split(" · ")[0]}</b> {e.value}{unit}
            {e.initial !== undefined && e.initial !== e.value ? ` (was ${e.initial}${unit})` : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

function DebateTug({ q }: { q: Question }) {
  const lean = tug(q);
  return (
    <div className="debate-tug" role="img" aria-label={lean === 0 ? "Even" : lean < 0 ? "Side A pulling" : "Side B pulling"}>
      <span className="tug-side a">A</span>
      <span className="tug-rope"><i className="tug-knot" style={{ left: `${50 + lean * 50}%` }} /></span>
      <span className="tug-side b">B</span>
    </div>
  );
}

/** The vote, revealed: one ballot per voter flies in; the winner's ballots light up, the rest stay dim. */
function TurnoutList({ q, nameOf }: { q: Question; nameOf: (key: string) => string }) {
  return (
    <ul className="turnout-list">
      {turnoutRows(q, nameOf).map((r) => <li key={r.key} className={`turnout-${r.status}`}><strong>{nameOf(r.key)}</strong> · {r.detail}</li>)}
    </ul>
  );
}

function VoteTally({ votes, of, fresh }: { votes: number; of: number; fresh: boolean }) {
  return (
    <span className={`vote-tally${fresh ? " fresh" : ""}`} aria-hidden>
      {Array.from({ length: of }, (_, i) => <i key={i} className={i < votes ? "won" : ""} style={{ animationDelay: `${i * 0.18}s` }} />)}
    </span>
  );
}
/** Consensus, drawn: every model that answered sits on an arc, and its line runs in to the pinned answer. The vote shows
 *  as a bar of how many of the voters chose it. */
function Convergence({ members, winner, votes, of, nameOf, indexOf }: { members: string[]; winner: string; votes: number | null; of: number | null; nameOf: (key: string) => string; indexOf: (key: string) => number }) {
  if (members.length < 2) return null;
  const W = 260; const H = 70;
  const at = (i: number) => {
    const t = members.length === 1 ? 0.5 : i / (members.length - 1);
    return { x: 18 + t * (W - 36), y: 14 + Math.sin(t * Math.PI) * -6 + 6 };
  };
  const target = { x: W / 2, y: H - 10 };
  return (
    <div className="convergence">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${members.length} models answered; ${nameOf(winner)}'s answer is pinned`}>
        {members.map((m, i) => {
          const p = at(i);
          const color = signatureColor(nameOf(m), 62, indexOf(m));
          return (
            <g key={m} className={m === winner ? "cv-win" : ""}>
              <path d={`M${p.x} ${p.y} Q ${p.x} ${(p.y + target.y) / 2} ${target.x} ${target.y}`} stroke={color} className="cv-line" style={{ animationDelay: `${i * 0.12}s` }} />
              <circle cx={p.x} cy={p.y} r={m === winner ? 5 : 3.5} fill={color} />
            </g>
          );
        })}
        <circle cx={target.x} cy={target.y} r={6} className="cv-core" />
      </svg>
      {votes !== null && of ? (
        <div className="cv-votes"><span className="cv-bar"><i style={{ width: `${(votes / of) * 100}%` }} /></span><b>{votes} of {of}</b><span className="quiet">voted for it</span></div>
      ) : null}
    </div>
  );
}

/** Side document/preview beside the Chats conversation; preserves manual edits across tabs and new replies. */
function ChatsDocPane({
  chat,
  incoming,
  onClose,
}: {
  chat: Chat;
  incoming: { id: string; text: string; seq: number } | null;
  onClose: () => void;
}) {
  const [previewMode, setPreviewMode] = useState(false);
  const [doc, setDoc] = useState<ChatDocDraft>(() =>
    readChatDocDraft(chat.id) ?? { text: "", baseOutputId: null, editedByUser: false, revision: 1, updatedAt: Date.now() },
  );
  const [pendingIncoming, setPendingIncoming] = useState<{ id: string; text: string } | null>(null);
  const lastSeq = useRef(0);

  useEffect(() => {
    setDoc(readChatDocDraft(chat.id) ?? { text: "", baseOutputId: null, editedByUser: false, revision: 1, updatedAt: Date.now() });
    setPendingIncoming(null);
  }, [chat.id]);

  useEffect(() => {
    if (!incoming || incoming.seq === lastSeq.current) return;
    lastSeq.current = incoming.seq;
    setDoc((prev) => {
      if (prev.editedByUser && prev.text.trim() && prev.baseOutputId !== incoming.id) {
        setPendingIncoming({ id: incoming.id, text: incoming.text });
        return prev;
      }
      const next: ChatDocDraft = {
        text: incoming.text,
        baseOutputId: incoming.id,
        editedByUser: false,
        revision: prev.revision + 1,
        updatedAt: Date.now(),
      };
      saveChatDocDraft(chat.id, next);
      return next;
    });
  }, [chat.id, incoming]);

  const updateText = (text: string, editedByUser = true, baseOutputId = doc.baseOutputId) => {
    const next: ChatDocDraft = {
      text,
      baseOutputId,
      editedByUser,
      revision: doc.revision + 1,
      updatedAt: Date.now(),
    };
    setDoc(next);
    saveChatDocDraft(chat.id, next);
    void resolveOrCreateJob({ chatId: chat.id, title: chat.title, draftText: text })
      .then((job) => patchJob(job.id, { draftText: text, editSummary: "Edited Chats draft", editActor: "Owner" }))
      .catch(() => undefined);
  };

  const originInstruction = chat.questions?.[0]?.text?.trim() ?? "";
  const originOwner = chat.questions?.at(-1)?.posts?.at(-1)?.memberKey ?? "Owner";
  const incomingLineDelta = pendingIncoming
    ? `${doc.text.split("\n").length} local lines vs ${pendingIncoming.text.split("\n").length} incoming lines`
    : `${doc.text.split("\n").filter(Boolean).length} lines`;

  return (
    <aside className="chats-doc-pane" aria-label="Document draft" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <header>
        <strong>Draft · r{doc.revision}</strong>
        <span className="quiet">{doc.editedByUser ? "Manual edits kept" : "Synced"}</span>
        <button type="button" className="ghost small" style={{ marginLeft: "auto" }} onClick={() => setPreviewMode((v) => !v)}>
          {previewMode ? "Edit" : "Preview"}
        </button>
        <button type="button" className="ghost small" onClick={onClose} aria-label="Close draft pane">Close</button>
      </header>
      <div className="chats-doc-provenance quiet" aria-label="Document provenance">
        {originInstruction && <span><strong>Instruction:</strong> {originInstruction.slice(0, 120)}</span>}
        <span><strong>Owner:</strong> {doc.editedByUser ? "Owner (manual)" : originOwner}</span>
        <span><strong>Diff:</strong> {incomingLineDelta}{doc.baseOutputId ? ` · proof ${doc.baseOutputId.slice(0, 10)}` : ""}</span>
      </div>
      {pendingIncoming && (
        <div className="chats-doc-incoming" role="status">
          <span>Conflict preserved: new output ready while your manual edits remain intact. Choose which version to keep.</span>
          <button type="button" className="ghost small" onClick={() => { updateText(`${doc.text.trimEnd()}\n\n${pendingIncoming.text}`, true, pendingIncoming.id); setPendingIncoming(null); }}>Append both</button>
          <button type="button" className="ghost small" onClick={() => { updateText(pendingIncoming.text, false, pendingIncoming.id); setPendingIncoming(null); }}>Use incoming</button>
          <button type="button" className="link small" onClick={() => setPendingIncoming(null)}>Keep mine</button>
        </div>
      )}
      {previewMode ? (
        <div className="chats-doc-preview md">
          {doc.text.trim() ? <ChatMarkdown text={doc.text} /> : <p className="quiet">Nothing in this draft yet. Click “Open in Draft” on any answer or start typing in Edit mode.</p>}
        </div>
      ) : (
        <textarea
          dir="auto"
          value={doc.text}
          aria-label="Editable document draft"
          placeholder="Keep the working document beside the conversation. Manual edits are preserved when new answers arrive…"
          onChange={(e) => updateText(e.target.value, true)}
        />
      )}
    </aside>
  );
}
