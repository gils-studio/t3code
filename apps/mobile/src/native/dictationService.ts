/** What the app shows of its running dictation, mirrored outside the app (Android only). */
export type DictationNativeState = {
  readonly title: string;
  readonly status: string;
  readonly elapsedMs: number;
  /** The time counts up: a piece is being recorded. */
  readonly running: boolean;
  readonly toggle: "pause" | "resume" | "retry" | "busy" | "none";
  readonly paused: boolean;
  readonly error: boolean;
  /** Discarded, while its undo is still offered. */
  readonly discarded: boolean;
  /** The transcription of the paused pieces, 0..1; -1 when nothing is pending. */
  readonly progress: number;
  readonly enterCaption: string;
  readonly caption: string;
  readonly captionKey: number;
  readonly captionMs: number;
  /** Send works without the chat on screen; otherwise it opens the chat and sends there. */
  readonly sendsInPlace: boolean;
  readonly labels: {
    readonly channel: string;
    readonly dictation: string;
    readonly pause: string;
    readonly resume: string;
    readonly retry: string;
    readonly send: string;
    readonly discard: string;
    readonly undo: string;
    readonly discarded: string;
    readonly open: string;
    readonly pauseHint: string;
    readonly resumeHint: string;
    readonly discardHint: string;
    readonly dragHint: string;
  };
  /** Android color ints, so the capsule matches the app's theme. */
  readonly colors: {
    readonly card: number;
    readonly border: number;
    readonly foreground: number;
    readonly muted: number;
    readonly danger: number;
    readonly dangerForeground: number;
    readonly primary: number;
    readonly inverse: number;
    readonly inverseText: number;
  };
};

export type DictationAction = "toggle" | "send" | "discard" | "undo" | "open";

export const dictationServiceSupported = false;

export function showDictation(_state: DictationNativeState): void {}

export function hideDictation(): void {}

export function addDictationActionListener(
  _listener: (action: DictationAction) => void,
): () => void {
  return () => {};
}

/** A short system toast, also shown with the app in the background. */
export function announceDictation(_text: string): void {}

/** True once: the capsule over other apps is not allowed yet and was never offered. */
export function shouldOfferDictationOverlay(): boolean {
  return false;
}

export function requestDictationOverlay(): void {}

export function declineDictationOverlay(): void {}
