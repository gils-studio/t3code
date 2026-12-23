import { part, plural, useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { AppState, Linking, processColor, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { Toast } from "../../components/ui/Toast";
import {
  addDictationActionListener,
  announceDictation,
  declineDictationOverlay,
  dictationServiceSupported,
  hideDictation,
  requestDictationOverlay,
  shouldOfferDictationOverlay,
  showDictation,
  type DictationAction,
  type DictationNativeState,
} from "../../native/dictationService";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { openVoiceDestination } from "./voiceDestinationLink";
import { resolveVoiceComposerPresentation } from "./voiceInputPresentation";
import { useDictationCaption } from "./useDictationCaption";
import { canSendVoiceDraftNow, useDraftVoiceProgress } from "./voiceOutboxRuntime";

const OFFER_MS = 10_000;

/**
 * Android: the dictation outside the app, as a notification and, where allowed, the capsule over
 * other apps. Both act on the dictation running here.
 */
export function DictationOutside() {
  const voice = useGlobalVoiceInput();
  if (!dictationServiceSupported || (!voice.dictating && !voice.discarded)) return null;
  return <DictationMirror />;
}

function DictationMirror() {
  const voice = useGlobalVoiceInput();
  const gt = useGT();
  const resolveMessage = useMessages();
  const colors = {
    card: useNativeColor("bg-card"),
    border: useNativeColor("bg-border"),
    foreground: useNativeColor("bg-foreground"),
    muted: useNativeColor("bg-foreground-muted"),
    danger: useNativeColor("bg-danger"),
    dangerForeground: useNativeColor("bg-danger-foreground"),
    primary: useNativeColor("bg-primary"),
    inverse: useNativeColor("bg-foreground"),
    inverseText: useNativeColor("bg-screen"),
  };
  const progress = useDraftVoiceProgress(voice.ownerKey);
  const presentation = resolveVoiceComposerPresentation(
    voice.state,
    voice.elapsedSeconds,
    resolveMessage,
    voice.paused,
  );
  const phase = voice.state.phase;
  const isError = phase === "error";
  const label = voice.label ?? gt({ context: "noun, the draft being dictated into" })`Draft`;
  const errorLabel = isError ? (presentation.statusLabel ?? label) : null;
  const { caption } = useDictationCaption({
    dictating: voice.dictating,
    paused: voice.paused,
    pending: progress !== null,
    pieces: voice.pieces,
    label,
    errorLabel,
    entering: false,
    // The capsule over other apps announces its captions itself.
    announce: false,
  });
  const pieces = voice.pieces;
  const openSettings = isError && voice.state.errorAction === "settings";

  const state: DictationNativeState = {
    title: label,
    status: voice.discarded
      ? gt`Dictation discarded`
      : (errorLabel ??
        (voice.paused
          ? gt({
              context: "notification text of a paused dictation",
            })`Paused · ${plural(
              { count: pieces },
              {
                one: part`${{ count: pieces }} piece`,
                other: part`${{ count: pieces }} pieces`,
              },
            )}`
          : gt({ context: "notification text of a dictation being recorded" })`Recording`)),
    elapsedMs: voice.elapsedSeconds * 1000,
    running: phase === "recording",
    toggle: isError
      ? voice.isAvailable
        ? "retry"
        : "none"
      : phase === "preparing" || !voice.dictating
        ? "busy"
        : voice.paused
          ? "resume"
          : "pause",
    paused: voice.paused,
    error: isError,
    discarded: voice.discarded,
    progress: progress ?? -1,
    enterCaption: voice.paused
      ? gt({ context: "caption beside the dictation capsule" })`Paused · ${label}`
      : gt({ context: "caption beside the dictation capsule" })`Still recording · ${label}`,
    caption: caption?.text ?? "",
    captionKey: caption?.key ?? 0,
    captionMs: caption?.ms ?? 0,
    // A recording goes out on its own unless earlier pieces are still on their way: then the
    // composer sends them together.
    sendsInPlace:
      (phase === "recording" && progress === null) ||
      (voice.ownerKey !== null && canSendVoiceDraftNow(voice.ownerKey)),
    labels: {
      channel: gt({ context: "Android notification channel name" })`Dictation`,
      dictation: gt({ context: "noun, header of the dictation notification" })`Dictation`,
      pause: gt`Pause`,
      resume: gt({ context: "continue a paused dictation" })`Resume`,
      retry: openSettings ? gt`Open microphone settings` : gt`Retry`,
      send: gt`Send`,
      discard: gt`Discard`,
      undo: gt`Undo`,
      discarded: gt`Dictation discarded`,
      open: voice.href ? gt`Back to chat ${label}` : label,
      pauseHint: gt`Pause dictation`,
      resumeHint: gt`Resume dictation`,
      discardHint: gt`Discard dictation`,
      dragHint: gt`Drag onto the X to discard`,
    },
    colors,
  };
  // The running time counts on natively; a new value is only sent with a change of state.
  const signature = JSON.stringify({ ...state, elapsedMs: state.running ? 0 : state.elapsedMs });
  const mirror = useEffectEvent((_changed: string) => showDictation(state));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the dictation into the native notification and capsule
  useEffect(() => {
    mirror(signature);
  }, [signature]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native dictation ends with the dictation here
  useEffect(() => () => hideDictation(), []);

  const act = useEffectEvent((action: DictationAction) => {
    const away = AppState.currentState !== "active";
    switch (action) {
      case "toggle":
        if (isError) {
          if (!openSettings) {
            void voice.session.retry();
            return;
          }
          voice.dismissError();
          void Linking.openSettings();
          return;
        }
        if (!voice.dictating || phase === "preparing") return;
        if (voice.paused) voice.resume();
        else voice.pause();
        return;
      case "send": {
        if (state.sendsInPlace) {
          voice.send();
          if (away) announceDictation(gt`Sent to “${label}”`);
          return;
        }
        // Opened the app for it: the chat sends once its composer is there.
        if (voice.href) openVoiceDestination(voice.href);
        voice.send();
        return;
      }
      case "discard":
        voice.discard();
        return;
      case "undo":
        voice.undoDiscard();
        return;
      case "open":
        if (voice.href) openVoiceDestination(voice.href);
        return;
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the notification's and the capsule's buttons
  useEffect(() => addDictationActionListener(act), []);

  return <DictationOverlayOffer />;
}

/**
 * Asked once, back in the app after a dictation went on outside it: Android allows the capsule
 * over other apps only with a permission granted in its settings, never from the background.
 */
function DictationOverlayOffer() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const [offered, setOffered] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offers the permission when the app returns from the background
  useEffect(() => {
    let away = AppState.currentState === "background";
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background") away = true;
      if (next !== "active" || !away) return;
      away = false;
      if (!shouldOfferDictationOverlay()) return;
      declineDictationOverlay();
      setOffered(true);
    });
    return () => subscription.remove();
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the offer goes away on its own
  useEffect(() => {
    if (!offered) return;
    const timer = setTimeout(() => setOffered(false), OFFER_MS);
    return () => clearTimeout(timer);
  }, [offered]);
  if (!offered) return null;
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 top-0"
      style={{
        paddingTop: insets.top + 8,
        paddingLeft: insets.left + 12,
        paddingRight: insets.right + 12,
      }}
    >
      <Toast
        message={gt`Keep the dictation over other apps`}
        description={gt`Pause or send it without coming back here.`}
        dismissMode="swipe"
        onDismiss={() => setOffered(false)}
        action={{
          label: gt({ context: "grant a permission" })`Allow`,
          onPress: () => {
            setOffered(false);
            requestDictationOverlay();
          },
        }}
      />
    </View>
  );
}

/** A theme color as an Android color int, read from the background of a class. */
function useNativeColor(className: string): number {
  const color = StyleSheet.flatten(useResolveClassNames(className))?.backgroundColor;
  const native = typeof color === "string" ? processColor(color) : null;
  return typeof native === "number" ? native : 0;
}
