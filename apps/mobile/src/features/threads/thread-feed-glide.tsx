import { useEffect, type ReactNode } from "react";
import type { NativeScrollEvent, ScrollView } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  useAnimatedRef,
  useAnimatedStyle,
  useEvent,
  useSharedValue,
  withTiming,
  type AnimatedRef,
  type SharedValue,
} from "react-native-reanimated";

const GLIDE = { duration: 260, easing: Easing.out(Easing.cubic) };
/** The feed draws 500 points past the screen; rows held further from their place would leave a gap. */
const MAX_LAG = 450;
/** How far short of its end a feed still counts as sitting at it. */
const END_SLOP = 2;
const SCROLL_EVENTS = [
  "onScroll",
  "onScrollBeginDrag",
  "onScrollEndDrag",
  "onMomentumScrollBegin",
  "onMomentumScrollEnd",
];

interface ScrollSample {
  readonly y: number;
  readonly content: number;
  readonly viewport: number;
  readonly keyboard: number;
  readonly dragging: boolean;
  readonly flinging: boolean;
}

/** What Reanimated's own useScrollViewOffset registers on a scroll view; useEvent's type hides it. */
interface ScrollEventRegistration {
  readonly workletEventHandler: {
    registerForEvents(viewTag: number): void;
    unregisterFromEvents(viewTag: number): void;
  };
}

export interface FeedGlide {
  /** Goes to the list's `refScrollView`. */
  readonly scrollRef: AnimatedRef<ScrollView>;
  /** How far every row still sits from the spot the feed scrolled it to. */
  readonly lag: SharedValue<number>;
}

function atEnd(sample: ScrollSample): boolean {
  "worklet";
  return sample.y >= sample.content - sample.viewport - END_SLOP;
}

/**
 * The end follow scrolls by a row's growth in the frame it grows, so the feed jumps. In that
 * frame, on the UI thread, every row is put back and glides to its new spot. Android only: rows
 * move with the scroll only under Reanimated's ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS.
 */
export function useFeedGlide(enabled: boolean): FeedGlide {
  const scrollRef = useAnimatedRef<ScrollView>();
  const lag = useSharedValue(0);
  const on = useSharedValue(enabled);
  const last = useSharedValue<ScrollSample | null>(null);
  const keyboard = useReanimatedKeyboardAnimation();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the flag to the UI thread's scroll handler
  useEffect(() => {
    on.value = enabled;
  }, [enabled, on]);
  const handler = useEvent<NativeScrollEvent>((event) => {
    "worklet";
    const previous = last.value;
    const name = event.eventName;
    const sample: ScrollSample = {
      y: event.contentOffset.y,
      content: event.contentSize.height,
      viewport: event.layoutMeasurement.height,
      keyboard: keyboard.height.value,
      dragging: name.endsWith("onScrollBeginDrag")
        ? true
        : name.endsWith("onScrollEndDrag")
          ? false
          : (previous?.dragging ?? false),
      flinging: name.endsWith("onMomentumScrollBegin")
        ? true
        : name.endsWith("onMomentumScrollEnd")
          ? false
          : (previous?.flinging ?? false),
    };
    last.value = sample;
    if (!on.value || previous === null || !name.endsWith("onScroll")) return;
    if (previous.dragging || previous.flinging || sample.dragging || sample.flinging) return;
    const step = sample.y - previous.y;
    const grew = sample.content - previous.content;
    const keyboardStill =
      sample.keyboard === previous.keyboard &&
      (keyboard.progress.value === 0 || keyboard.progress.value === 1);
    // The list moved to its new end by the change in length, or less when it was short of a screen.
    const followed =
      step !== 0 &&
      Math.sign(step) === Math.sign(grew) &&
      Math.abs(step) <= Math.abs(grew) + END_SLOP &&
      atEnd(previous) &&
      atEnd(sample);
    if (
      !followed ||
      sample.viewport !== previous.viewport ||
      !keyboardStill ||
      Math.abs(lag.value + step) > MAX_LAG
    ) {
      return;
    }
    lag.value = lag.value + step;
    lag.value = withTiming(0, GLIDE);
  }, SCROLL_EVENTS) as unknown as ScrollEventRegistration;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the native scroll view's events, as Reanimated's useScrollViewOffset does
  useEffect(
    () =>
      scrollRef.observe((tag) => {
        if (!tag) return;
        handler.workletEventHandler.registerForEvents(tag);
        return () => handler.workletEventHandler.unregisterFromEvents(tag);
      }),
    [handler, scrollRef],
  );
  return { scrollRef, lag };
}

/** One feed row, or the feed's footer, drawn `lag` points from its place while the feed glides. */
export function FeedGlideRow(props: {
  readonly lag: SharedValue<number>;
  readonly children: ReactNode;
}) {
  const { lag } = props;
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: lag.value }] }));
  return (
    <Animated.View collapsable={false} style={style}>
      {props.children}
    </Animated.View>
  );
}
