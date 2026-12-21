import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Linking, Platform, Pressable, StyleSheet, View } from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  FadeIn,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Toast } from "../../components/ui/Toast";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { DictationElapsedTime } from "./ComposerDictationControl";
import { DictationOutside } from "./DictationOutside";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { openVoiceDestination } from "./voiceDestinationLink";
import { resolveVoiceComposerPresentation } from "./voiceInputPresentation";
import { useDictationCaption } from "./useDictationCaption";
import { useDraftVoiceProgress } from "./voiceOutboxRuntime";

const CAPSULE_HEIGHT = 44;
const IOS_BOTTOM_CHROME_CLEARANCE = 64;
const DISMISS_SIZE = 60;
const DISMISS_REACH = 70;
const CAPTION_WIDTH = 218;
/** Room for a caption of up to three lines, centred on the capsule. */
const CAPTION_HEIGHT = 128;
const SNAP_TIMING = {
  duration: 260,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
} as const;
const FADE_TIMING = { duration: 200, reduceMotion: ReduceMotion.System } as const;
const BAR_TIMING = { duration: 250, easing: Easing.linear, reduceMotion: ReduceMotion.System };
const ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);

type Side = "left" | "right";
/** Where the user last left the capsule, kept while the app runs. */
let lastPlace: { side: Side; bottom: number | null } = { side: "right", bottom: null };

/** The running dictation wherever its chat is not on screen: in the app, and on Android outside it. */
export function DictationOverlay() {
  return (
    <>
      <DictationOutside />
      <DictationInApp />
    </>
  );
}

/** The dictation's capsule while its chat is not open, and the undo of a discarded one. */
function DictationInApp() {
  const voice = useGlobalVoiceInput();
  const resolveMessage = useMessages();
  const presentation = resolveVoiceComposerPresentation(
    voice.state,
    voice.elapsedSeconds,
    resolveMessage,
    voice.paused,
  );
  const ownerFocused = voice.ownerKey !== null && voice.focusedOwners.has(voice.ownerKey);
  const showsCapsule = (voice.dictating || presentation.statusLabel !== null) && !ownerFocused;
  if (!showsCapsule && !voice.discarded) return null;
  const overlay = (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {showsCapsule ? <DictationCapsule /> : null}
      {voice.discarded ? <DiscardUndoToast /> : null}
    </View>
  );
  return Platform.OS === "ios" ? (
    <FullWindowOverlay>
      <GestureHandlerRootView pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        {overlay}
      </GestureHandlerRootView>
    </FullWindowOverlay>
  ) : (
    overlay
  );
}

/**
 * The dictation at the screen's edge while its chat is not open: time and pause in one capsule.
 * A tap returns to the chat; dragging moves it to either edge, or onto the X to discard it.
 */
function DictationCapsule() {
  const voice = useGlobalVoiceInput();
  const gt = useGT();
  const resolveMessage = useMessages();
  const insets = useSafeAreaInsets();
  const { fabSize } = useAndroidControlSizing();
  const progress = useDraftVoiceProgress(voice.ownerKey);
  const presentation = resolveVoiceComposerPresentation(
    voice.state,
    voice.elapsedSeconds,
    resolveMessage,
    voice.paused,
  );
  const phase = voice.state.phase;
  const isError = phase === "error";
  const recording = phase === "recording";
  const preparing = phase === "preparing";
  const label = voice.label ?? gt({ context: "noun, the draft being dictated into" })`Draft`;

  const { caption, hide: hideCaption } = useDictationCaption({
    dictating: voice.dictating,
    paused: voice.paused,
    pending: progress !== null,
    pieces: voice.pieces,
    label,
    errorLabel: isError ? (presentation.statusLabel ?? label) : null,
    entering: true,
    announce: true,
  });

  const defaultBottom =
    Platform.OS === "android"
      ? Math.max(insets.bottom, 16) + 16 + fabSize + 12
      : Math.max(insets.bottom, 12) + IOS_BOTTOM_CHROME_CLEARANCE;
  const minBottom = insets.bottom + 8;
  const topClearance = insets.top + 8;
  const dismissBottom = Math.max(insets.bottom, 16) + 48;
  const [side, setSide] = useState<Side>(lastPlace.side);
  const sideValue = useSharedValue(lastPlace.side === "right" ? 1 : 0);
  const bottom = useSharedValue(lastPlace.bottom ?? defaultBottom);
  const area = useSharedValue({ width: 0, height: 0 });
  const capsuleWidth = useSharedValue(0);
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const dragging = useSharedValue(0);
  const hot = useSharedValue(0);

  const remember = (next: Side, nextBottom: number) => {
    lastPlace = { side: next, bottom: nextBottom };
    setSide(next);
  };
  const feelTarget = () => void Haptics.selectionAsync().catch(() => {});
  const discard = () => voice.discard();
  const pan = usePanGesture({
    minDistance: 8,
    onActivate: () => {
      dragging.set(withTiming(1, FADE_TIMING));
      runOnJS(hideCaption)();
    },
    onUpdate: (event) => {
      dragX.set(event.translationX);
      dragY.set(event.translationY);
      const restX =
        sideValue.value === 1 ? area.value.width - insets.right - capsuleWidth.value : insets.left;
      const centerX = restX + event.translationX + capsuleWidth.value / 2;
      const centerY = area.value.height - bottom.value - CAPSULE_HEIGHT / 2 + event.translationY;
      const targetY = area.value.height - dismissBottom - DISMISS_SIZE / 2;
      const nowHot =
        Math.hypot(centerX - area.value.width / 2, centerY - targetY) < DISMISS_REACH ? 1 : 0;
      if (nowHot !== hot.value) {
        hot.set(nowHot);
        if (nowHot) runOnJS(feelTarget)();
      }
    },
    onDeactivate: () => {
      dragging.set(withTiming(0, FADE_TIMING));
      if (hot.value === 1) {
        hot.set(0);
        runOnJS(discard)();
        dragX.set(withTiming(0, SNAP_TIMING));
        dragY.set(withTiming(0, SNAP_TIMING));
        return;
      }
      const { width, height } = area.value;
      const restX = (forSide: number) =>
        forSide === 1 ? width - insets.right - capsuleWidth.value : insets.left;
      const currentX = restX(sideValue.value) + dragX.value;
      const nextSide = currentX + capsuleWidth.value / 2 < width / 2 ? 0 : 1;
      const currentBottom = bottom.value - dragY.value;
      const maxBottom = height - topClearance - CAPSULE_HEIGHT;
      const nextBottom = Math.min(Math.max(currentBottom, minBottom), maxBottom);
      sideValue.set(nextSide);
      bottom.set(nextBottom);
      dragX.set(currentX - restX(nextSide));
      dragY.set(nextBottom - currentBottom);
      dragX.set(withTiming(0, SNAP_TIMING));
      dragY.set(withTiming(0, SNAP_TIMING));
      runOnJS(remember)(nextSide === 1 ? "right" : "left", nextBottom);
    },
  });

  const placeStyle = useAnimatedStyle(() => {
    const restX =
      sideValue.value === 1 ? area.value.width - insets.right - capsuleWidth.value : insets.left;
    return {
      // Hidden until measured, so it does not flash in from the wrong spot.
      opacity: capsuleWidth.value > 0 && area.value.width > 0 ? 1 : 0,
      transform: [
        { translateX: restX + dragX.value },
        { translateY: area.value.height - bottom.value - CAPSULE_HEIGHT + dragY.value },
        { scale: 1 + dragging.value * 0.04 },
      ],
    };
  });
  const dismissStyle = useAnimatedStyle(() => ({
    opacity: dragging.value,
    transform: [
      { translateY: (1 - dragging.value) * 30 },
      { scale: (0.7 + dragging.value * 0.3) * (1 + hot.value * 0.18) },
    ],
  }));
  const dismissHotStyle = useAnimatedStyle(() => ({ opacity: withTiming(hot.value, FADE_TIMING) }));

  const showsBar = voice.paused && progress !== null;
  const barTarget = Math.max(0.04, progress ?? 1);
  const barWidth = useDerivedValue(() =>
    showsBar
      ? withTiming(barTarget, BAR_TIMING)
      : withSequence(withTiming(1, BAR_TIMING), withDelay(200, withTiming(0, { duration: 0 }))),
  );
  const barOpacity = useDerivedValue(() =>
    showsBar ? withTiming(1, FADE_TIMING) : withDelay(250, withTiming(0, FADE_TIMING)),
  );
  const barStyle = useAnimatedStyle(() => ({
    width: `${barWidth.value * 100}%`,
    opacity: barOpacity.value,
  }));

  const openSettings = isError && voice.state.errorAction === "settings";
  const toggle = () => {
    if (isError) {
      if (!openSettings) {
        void voice.session.retry();
        return;
      }
      voice.dismissError();
      void Linking.openSettings();
      return;
    }
    if (voice.paused) voice.resume();
    else voice.pause();
  };
  const destination = voice.href ? gt`Back to chat ${label}` : label;
  const onRight = side === "right";

  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        area.set({ width, height });
      }}
    >
      <Animated.View
        pointerEvents="none"
        className="absolute size-[60px] items-center justify-center overflow-hidden rounded-full bg-black/70"
        style={[
          { bottom: dismissBottom, left: "50%", marginLeft: -DISMISS_SIZE / 2 },
          dismissStyle,
        ]}
      >
        <Animated.View className="absolute inset-0 bg-danger-foreground" style={dismissHotStyle} />
        <SymbolView
          name="xmark"
          size={22}
          weight="semibold"
          tintColor="#ffffff"
          type="monochrome"
        />
      </Animated.View>

      <GestureDetector gesture={pan}>
        <Animated.View collapsable={false} className="absolute left-0 top-0" style={placeStyle}>
          <Animated.View
            entering={ENTERING}
            onLayout={(event) => capsuleWidth.set(event.nativeEvent.layout.width)}
            className={cn(
              "overflow-hidden border border-border bg-card shadow-md shadow-black/15",
              onRight
                ? "flex-row-reverse rounded-l-full border-r-0 pr-0.5"
                : "flex-row rounded-r-full border-l-0 pl-0.5",
            )}
            style={{ height: CAPSULE_HEIGHT }}
          >
            <Pressable
              accessibilityRole={voice.href ? "link" : "text"}
              accessibilityLabel={`${destination}, ${presentation.statusLabel ?? ""}`}
              accessibilityHint={gt`Drag onto the X to discard`}
              accessibilityActions={[{ name: "discard", label: gt`Discard dictation` }]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === "discard") voice.discard();
              }}
              className="h-full flex-row items-center gap-1.5 px-3 active:opacity-70"
              onPress={() => {
                if (voice.href) openVoiceDestination(voice.href);
              }}
            >
              {isError ? (
                <SymbolView
                  name="exclamationmark.circle"
                  size={14}
                  tintColorClassName="accent-danger-foreground"
                  type="monochrome"
                />
              ) : voice.paused ? (
                <SymbolView
                  name="pause"
                  size={13}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              ) : recording || preparing ? (
                <View
                  className={cn(
                    "size-1.5 rounded-full bg-danger-foreground",
                    preparing && "opacity-40",
                  )}
                />
              ) : null}
              <DictationElapsedTime
                className={cn(
                  "text-[13px]",
                  voice.paused || isError ? "text-foreground-muted" : "text-foreground",
                )}
                seconds={voice.elapsedSeconds}
              />
            </Pressable>
            <View className="h-[22px] w-px self-center bg-border" />
            <CapsuleToggle
              kind={
                isError
                  ? voice.isAvailable
                    ? "retry"
                    : "none"
                  : preparing || !voice.dictating
                    ? "busy"
                    : voice.paused
                      ? "resume"
                      : "pause"
              }
              retryLabel={openSettings ? gt`Open microphone settings` : gt`Retry dictation`}
              onPress={toggle}
            />
            <Animated.View
              pointerEvents="none"
              className="absolute bottom-0 left-0 h-0.5 bg-primary"
              style={barStyle}
            />
          </Animated.View>
          {caption ? (
            <View
              pointerEvents="none"
              className={cn(
                "absolute justify-center",
                onRight ? "items-end pr-2" : "items-start pl-2",
              )}
              style={[
                {
                  width: CAPTION_WIDTH,
                  top: (CAPSULE_HEIGHT - CAPTION_HEIGHT) / 2,
                  height: CAPTION_HEIGHT,
                },
                onRight ? { right: "100%" } : { left: "100%" },
              ]}
            >
              <Animated.View
                key={caption.text}
                entering={ENTERING}
                className="rounded-2xl bg-foreground px-3 py-2 shadow-md shadow-black/20"
              >
                <AppText textRole="footnote" className="text-screen" numberOfLines={3}>
                  {caption.text}
                </AppText>
              </Animated.View>
            </View>
          ) : null}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

function CapsuleToggle(props: {
  readonly kind: "pause" | "resume" | "retry" | "busy" | "none";
  readonly retryLabel: string;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  if (props.kind === "none") return <View className="w-1" />;
  if (props.kind === "busy") {
    return (
      <View className="size-11 items-center justify-center">
        <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
      </View>
    );
  }
  const resume = props.kind === "resume";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        props.kind === "retry"
          ? props.retryLabel
          : resume
            ? gt`Resume dictation`
            : gt`Pause dictation`
      }
      className="size-11 items-center justify-center active:opacity-70"
      onPress={props.onPress}
    >
      <View
        className={cn("size-8 items-center justify-center rounded-full", resume && "bg-danger")}
      >
        <SymbolView
          name={props.kind === "pause" ? "pause" : "mic"}
          size={props.kind === "pause" ? 18 : 17}
          tintColorClassName={resume ? "accent-danger-foreground" : "accent-icon"}
          type="monochrome"
        />
      </View>
    </Pressable>
  );
}

function DiscardUndoToast() {
  const gt = useGT();
  const voice = useGlobalVoiceInput();
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0"
      style={{
        bottom: Math.max(insets.bottom, 12) + 12,
        paddingLeft: insets.left + 12,
        paddingRight: insets.right + 12,
      }}
    >
      <Toast
        message={gt`Dictation discarded`}
        singleLine
        dismissMode="swipe"
        onDismiss={() => voice.session.dictation.settleDiscarded()}
        action={{ label: gt`Undo`, onPress: voice.undoDiscard }}
      />
    </View>
  );
}
