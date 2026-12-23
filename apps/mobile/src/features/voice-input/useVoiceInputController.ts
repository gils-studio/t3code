import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useRef } from "react";
import {
  resolveTranscriptCommit,
  voiceInputBlocksSubmission,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { createVoiceInputTarget } from "./voiceInputSession";
import { CLOUD_VOICE_ID } from "./voiceAccess";
import {
  chooseVoiceEnvironment,
  dropVoiceFills,
  parkVoiceFills,
  releaseVoiceFills,
  requestVoiceDraftSend,
  subscribeVoiceMarkerFills,
  voiceDraftLanguage,
  voiceOutbox,
} from "./voiceOutboxRuntime";
import type { VoiceMarkerFill } from "./voiceMarkers";
import { newChatOfDraft } from "./voiceSentDraft";

/** Where a cursor ends up once a marker before or around it took its words. */
function shiftedPosition(position: number, fill: VoiceMarkerFill): number {
  if (position >= fill.end) return position + fill.shift;
  if (position > fill.start) return Math.max(fill.start, fill.end + fill.shift);
  return position;
}

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

const voiceItemIdsOf = (ownerKey: string) =>
  voiceOutbox
    .getSnapshot()
    .filter((item) => item.ownerKey === ownerKey)
    .map((item) => item.id);

/** Lets a composer use the voice server. Its text lives in the composer draft under ownerKey. */
export type VoiceServerTarget = {
  readonly environmentId: EnvironmentId;
  /** Null while the composer has no thread to send to. */
  readonly threadId: ThreadId | null;
  /** False when the draft holds what a plain text message cannot carry, such as attachments. */
  readonly canSendText: boolean;
  readonly sendsThroughDraft: () => boolean;
  readonly clearDraftText: () => void;
  /** Whether a message sent right now would steer the running agent, as typed ones do. */
  readonly steersActiveTurn: () => boolean;
};

export function useVoiceInputController(input: {
  readonly ownerKey: string | null;
  readonly label: string;
  /** App link back to this composer's screen, when it has one. */
  readonly href?: string;
  readonly readDraftMessage: () => string | null;
  readonly selection: ComposerEditorSelection;
  readonly disabled?: boolean;
  readonly serverTarget?: VoiceServerTarget;
  readonly hidden?: boolean;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onChangeSelection: (selection: ComposerEditorSelection) => void;
}) {
  const global = useGlobalVoiceInput();
  const { session } = global;
  const latestInput = useRef(input);
  // oxlint-disable-next-line react/refs -- Transcription finishes asynchronously and must reach the composer's current selection setter, not the one captured at start.
  latestInput.current = input;
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount so async transcription results skip a composer that has unmounted
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the outbox fills markers in the draft store outside React; the cursor must follow the text that moved
  useEffect(
    () =>
      subscribeVoiceMarkerFills((ownerKey, fill) => {
        const latest = latestInput.current;
        if (!mounted.current || latest.ownerKey !== ownerKey) return;
        const start = shiftedPosition(latest.selection.start, fill);
        const end = shiftedPosition(latest.selection.end, fill);
        if (start !== latest.selection.start || end !== latest.selection.end) {
          latest.onChangeSelection({ start, end });
        }
      }),
    [],
  );

  useFocusEffect(
    useCallback(() => {
      const ownerKey = input.ownerKey;
      if (!ownerKey || input.hidden) return;
      session.setOwnerFocused(ownerKey, true);
      return () => session.setOwnerFocused(ownerKey, false);
    }, [input.hidden, input.ownerKey, session]),
  );

  const start = useCallback(() => {
    const captured = latestInput.current;
    if (!captured.ownerKey || captured.disabled) return;
    const { ownerKey, serverTarget } = captured;
    const draftBefore = captured.readDraftMessage() ?? "";
    const idsBefore = new Set(voiceItemIdsOf(ownerKey));
    // Where the dictation's next words go: after the last piece, following text that moves.
    let cursor = captured.selection;
    const setDraft = (text: string, selection: ComposerEditorSelection) => {
      cursor = selection;
      captured.onChangeDraftMessage(text);
      if (mounted.current && latestInput.current.ownerKey === ownerKey) {
        latestInput.current.onChangeSelection(selection);
      }
    };
    const unsubscribeFills = subscribeVoiceMarkerFills((key, fill) => {
      if (key !== ownerKey) return;
      cursor = {
        start: shiftedPosition(cursor.start, fill),
        end: shiftedPosition(cursor.end, fill),
      };
    });
    const currentServerTarget = () => {
      const latest = latestInput.current;
      return latest.ownerKey === ownerKey ? latest.serverTarget : serverTarget;
    };
    const nextPiece = () => {
      // Where the piece started is where its words go, even if they take a while.
      const startDraft = { ownerKey, text: captured.readDraftMessage() ?? "", selection: cursor };
      const placeMarker = (marker: string) => {
        const text = captured.readDraftMessage();
        if (text === null) return;
        const result = resolveTranscriptCommit(
          startDraft,
          { ...startDraft, text },
          marker,
          voiceDraftLanguage(),
        );
        if (result.kind === "commit") setDraft(result.text, result.selection);
      };
      const environmentId = serverTarget
        ? chooseVoiceEnvironment(String(serverTarget.environmentId))
        : null;
      // Only the service's own environment can receive a message from it; another host transcribes
      // into the draft and the phone sends. The cloud keeps the thread: the phone sends its words.
      const viaCloud = environmentId === CLOUD_VOICE_ID;
      const threadId =
        serverTarget && (viaCloud || environmentId === String(serverTarget.environmentId))
          ? serverTarget.threadId
          : null;
      const handoff =
        environmentId !== null && serverTarget
          ? voiceOutbox.createHandoff({
              ownerKey,
              environmentId,
              ...(viaCloud ? { threadEnvironmentId: String(serverTarget.environmentId) } : {}),
              threadId,
              sendsThroughDraft: serverTarget.sendsThroughDraft,
              readDraftText: () => captured.readDraftMessage() ?? "",
              clearDraftText: serverTarget.clearDraftText,
              // A composer that cannot send text (a queued message being edited) saves its draft
              // as it is, so it gets the words appended instead of a marker.
              ...(serverTarget.canSendText ? { placeMarker } : {}),
              steersActiveTurn: () => currentServerTarget()?.steersActiveTurn() ?? false,
              newChat: () => newChatOfDraft(ownerKey),
            })
          : null;
      return {
        ...createVoiceInputTarget(ownerKey, captured.readDraftMessage, setDraft, cursor),
        label: captured.label,
        handoff,
        ...(captured.href ? { href: captured.href } : {}),
        canSend: () => handoff !== null && currentServerTarget()?.canSendText === true,
        sendsWithoutComposer: () =>
          handoff !== null &&
          ((threadId !== null && serverTarget?.sendsThroughDraft() === false) ||
            newChatOfDraft(ownerKey) !== null),
      };
    };
    void session.start(nextPiece(), {
      nextPiece,
      withdraw: () => {
        const textAtDiscard = captured.readDraftMessage() ?? "";
        const cursorAtDiscard = cursor;
        const ids = voiceItemIdsOf(ownerKey).filter((id) => !idsBefore.has(id));
        parkVoiceFills(ids);
        setDraft(draftBefore, { start: draftBefore.length, end: draftBefore.length });
        return {
          undo: () => {
            setDraft(textAtDiscard, cursorAtDiscard);
            void releaseVoiceFills(ownerKey, ids);
          },
          drop: () => dropVoiceFills(ids),
        };
      },
      sendDraft: () => requestVoiceDraftSend(ownerKey),
      ended: unsubscribeFills,
    });
  }, [session]);
  const owns = global.ownerKey === input.ownerKey;
  const state = owns ? global.state : IDLE_STATE;
  const paused = owns && global.paused;
  const isBusy = voiceInputBlocksSubmission(state) || paused;
  const usesServer = global.servers.size > 0 && input.serverTarget !== undefined;
  return {
    isAvailable:
      (global.isAvailable || usesServer) && (!(global.isBusy || global.dictating) || owns),
    canSend: usesServer && input.serverTarget?.canSendText === true,
    state,
    paused,
    audioLevels: global.audioLevels,
    elapsedSeconds: global.elapsedSeconds,
    isBusy,
    freezesEditor: isBusy,
    blocksSubmission: isBusy,
    start,
    pause: global.pause,
    resume: global.resume,
    finish: global.finish,
    send: global.send,
    discard: global.discard,
    dismissError: global.dismissError,
    /** Drops this composer's dictation without an undo, for a draft that goes away with it. */
    cancel: () => session.cancel(input.ownerKey),
  };
}
