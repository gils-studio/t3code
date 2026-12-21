import { useEffect, type ReactNode } from "react";
import { Platform, type NativeScrollEvent, type ScrollView } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  cancelAnimation,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useEvent,
  useSharedValue,
  withSpring,
  type AnimatedRef,
  type DerivedValue,
} from "react-native-reanimated";

/**
 * Critically damped: a glide starts from rest and settles in about 350 ms without overshoot, and a
 * new one started mid-glide keeps the rows' speed instead of stopping them.
 */
const GLIDE = { mass: 1, stiffness: 260, damping: 32.25, overshootClamping: true };
/** The feed draws 500 points past the screen; rows held further from their place would leave a gap. */
const MAX_LAG = 450;
/** How far short of its end a feed still counts as sitting at it. */
const END_SLOP = 2;
/**
 * How long after its last scroll a follow may still be going: LegendList sometimes lands on the
 * new end in several scrolls, up to a second apart, and passes through spots short of it.
 */
const FOLLOW_MS = 1000;
/**
 * Whether a fresh feed row fades in. On Android it glides in with the end follow instead: an
 * entering fade started up to a quarter second after the row was laid out there, so the feed slid
 * up blank space and the row's content popped in after it.
 */
export const FRESH_ROWS_FADE_IN = Platform.OS !== "android";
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
  readonly lag: DerivedValue<number>;
}

function atEnd(sample: ScrollSample): boolean {
  "worklet";
  return sample.y >= sample.content - sample.viewport - END_SLOP;
}

/**
 * The end follow scrolls the feed by a row's growth in the frame the row grows, so the feed jumps.
 * In that frame, on the UI thread, every row is put back where it was and springs to its new spot;
 * a follow that lands in several scrolls keeps one glide going. Android only: rows move with the
 * scroll only under Reanimated's ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS.
 */
export function useFeedGlide(enabled: boolean): FeedGlide {
  const scrollRef = useAnimatedRef<ScrollView>();
  // Rows sit `held - glided` from their place: `held` jumps with each follow, `glided` springs after.
  const held = useSharedValue(0);
  const glided = useSharedValue(0);
  const lag = useDerivedValue(() => held.value - glided.value);
  const followedAt = useSharedValue(0);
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
    if (previous.dragging || previous.flinging || sample.dragging || sample.flinging) {
      followedAt.value = 0;
      return;
    }
    const step = sample.y - previous.y;
    if (step === 0) return;
    const now = Date.now();
    const keyboardStill =
      sample.keyboard === previous.keyboard &&
      (keyboard.progress.value === 0 || keyboard.progress.value === 1);
    // Every scroll the list makes on its own while it sits at its end is part of the end follow.
    const following = atEnd(previous) || now - followedAt.value <= FOLLOW_MS;
    // A scroll past MAX_LAG is mostly an earlier turn folding away above the screen, which moves
    // nothing in view; held back, it would slide the whole screen.
    if (
      !following ||
      sample.viewport !== previous.viewport ||
      !keyboardStill ||
      Math.abs(held.value - glided.value + step) > MAX_LAG
    ) {
      followedAt.value = 0;
      return;
    }
    followedAt.value = now;
    if (Math.abs(held.value - glided.value) < 0.5) {
      cancelAnimation(glided);
      held.value = 0;
      glided.value = 0;
    }
    held.value = held.value + step;
    glided.value = withSpring(held.value, GLIDE);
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
  readonly lag: DerivedValue<number>;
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
