import { requireOptionalNativeModule } from "expo";
import { AppRegistry } from "react-native";

import type { DictationAction, DictationNativeState } from "./dictationService";

type DictationModule = {
  showDictation(state: DictationNativeState): void;
  hideDictation(): void;
  announceDictation(text: string): void;
  shouldOfferDictationOverlay(): boolean;
  requestDictationOverlay(): void;
  declineDictationOverlay(): void;
  addListener(
    event: "onDictationAction",
    listener: (event: { readonly action: DictationAction }) => void,
  ): { remove(): void };
};

const module = requireOptionalNativeModule<Partial<DictationModule>>("T3VoiceTranscription");
// Missing in native builds from before the dictation service.
const native = typeof module?.showDictation === "function" ? (module as DictationModule) : null;

export const dictationServiceSupported = native !== null;

// A JS reload keeps the native side running: a dictation left from the last run must go.
native?.hideDictation();

const dictationTaskEnds = new Set<() => void>();

// The native dictation runs this while a dictation lasts: an open task keeps JS timers running
// with the app in the background, so a piece resumed from outside records and transcribes.
AppRegistry.registerHeadlessTask(
  "T3Dictation",
  () => () => new Promise<void>((resolve) => void dictationTaskEnds.add(resolve)),
);

export function showDictation(state: DictationNativeState): void {
  native?.showDictation(state);
}

export function hideDictation(): void {
  native?.hideDictation();
  for (const end of dictationTaskEnds) end();
  dictationTaskEnds.clear();
}

export function addDictationActionListener(
  listener: (action: DictationAction) => void,
): () => void {
  const subscription = native?.addListener("onDictationAction", (event) => listener(event.action));
  return () => subscription?.remove();
}

export function announceDictation(text: string): void {
  native?.announceDictation(text);
}

export function shouldOfferDictationOverlay(): boolean {
  return native?.shouldOfferDictationOverlay() ?? false;
}

export function requestDictationOverlay(): void {
  native?.requestDictationOverlay();
}

export function declineDictationOverlay(): void {
  native?.declineDictationOverlay();
}
