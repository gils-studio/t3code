import { AppState } from "react-native";

/** Spans older than this cannot overlap a recording still waiting for its words. */
const KEEP_MS = 86_400_000;

const startedAt = Date.now();
let awaySince: number | null = AppState.currentState === "background" ? startedAt : null;
let spans: Array<{ readonly from: number; readonly to: number }> = [];

AppState.addEventListener("change", (state) => {
  const now = Date.now();
  if (state === "background") {
    awaySince ??= now;
  } else if (awaySince !== null) {
    spans = [...spans.filter((span) => now - span.to < KEEP_MS), { from: awaySince, to: now }];
    awaySince = null;
  }
});

/**
 * How long the app was in the background or not running since `since`. Time before this process
 * started counts as away: the app was killed or not yet opened.
 */
export function appAwayMsSince(since: number, now = Date.now()): number {
  let away = Math.max(0, Math.min(startedAt, now) - since);
  const overlap = (from: number, to: number) =>
    Math.max(0, Math.min(to, now) - Math.max(from, since, startedAt));
  for (const span of spans) away += overlap(span.from, span.to);
  if (awaySince !== null) away += overlap(awaySince, now);
  return away;
}
