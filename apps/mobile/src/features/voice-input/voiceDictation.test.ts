import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { PreparedVoiceTranscription } from "@t3tools/client-runtime/voice-input";
import { resetVoiceInputGlobalsForTests } from "../../../../../packages/client-runtime/src/voice-input/controller";

vi.mock("expo-audio", () => ({ AudioModule: {} }));

import {
  createVoiceInputTarget,
  VoiceInputSession,
  type VoiceRecordingSample,
} from "./voiceInputSession";

const untilPhase = (session: VoiceInputSession, phase: string) =>
  new Promise<void>((resolve) => {
    if (session.getSnapshot().state.phase === phase) return resolve();
    const unsubscribe = session.subscribe(() => {
      if (session.getSnapshot().state.phase !== phase) return;
      unsubscribe();
      resolve();
    });
  });

function createPlan() {
  const withdrawn = { undo: vi.fn(), drop: vi.fn() };
  const plan = {
    nextPiece: vi.fn(() =>
      createVoiceInputTarget("first", () => "first", vi.fn(), { start: 5, end: 5 }),
    ),
    withdraw: vi.fn(() => withdrawn),
    sendDraft: vi.fn(),
    ended: vi.fn(),
  };
  return { plan, withdrawn };
}

function createSession(sampleRecording: () => VoiceRecordingSample | null = () => null) {
  return new VoiceInputSession({
    recorder: {
      uri: "file:///voice.m4a",
      prepareToRecordAsync: vi.fn(async () => {}),
      record: vi.fn(),
      stop: vi.fn(async () => {}),
    },
    getTranscriber: () => ({
      prepare: async (): Promise<PreparedVoiceTranscription> => ({
        locale: "en-US",
        transcribe: async () => "spoken text",
      }),
    }),
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => {},
    releaseRecording: vi.fn(async () => {}),
    deleteRecording: vi.fn(),
    sampleRecording,
    publishAudioLevels: vi.fn(),
    keepAwake: () => () => {},
  });
}

describe("dictation", () => {
  beforeEach(() => resetVoiceInputGlobalsForTests());

  it("pauses and resumes a dictation, counting the time of every piece", async () => {
    vi.useFakeTimers();
    try {
      let sample: VoiceRecordingSample = { durationMillis: 2_400, metering: -20 };
      const session = createSession(() => sample);
      const { plan } = createPlan();
      await session.start(plan.nextPiece(), plan);
      vi.advanceTimersByTime(80);
      expect(session.getSnapshot()).toMatchObject({ dictating: true, paused: false, pieces: 1 });
      expect(session.getSnapshot().dictationSeconds).toBe(2);

      session.dictation.pause();
      await untilPhase(session, "idle");
      expect(session.getSnapshot()).toMatchObject({ dictating: true, paused: true, pieces: 1 });
      expect(session.getSnapshot().dictationSeconds).toBe(2);

      sample = { durationMillis: 3_100, metering: -20 };
      await session.dictation.resume();
      vi.advanceTimersByTime(80);
      expect(plan.nextPiece).toHaveBeenCalledTimes(2);
      expect(session.getSnapshot()).toMatchObject({ paused: false, pieces: 2 });
      expect(session.getSnapshot().dictationSeconds).toBe(5);

      session.dictation.finish();
      await untilPhase(session, "idle");
      expect(session.getSnapshot()).toMatchObject({ dictating: false, paused: false });
      expect(plan.ended).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("brings a discarded dictation back paused until its undo runs out", async () => {
    vi.useFakeTimers();
    try {
      const session = createSession(() => ({ durationMillis: 2_000, metering: -20 }));
      const { plan, withdrawn } = createPlan();
      await session.start(plan.nextPiece(), plan);
      session.dictation.pause();
      await untilPhase(session, "idle");
      await session.dictation.resume();

      session.dictation.discard();
      expect(session.getSnapshot()).toMatchObject({ dictating: false, discarded: true });
      expect(session.getSnapshot().state.phase).toBe("idle");
      expect(plan.withdraw).toHaveBeenCalledOnce();

      session.dictation.undoDiscard();
      expect(withdrawn.undo).toHaveBeenCalledOnce();
      // The piece being recorded when it was discarded stays gone.
      expect(session.getSnapshot()).toMatchObject({
        dictating: true,
        paused: true,
        pieces: 1,
        discarded: false,
      });

      session.dictation.discard();
      vi.advanceTimersByTime(5_000);
      expect(withdrawn.drop).toHaveBeenCalledOnce();
      expect(plan.ended).toHaveBeenCalledOnce();
      expect(session.getSnapshot().discarded).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a paused dictation through its draft", async () => {
    const session = createSession();
    const { plan } = createPlan();
    await session.start(plan.nextPiece(), plan);
    session.dictation.pause();
    await untilPhase(session, "idle");

    session.dictation.send();
    expect(plan.sendDraft).toHaveBeenCalledOnce();
    expect(session.getSnapshot().dictating).toBe(false);
  });

  it("sends a dictation right after its pause once the last piece has stopped", async () => {
    const session = createSession();
    const { plan } = createPlan();
    await session.start(plan.nextPiece(), plan);
    session.dictation.pause();
    session.dictation.send();
    expect(session.getSnapshot().state.phase).toBe("transcribing");
    expect(plan.sendDraft).not.toHaveBeenCalled();

    await untilPhase(session, "idle");
    expect(plan.sendDraft).toHaveBeenCalledOnce();
  });
});
