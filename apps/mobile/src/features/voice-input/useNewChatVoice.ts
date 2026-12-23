import { useState } from "react";

import { useVoiceOutboxItems } from "./voiceOutboxRuntime";
import { newChatVoiceItem } from "./voiceThreadMessages";

/**
 * The recording a new-chat screen stands in for. `sent` still has to start its chat; `shown` stays
 * until that chat has taken the screen over, so the empty start screen never comes back.
 */
export function useNewChatVoice(draftKey: string | null, chatStarted: boolean) {
  const items = useVoiceOutboxItems();
  const sent = newChatVoiceItem(items, draftKey);
  const [last, setLast] = useState(sent);
  if (sent !== null && sent !== last) setLast(sent);
  const held = items.some((item) => item.id === last?.id && item.heldMessage !== undefined);
  return { sent, shown: sent ?? (chatStarted || held ? last : null) };
}
