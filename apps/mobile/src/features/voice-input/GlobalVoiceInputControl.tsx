import type { ReactNode } from "react";
import { View } from "react-native";

import { DictationOverlay } from "./DictationCapsule";
import { RecordingSilenceBanner } from "./RecordingSilenceBanner";

export function GlobalVoiceInputControl(props: { readonly children: ReactNode }) {
  return (
    <>
      <View className="flex-1">{props.children}</View>
      <DictationOverlay />
      <RecordingSilenceBanner />
    </>
  );
}
