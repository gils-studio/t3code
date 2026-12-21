import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

export type DictationCaption = { readonly text: string; readonly ms: number; readonly key: number };

let nextKey = 1;
const caption = (text: string, ms: number): DictationCaption => ({ text, ms, key: nextKey++ });

/**
 * The caption beside the dictation capsule: each change of pause, transcription and error, and
 * with `entering` also where the dictation stands when the capsule appears. Gone after its time.
 */
export function useDictationCaption(input: {
  readonly dictating: boolean;
  readonly paused: boolean;
  /** Pieces of the paused dictation are still being transcribed. */
  readonly pending: boolean;
  readonly pieces: number;
  readonly label: string;
  /** The error's own label, while the dictation stopped on one. */
  readonly errorLabel: string | null;
  readonly entering: boolean;
  /** Screen readers hear it; off where the native capsule announces it itself. */
  readonly announce: boolean;
}): { readonly caption: DictationCaption | null; readonly hide: () => void } {
  const gt = useGT();
  const { dictating, paused, pending, pieces, label, errorLabel } = input;
  const isError = errorLabel !== null;
  const [current, setCurrent] = useState<DictationCaption | null>(() => {
    if (!input.entering) return null;
    if (errorLabel !== null) return caption(errorLabel, 4_000);
    return caption(
      paused
        ? gt({ context: "caption beside the dictation capsule" })`Paused · ${label}`
        : gt({ context: "caption beside the dictation capsule" })`Still recording · ${label}`,
      2_600,
    );
  });
  const [seen, setSeen] = useState({ paused, pending, isError });
  if (seen.paused !== paused || seen.pending !== pending || seen.isError !== isError) {
    setSeen({ paused, pending, isError });
    const next =
      errorLabel !== null && !seen.isError
        ? caption(errorLabel, 4_000)
        : paused && !seen.paused
          ? caption(
              gt({
                context: "caption beside the dictation capsule",
              })`Paused · transcribing piece ${pieces}`,
              2_600,
            )
          : !paused && seen.paused && dictating && !isError
            ? caption(
                gt({ context: "caption beside the dictation capsule" })`Recording again`,
                2_600,
              )
            : paused && seen.pending && !pending
              ? caption(
                  gt({ context: "caption beside the dictation capsule" })`All transcribed`,
                  1_800,
                )
              : null;
    if (next) setCurrent(next);
  }
  const announce = input.announce;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the caption on a timer and announces it to screen readers
  useEffect(() => {
    if (!current) return;
    if (announce) AccessibilityInfo.announceForAccessibility(current.text);
    const timer = setTimeout(() => setCurrent(null), current.ms);
    return () => clearTimeout(timer);
  }, [current, announce]);
  return { caption: current, hide: () => setCurrent(null) };
}
