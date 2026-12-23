import type { VoiceInputController, VoiceInputPhase } from "@t3tools/client-runtime/voice-input";

import type { VoiceInputTarget } from "./voiceInputSession";

/**
 * A dictation runs in pieces: pausing ends the piece being recorded, whose words then arrive in the
 * draft on their own, and resuming records the next one after them.
 */
export type VoiceDictationPlan = {
  /** The next piece, which continues after the words of the earlier ones. */
  readonly nextPiece: () => VoiceInputTarget;
  /**
   * Takes the dictation's words out of the draft and holds back those still on their way.
   * Returns the undo; `drop` makes the removal final.
   */
  readonly withdraw: () => { readonly undo: () => void; readonly drop: () => void };
  /** Sends the draft with its words once they have arrived. */
  readonly sendDraft?: () => void;
  /** Called once the dictation has ended, however it ended. */
  readonly ended?: () => void;
};

/** What the voice input's snapshot shows of the dictation. */
export type VoiceDictationFields = {
  /** A dictation runs, recording or paused, until it is finished, sent or discarded. */
  readonly dictating: boolean;
  /** A dictation runs and records nothing right now. */
  readonly paused: boolean;
  /** Recorded pieces of the running dictation, the one being recorded included. */
  readonly pieces: number;
  /** A dictation just discarded, which the user can still bring back. */
  readonly discarded: boolean;
  /** The whole dictation's recorded time; without one, the recording's. */
  readonly dictationSeconds: number;
};

export const NO_DICTATION: VoiceDictationFields = {
  dictating: false,
  paused: false,
  pieces: 0,
  discarded: false,
  dictationSeconds: 0,
};

/** The voice input session's side of a dictation. */
export type VoiceDictationHost = {
  readonly controller: VoiceInputController;
  readonly target: () => VoiceInputTarget | null;
  readonly startPiece: (target: VoiceInputTarget) => Promise<void>;
  readonly restoreTarget: (target: VoiceInputTarget) => void;
  readonly publish: () => void;
};

type Dictation = {
  readonly plan: VoiceDictationPlan;
  /** Seconds recorded by the pieces before the current one. */
  earlierSeconds: number;
  pieces: number;
  resumeWhenIdle: boolean;
};

const DISCARD_UNDO_MS = 5_000;

export class VoiceDictation {
  private readonly host: VoiceDictationHost;
  private current: Dictation | null = null;
  private discarded: {
    readonly dictation: Dictation;
    readonly target: VoiceInputTarget;
    readonly undo: () => void;
    readonly drop: () => void;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  /** A send asked for while the last piece was still stopping. */
  private sendWhenIdle: (() => void) | null = null;

  constructor(host: VoiceDictationHost) {
    this.host = host;
  }

  get running(): boolean {
    return this.current !== null;
  }

  /** Starts a dictation with its first piece, or resumes the one this owner already runs. */
  start(target: VoiceInputTarget, plan?: VoiceDictationPlan): Promise<void> {
    if (this.current) {
      return target.ownerKey === this.host.target()?.ownerKey ? this.resume() : Promise.resolve();
    }
    this.settleDiscarded();
    if (plan) this.current = { plan, earlierSeconds: 0, pieces: 0, resumeWhenIdle: false };
    return this.host.startPiece(target);
  }

  /** Ends the piece being recorded; its words go on to the draft while the dictation waits. */
  pause(): void {
    if (!this.current) return;
    this.current.resumeWhenIdle = false;
    const { controller } = this.host;
    const phase = controller.currentState.phase;
    if (phase === "recording") void controller.stop("draft");
    else if (phase === "preparing") controller.cancel();
    this.host.publish();
  }

  resume(): Promise<void> {
    const dictation = this.current;
    if (!dictation) return Promise.resolve();
    const phase = this.host.controller.currentState.phase;
    if (capturesAudio(phase)) return Promise.resolve();
    // An on-device transcription of the last piece must finish before the microphone is free.
    if (phase === "transcribing" || phase === "post-processing") {
      dictation.resumeWhenIdle = true;
      return Promise.resolve();
    }
    return this.host.startPiece(dictation.plan.nextPiece());
  }

  /** Clears an error; a dictation with earlier pieces stays, paused. */
  dismissError(): void {
    if (this.host.controller.currentState.phase === "error") this.host.controller.cancel();
  }

  /** Ends the dictation; a piece being recorded still brings its words into the draft. */
  finish(): void {
    const { controller } = this.host;
    if (controller.currentState.phase === "recording") void controller.stop("draft");
    this.end();
  }

  /** Sends what was dictated: a running piece goes along, a paused dictation sends its draft. */
  send(): void {
    const sendDraft = this.current?.plan.sendDraft;
    const { controller } = this.host;
    const phase = controller.currentState.phase;
    if (phase === "recording") void controller.stop("send");
    this.end();
    if (phase === "recording" || !sendDraft) return;
    // The composer drops a send while the voice input is busy.
    if (phase === "transcribing" || phase === "post-processing") this.sendWhenIdle = sendDraft;
    else sendDraft();
  }

  /**
   * Drops the dictation with its words, the piece being recorded included. Until the undo window
   * closes, undoDiscard brings back the earlier pieces, paused.
   */
  discard(): void {
    const dictation = this.current;
    const target = this.host.target();
    const { controller } = this.host;
    const keptPieces =
      (dictation?.pieces ?? 0) - (controller.currentState.phase === "recording" ? 1 : 0);
    // Detached first, so the cancelled piece's time and count stay out of what an undo restores.
    this.current = null;
    this.sendWhenIdle = null;
    controller.cancel();
    if (!dictation || !target || keptPieces <= 0) {
      dictation?.plan.ended?.();
      this.host.publish();
      return;
    }
    this.settleDiscarded();
    dictation.pieces = keptPieces;
    dictation.resumeWhenIdle = false;
    const { undo, drop } = dictation.plan.withdraw();
    this.discarded = {
      dictation,
      target,
      undo,
      drop,
      timer: setTimeout(() => this.settleDiscarded(), DISCARD_UNDO_MS),
    };
    this.host.publish();
  }

  undoDiscard(): void {
    const discarded = this.discarded;
    const phase = this.host.controller.currentState.phase;
    if (!discarded || this.current || (phase !== "idle" && phase !== "error")) return;
    clearTimeout(discarded.timer);
    this.discarded = null;
    discarded.undo();
    this.host.restoreTarget(discarded.target);
    this.current = discarded.dictation;
    this.host.publish();
  }

  /** Makes a discard final now, as when its undo window closes. */
  settleDiscarded(): void {
    const discarded = this.discarded;
    if (!discarded) return;
    clearTimeout(discarded.timer);
    this.discarded = null;
    discarded.drop();
    discarded.dictation.plan.ended?.();
    this.host.publish();
  }

  /** Ends the dictation without touching its words. */
  end(): void {
    this.sendWhenIdle = null;
    if (this.detach()) this.host.publish();
  }

  /** Counts pieces and their time; runs before the session publishes a new phase. */
  phaseChanged(previous: VoiceInputPhase, next: VoiceInputPhase, pieceSeconds: number): void {
    const dictation = this.current;
    if (!dictation || next === previous) return;
    if (previous === "recording") dictation.earlierSeconds += pieceSeconds;
    if (next === "recording") dictation.pieces += 1;
    // A dictation whose first piece never recorded has nothing to pause; an error keeps it for the retry.
    if (dictation.pieces === 0 && next === "idle") this.detach();
  }

  /** Runs after the session published a new phase. */
  settled(phase: VoiceInputPhase): void {
    if (phase === "idle" || phase === "error") {
      const send = this.sendWhenIdle;
      this.sendWhenIdle = null;
      // After an error the last piece is missing, so the draft waits for the user.
      if (phase === "idle") send?.();
    }
    if (phase !== "idle" || !this.current?.resumeWhenIdle) return;
    this.current.resumeWhenIdle = false;
    void this.resume();
  }

  fields(phase: VoiceInputPhase, pieceSeconds: number): VoiceDictationFields {
    const dictation = this.current;
    if (!dictation) {
      return {
        ...NO_DICTATION,
        discarded: this.discarded !== null,
        dictationSeconds: pieceSeconds,
      };
    }
    const capturing = capturesAudio(phase);
    return {
      dictating: true,
      paused: dictation.pieces > 0 && !capturing,
      pieces: dictation.pieces,
      discarded: this.discarded !== null,
      // A finished piece's time already counts among the earlier ones.
      dictationSeconds: dictation.earlierSeconds + (capturing ? pieceSeconds : 0),
    };
  }

  private detach(): boolean {
    const dictation = this.current;
    if (!dictation) return false;
    this.current = null;
    dictation.plan.ended?.();
    return true;
  }
}

function capturesAudio(phase: VoiceInputPhase): boolean {
  return phase === "preparing" || phase === "recording";
}
