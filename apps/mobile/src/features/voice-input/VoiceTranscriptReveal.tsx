import { useLayoutEffect, useState, type ReactNode } from "react";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

/**
 * A message's words. When they arrive in a bubble that first showed none (a voice message's
 * transcript replacing its waveform's wait), they fade in while the feed glides the grown bubble
 * into place. The fade runs from the frame the words mount: an entering animation started up to
 * a quarter second later on Android and left the grown bubble empty until then.
 */
export function VoiceTranscriptReveal(props: {
  readonly hasWords: boolean;
  readonly children: ReactNode;
}) {
  const [arrivesLater] = useState(!props.hasWords);
  const shown = useSharedValue(arrivesLater ? 0 : 1);
  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  const { hasWords } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the UI thread's fade in the commit that mounts the words
  useLayoutEffect(() => {
    if (arrivesLater && hasWords) shown.set(withTiming(1, { duration: 200 }));
  }, [arrivesLater, hasWords, shown]);
  if (!hasWords) return null;
  return arrivesLater ? (
    <Animated.View style={style}>{props.children}</Animated.View>
  ) : (
    props.children
  );
}
