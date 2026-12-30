import { z } from "zod";

const count = z.int().nonnegative();
const gatewayTiming = z.strictObject({
  sequence: count,
  phase: z.enum(["initial", "continuation"]),
  durationMs: count,
});
export const hostedTimingSchema = z.strictObject({
  setupMs: count,
  uiMs: count,
  replyWaitMs: count,
  gatewayFetchMs: count,
  gatewayCalls: count,
  repliesTimed: count,
  replies: count,
});

// Browser wall time excludes teardown. Concurrent proposals share one wait
// interval, while observed gateway fetch durations can overlap and are summed.
export class HostedTiming {
  private readonly now: () => number;
  private readonly started: number;
  private readyAt?: number;
  private pending = 0;
  private waitingSince = 0;
  private waited = 0;
  private gatewayFetchMs = 0;
  private gatewayCalls = 0;
  private repliesTimed = 0;
  private replies = 0;

  constructor(now = () => Math.round(performance.now())) {
    this.now = now;
    this.started = now();
  }

  ready() {
    this.readyAt ??= this.now();
  }

  waitForReply(sequence: number, phase: "initial" | "continuation") {
    if (this.pending++ === 0) this.waitingSince = this.now();
    this.replies++;
    let observed = false;
    return {
      observe: (value: unknown) => {
        const { data } = gatewayTiming.safeParse(value);
        if (data?.sequence !== sequence || data.phase !== phase) return;
        if (!observed) this.repliesTimed++;
        observed = true;
        this.gatewayCalls++;
        this.gatewayFetchMs += data.durationMs;
      },
      finish: () => {
        if (--this.pending === 0) this.waited += this.now() - this.waitingSince;
      },
    };
  }

  snapshot() {
    const end = this.now();
    const ready = this.readyAt ?? end;
    const replyWaitMs =
      this.waited + (this.pending ? end - this.waitingSince : 0);
    return {
      setupMs: ready - this.started,
      uiMs: end - ready - replyWaitMs,
      replyWaitMs,
      gatewayFetchMs: this.gatewayFetchMs,
      gatewayCalls: this.gatewayCalls,
      repliesTimed: this.repliesTimed,
      replies: this.replies,
    };
  }
}
