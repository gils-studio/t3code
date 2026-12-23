import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  CommandId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ThreadId,
} from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import type { TurnCommandMetadata } from "../../lib/commandMetadata";
import { composerContextSendBlockReason } from "../../lib/composerContext";
import { isNewTaskDraftKey } from "../../state/new-task-draft-key";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import type { ComposerDraft } from "../../state/use-composer-drafts";
import type { VoiceNewChat } from "./voiceOutbox";

/** What an open new-chat screen offers the recordings sent from it. */
type NewChatScreen = {
  /** The chat as it would start now; null while it cannot, say during a project's clone. */
  readonly start: () => QueuedThreadMessage | null;
  /** The chat started without the screen's own send. */
  readonly opened: (message: QueuedThreadMessage) => void;
};

const screens = new Map<string, NewChatScreen>();
/** How the chat of a screen that was left would have started. */
const left = new Map<string, VoiceNewChat>();

/** A new chat keeps this much: its ids are made when it starts, its words and files are the draft's. */
const newChatOf = (message: QueuedThreadMessage): VoiceNewChat => ({
  environmentId: message.environmentId,
  modelSelection: message.modelSelection,
  runtimeMode: message.runtimeMode,
  interactionMode: message.interactionMode,
  creation: message.creation,
});

export function openNewChatScreen(draftKey: string, screen: NewChatScreen): () => void {
  screens.set(draftKey, screen);
  return () => {
    const message = screen.start();
    if (message) left.set(draftKey, newChatOf(message));
    else left.delete(draftKey);
    if (screens.get(draftKey) === screen) screens.delete(draftKey);
  };
}

export const newChatScreenOf = (draftKey: string) => screens.get(draftKey);

/** How this draft's chat starts now, or would have when its screen was left. */
export function newChatOfDraft(draftKey: string): VoiceNewChat | null {
  const message = screens.get(draftKey)?.start();
  return message ? newChatOf(message) : (left.get(draftKey) ?? null);
}

/** Lets a recording sent from this new-chat screen start its chat after the screen was left. */
export function useVoiceNewChat(draftKey: string | null, screen: NewChatScreen): void {
  // Not effect events: the dictation capsule asks while it renders, where React refuses those.
  const latest = useRef(screen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the voice outbox asks outside React for what the screen last rendered
  useEffect(() => {
    latest.current = screen;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers with the voice outbox, which lives outside React
  useEffect(() => {
    if (draftKey === null) return;
    return openNewChatScreen(draftKey, {
      start: () => latest.current.start(),
      opened: (message) => latest.current.opened(message),
    });
  }, [draftKey]);
}

/**
 * The message a sent draft goes out in without its composer, its text left to the caller. Null
 * for one that only a person can get ready: too many files, or a new chat that could not start.
 */
export function messageOfDraft(input: {
  readonly draftKey: string;
  readonly draft: ComposerDraft;
  readonly newChat: VoiceNewChat | null;
  readonly dispatchMode: NonNullable<QueuedThreadMessage["dispatchMode"]>;
  readonly metadata: TurnCommandMetadata;
}): QueuedThreadMessage | null {
  const { draft, metadata, newChat } = input;
  if (
    draft.attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS ||
    composerContextSendBlockReason(draft.context) !== null
  ) {
    return null;
  }
  const content = {
    messageId: MessageId.make(metadata.messageId),
    commandId: CommandId.make(metadata.commandId),
    text: "",
    attachments: draft.attachments,
    ...(draft.context ? { context: draft.context } : {}),
    createdAt: metadata.createdAt,
  };
  if (isNewTaskDraftKey(input.draftKey)) {
    return newChat && { ...newChat, ...content, threadId: ThreadId.make(metadata.threadId) };
  }
  const thread = parseScopedThreadKey(input.draftKey);
  return (
    thread && {
      ...thread,
      ...content,
      ...(draft.modelSelection ? { modelSelection: draft.modelSelection } : {}),
      ...(draft.runtimeMode ? { runtimeMode: draft.runtimeMode } : {}),
      ...(draft.freshContext ? { freshContext: true } : {}),
      dispatchMode: input.dispatchMode,
    }
  );
}
