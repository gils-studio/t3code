/** For a message deleted from the queue: the recording it waited for goes with it, never to a draft. */
export async function discardHeldVoice(voiceId: string): Promise<void> {
  const { voiceOutbox } = await import("./voiceOutboxRuntime");
  await voiceOutbox.discard(voiceId);
}

/**
 * See dropDraftVoice; loaded lazily, because the voice outbox pulls in native file modules. Never
 * fails: throwing the draft away does not depend on it.
 */
export async function discardDraftVoice(draftKey: string): Promise<void> {
  try {
    const { dropDraftVoice } = await import("./voiceOutboxRuntime");
    dropDraftVoice(draftKey);
  } catch (error) {
    console.warn("[voice] discarding a draft's recordings failed", error);
  }
}
