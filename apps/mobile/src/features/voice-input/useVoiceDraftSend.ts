import { useEffect, useEffectEvent, useRef, useState } from "react";

/**
 * Sends a draft that a voice message the user sent has landed in. A send asked for while the
 * composer is blocked (another send running, say) waits for it instead of leaving the words in the
 * draft. A dictation into the same draft takes them along: its send carries the draft, so sending
 * here as well would send them twice. A composer closed before it could send hands it back (`left`).
 */
export function useVoiceDraftSend(input: {
  readonly blocked: boolean;
  readonly dictating: boolean;
  readonly send: () => void;
  readonly left: () => void;
}): () => void {
  const [requested, setRequested] = useState(0);
  const [droppedUpTo, setDroppedUpTo] = useState(0);
  const sentUpTo = useRef(0);
  if (input.dictating && requested > droppedUpTo) setDroppedUpTo(requested);
  const ready = requested > droppedUpTo && !input.dictating && !input.blocked;
  const send = useEffectEvent(input.send);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the send must run after the render that sees the words in the draft and the composer free
  useEffect(() => {
    if (!ready || sentUpTo.current >= requested) return;
    sentUpTo.current = requested;
    send();
  }, [ready, requested]);
  const leave = useEffectEvent(() => {
    if (requested > Math.max(droppedUpTo, sentUpTo.current)) input.left();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands an unsent request back to the voice outbox when the composer goes away
  useEffect(() => () => leave(), []);
  return () => setRequested((count) => count + 1);
}
