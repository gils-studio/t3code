import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

export type VoiceComposerPresentation = {
  readonly leadingAction: "cancel" | null;
  /** "pause" while a dictation records, "resume" once it is paused. */
  readonly trailingAction: "mic" | "confirm" | "pause" | "resume";
  readonly showsSend: boolean;
  readonly statusKind: "active" | "error" | null;
  readonly statusLabel: string | null;
  readonly confirmationEnabled: boolean;
};

export function formatDictationTime(elapsedSeconds: number): string {
  const seconds = Math.max(0, Math.floor(elapsedSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function resolveVoiceComposerPresentation(
  state: VoiceInputState,
  elapsedSeconds: number,
  resolve: MessageResolver = m,
  /** A dictation runs and records nothing right now; its earlier words are on their way. */
  paused = false,
): VoiceComposerPresentation {
  if (paused && state.phase !== "error") {
    return {
      leadingAction: "cancel",
      trailingAction: "resume",
      showsSend: false,
      statusKind: "active",
      statusLabel: resolve(
        msg({
          context: "voice input status",
        })`Paused · ${{ time: formatDictationTime(elapsedSeconds) }}`,
      ),
      confirmationEnabled: true,
    };
  }
  switch (state.phase) {
    case "idle":
      return {
        leadingAction: null,
        trailingAction: "mic",
        showsSend: true,
        statusKind: null,
        statusLabel: null,
        confirmationEnabled: false,
      };
    case "error":
      return {
        leadingAction: null,
        trailingAction: "mic",
        showsSend: true,
        statusKind: "error",
        statusLabel: state.error,
        confirmationEnabled: false,
      };
    case "preparing":
      return {
        leadingAction: "cancel",
        trailingAction: "pause",
        showsSend: false,
        statusKind: "active",
        statusLabel: resolve(msg({ context: "voice input status" })`Preparing`),
        confirmationEnabled: false,
      };
    case "recording":
      return {
        leadingAction: "cancel",
        trailingAction: "pause",
        showsSend: false,
        statusKind: "active",
        statusLabel: resolve(msg`Recording ${{ time: formatDictationTime(elapsedSeconds) }}`),
        confirmationEnabled: true,
      };
    case "transcribing":
    case "post-processing":
      return {
        leadingAction: "cancel",
        trailingAction: "confirm",
        showsSend: false,
        statusKind: "active",
        statusLabel: resolve(msg({ context: "voice input status" })`Transcribing`),
        confirmationEnabled: false,
      };
  }
}
