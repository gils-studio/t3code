import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import type { DraftComposerAttachment } from "../../lib/composerImages";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import type { ComposerDraft } from "../../state/use-composer-drafts";
import type { VoiceJob, VoiceOutboxItem } from "./voiceOutbox";

const phone = vi.hoisted(() => ({
  drafts: new Map<string, ComposerDraft>(),
  queued: new Map<string, QueuedThreadMessage>(),
  recordings: new Map<string, VoiceOutboxItem>(),
  jobs: new Map<string, VoiceJob>(),
  notices: [] as Array<string | null>,
}));

const emptyDraft: ComposerDraft = { text: "", attachments: [] };

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("expo-file-system", () => ({ File: vi.fn(), FileMode: {} }));
vi.mock("../../lib/uuid", () => {
  let next = 0;
  return { uuidv4: () => `id-${(next += 1)}` };
});
vi.mock("../../connection/runtime", async () => {
  const { Atom } = await import("effect/reactivity");
  const { FetchHttpClient } = await import("effect/http");
  return { connectionAtomRuntime: Atom.runtime(FetchHttpClient.layer) };
});
vi.mock("../../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return { connectedEnvironmentIdsAtom: Atom.make([]) };
});
vi.mock("../../state/session", () => ({ environmentSession: {} }));
vi.mock("../../state/message-author", () => ({ currentMessageAuthorName: () => "Gerrit" }));
vi.mock("../../native/voiceUpload", () => ({
  voiceUploadSupported: true,
  showVoiceDelivery: (notice: { title: string } | null) =>
    phone.notices.push(notice?.title ?? null),
}));
vi.mock("../observability/problemAnalytics", () => ({ reportVoiceOutcome: () => {} }));
vi.mock("../../state/composerDraftOperations", () => ({ abortComposerDraftOperations: () => {} }));
vi.mock("../../state/use-composer-drafts", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    composerContextImportsAtom: Atom.make({}),
    flushComposerDrafts: async () => {},
    getComposerDraftSnapshot: (key: string) => phone.drafts.get(key) ?? emptyDraft,
    setComposerDraftText: (key: string, text: string) =>
      void phone.drafts.set(key, { ...(phone.drafts.get(key) ?? emptyDraft), text }),
    clearComposerDraftContent: (key: string) => void phone.drafts.delete(key),
    scheduleUnusedComposerAttachmentCleanup: () => {},
    setFreshSessionPending: () => {},
  };
});
vi.mock("../../state/thread-outbox-storage", () => ({
  expoThreadOutboxStorage: {
    load: async () => ({ messages: [...phone.queued.values()], errors: [] }),
    write: async (message: QueuedThreadMessage) =>
      void phone.queued.set(message.messageId, message),
    remove: async (message: QueuedThreadMessage) => void phone.queued.delete(message.messageId),
  },
  flushThreadOutboxWrites: async () => {},
}));
vi.mock("../../state/thread-outbox-removal", () => ({ removeThreadOutboxMessage: vi.fn() }));
vi.mock("./voiceOutboxStore", () => ({
  voiceOutboxFileStore: {
    list: async () => [...phone.recordings.values()],
    save: async (item: VoiceOutboxItem) => void phone.recordings.set(item.id, item),
    remove: async (id: string) => void phone.recordings.delete(id),
    adoptAudio: async () => true,
  },
}));
vi.mock("./voiceServer", () => ({
  readVoiceServers: async () => ({
    servers: new Map([["env", "https://voice.test"]]),
    legacyEnvironmentId: null,
  }),
  writeVoiceServers: async () => {},
  readCloudExpiry: async () => null,
  writeCloudExpiry: async () => {},
  requestCloudAccess: async () => null,
  createVoiceServerClient: () => ({
    enqueueUpload: () => {},
    fetchJob: async (id: string) => phone.jobs.get(id) ?? null,
    acknowledge: async () => {},
    retry: async () => {},
    handOver: async () => "handed",
    claim: async () => "claimed",
  }),
}));

import { useVoiceDraftSend } from "./useVoiceDraftSend";
import {
  dropDraftVoice,
  requestVoiceDraftSend,
  startChatWithVoice,
  startVoiceOutbox,
  useVoiceDraftSubmit,
  voiceOutbox,
} from "./voiceOutboxRuntime";
import { newChatOfDraft, openNewChatScreen, useVoiceNewChat } from "./voiceSentDraft";

const chat: QueuedThreadMessage = {
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("screen-thread"),
  messageId: MessageId.make("screen-message"),
  commandId: CommandId.make("screen-command"),
  text: "",
  attachments: [],
  modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "opus" },
  runtimeMode: "full-access",
  interactionMode: "default",
  creation: {
    projectId: ProjectId.make("project"),
    projectTitle: "Project",
    projectCwd: "/project",
    workspaceMode: "worktree",
    branch: null,
    worktreePath: null,
  },
  createdAt: "2026-12-23T08:00:00.000Z",
};
const picture = { id: "picture" } as unknown as DraftComposerAttachment;

let count = 0;
/** Each test has its own draft: the outbox and the registry live as long as the app. */
const newDraftKey = () => `new-task:draft-${(count += 1)}`;

/** Records into the draft as its screen would, and returns once the upload is scheduled. */
async function record(draftKey: string, disposition: "draft" | "send", newChat = true) {
  const before = new Set(voiceOutbox.getSnapshot().map((item) => item.id));
  const handoff = voiceOutbox.createHandoff({
    environmentId: "env",
    ownerKey: draftKey,
    threadId: null,
    sendsThroughDraft: () => true,
    readDraftText: () => phone.drafts.get(draftKey)?.text ?? "",
    clearDraftText: () => {},
    placeMarker: (marker) => {
      const draft = phone.drafts.get(draftKey) ?? emptyDraft;
      phone.drafts.set(draftKey, { ...draft, text: `${draft.text} ${marker}`.trim() });
    },
    ...(newChat ? { newChat: () => chat } : {}),
  });
  handoff.recordingStarted("file:///cache/a.aac");
  handoff.recordingFinished("file:///cache/a.aac", disposition);
  const id = voiceOutbox.getSnapshot().find((item) => !before.has(item.id))!.id;
  await vi.waitFor(() => expect(phone.recordings.get(id)?.sourceUri).toBeNull());
  return id;
}

const transcribed = (id: string, transcript: string) =>
  phone.jobs.set(id, { status: "done", transcript, queuePosition: null, lastError: null });

const messages = () => [...phone.queued.values()];

/** An open composer of the draft; `blocked` while its screen starts the chat, say. */
function openComposer(draftKey: string, blocked: boolean) {
  const send = vi.fn();
  function Composer() {
    useVoiceDraftSubmit(
      draftKey,
      useVoiceDraftSend({
        blocked,
        dictating: false,
        send,
        left: () => queueMicrotask(() => requestVoiceDraftSend(draftKey)),
      }),
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Composer />));
  return { send, leave: () => act(() => root.unmount()) };
}

beforeEach(async () => {
  startVoiceOutbox();
  await vi.waitFor(() => expect(phone.notices.length).toBeGreaterThan(0));
  await voiceOutbox.poll();
  phone.queued.clear();
  phone.drafts.clear();
});

// It threw there, which took the whole app down as soon as a new chat was dictated into.
it("the dictation capsule can ask while it renders whether a new chat could start", () => {
  const draftKey = newDraftKey();
  const seen: Array<string | undefined> = [];
  function Screen(props: { readonly runtimeMode: "full-access" | "approval-required" }) {
    useVoiceNewChat(draftKey, {
      start: () => ({ ...chat, runtimeMode: props.runtimeMode }),
      opened: () => {},
    });
    return null;
  }
  function Capsule() {
    seen.push(newChatOfDraft(draftKey)?.runtimeMode);
    return null;
  }
  const screen = createRoot(document.createElement("div"));
  const capsule = createRoot(document.createElement("div"));
  act(() => screen.render(<Screen runtimeMode="full-access" />));
  act(() => screen.render(<Screen runtimeMode="approval-required" />));
  act(() => capsule.render(<Capsule />));
  act(() => screen.unmount());
  act(() => capsule.render(<Capsule />));
  expect(seen).toEqual(["approval-required", "approval-required"]);
  act(() => capsule.unmount());
});

it("starts the chat of a recording whose screen was left, words or not", async () => {
  const draftKey = newDraftKey();
  const closeScreen = openNewChatScreen(draftKey, { start: () => chat, opened: () => {} });
  const composer = openComposer(draftKey, true);
  phone.drafts.set(draftKey, { text: "typed", attachments: [picture] });
  const id = await record(draftKey, "send");
  expect(messages()).toEqual([]);

  composer.leave();
  closeScreen();
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  expect(messages()[0]).toMatchObject({
    awaitingVoiceId: id,
    attachments: [picture],
    creation: chat.creation,
    modelSelection: chat.modelSelection,
  });
  expect(phone.drafts.has(draftKey)).toBe(false);

  transcribed(id, "hallo");
  await voiceOutbox.poll();
  expect(messages()).toMatchObject([{ text: "[Voice message from Gerrit]\n\ntyped hallo" }]);
  expect(messages()[0]).not.toHaveProperty("awaitingVoiceId");
  expect(phone.recordings.has(id)).toBe(false);
});

it("opens the chat with the words that arrive while its screen is still getting ready", async () => {
  const draftKey = newDraftKey();
  const opened = vi.fn();
  const closeScreen = openNewChatScreen(draftKey, { start: () => chat, opened });
  const composer = openComposer(draftKey, true);
  const id = await record(draftKey, "send");

  transcribed(id, "hallo");
  await voiceOutbox.poll();
  expect(messages()).toMatchObject([{ text: "[Voice message from Gerrit]\n\nhallo" }]);
  expect(opened).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ threadId: messages()[0]!.threadId }),
  );
  // The screen's own start, still running, finds everything sent.
  await expect(
    startChatWithVoice(id, draftKey, { ...chat, attachments: [picture], awaitingVoiceId: id }),
  ).resolves.toBe(false);
  expect(messages()).toHaveLength(1);
  expect(composer.send).not.toHaveBeenCalled();
  composer.leave();
  closeScreen();
});

it("carries the earlier dictations of a new chat in its first message", async () => {
  const draftKey = newDraftKey();
  const composer = openComposer(draftKey, true);
  const first = await record(draftKey, "draft");
  const last = await record(draftKey, "send");

  await expect(
    startChatWithVoice(last, draftKey, { ...chat, awaitingVoiceId: last }),
  ).resolves.toBe(true);
  phone.drafts.delete(draftKey);
  transcribed(last, "zweitens");
  transcribed(first, "erstens");
  await voiceOutbox.poll();
  await voiceOutbox.poll();
  expect(messages()).toMatchObject([{ text: "[Voice message from Gerrit]\n\nerstens zweitens" }]);
  expect(phone.drafts.has(draftKey)).toBe(false);
  composer.leave();
});

it("sends the draft of a chat whose composer was left before it could", async () => {
  const draftKey = "env:thread-left";
  const composer = openComposer(draftKey, true);
  phone.drafts.set(draftKey, { text: "hallo", attachments: [picture] });
  act(() => requestVoiceDraftSend(draftKey));
  expect(composer.send).not.toHaveBeenCalled();

  composer.leave();
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  expect(messages()[0]).toMatchObject({ threadId: "thread-left", text: "hallo" });
  expect(phone.drafts.has(draftKey)).toBe(false);
});

it("leaves a new chat that could not start in its draft, and sends it once it opens again", async () => {
  const draftKey = newDraftKey();
  const id = await record(draftKey, "send", false);
  transcribed(id, "hallo");
  await voiceOutbox.poll();
  expect(messages()).toEqual([]);
  expect(phone.drafts.get(draftKey)?.text).toBe("hallo");

  const composer = openComposer(draftKey, false);
  expect(composer.send).toHaveBeenCalledOnce();
  composer.leave();
});

it("sends nothing of a draft that was thrown away", async () => {
  const draftKey = newDraftKey();
  const id = await record(draftKey, "send");
  dropDraftVoice(draftKey);
  phone.drafts.delete(draftKey);
  transcribed(id, "hallo");
  await voiceOutbox.poll();
  expect(messages()).toEqual([]);
  expect(phone.drafts.has(draftKey)).toBe(false);
  expect(phone.recordings.has(id)).toBe(false);
});
