import { useState, type ReactNode } from "react";
import Animated, { FadeInDown } from "react-native-reanimated";

/**
 * A message's words. When they arrive in a bubble that first showed none (a voice message's
 * transcript replacing its waveform's wait), they wipe up into place instead of popping in.
 */
export function VoiceTranscriptReveal(props: {
  readonly hasWords: boolean;
  readonly children: ReactNode;
}) {
  const [arrivesLater] = useState(!props.hasWords);
  if (!props.hasWords) return null;
  return arrivesLater ? (
    <Animated.View entering={FadeInDown.duration(240)}>{props.children}</Animated.View>
  ) : (
    props.children
  );
}
