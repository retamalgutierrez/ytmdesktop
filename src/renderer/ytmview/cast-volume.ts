import type { SpeakerVolume } from "./scripts/dial";

type Transfer = (
  action: "read" | "refresh" | "set",
  change?: SpeakerVolume,
) => Promise<SpeakerVolume | null>;

// Only send the latest position in each interval. The SoundTouch itself
// coalesces volume commands, so flooding the channel makes it lag.
export class CastVolume {
  private current: SpeakerVolume | null = null;
  private pending: SpeakerVolume | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private revision = 0;
  private nextSend = 0;
  private settleUntil = 0;

  constructor(
    private transfer: Transfer,
    private render: (value: SpeakerVolume | null) => void,
  ) {}

  async read(refresh = false) {
    const revision = this.revision;
    if (this.pending) return;
    const value = await this.transfer(refresh ? "refresh" : "read").catch(
      () => null,
    );
    if (revision !== this.revision || this.pending) return;
    if (
      value &&
      value.session === this.current?.session &&
      performance.now() < this.settleUntil &&
      (value.level !== this.current.level || value.muted !== this.current.muted)
    )
      return;
    this.current = value;
    this.render(value);
  }

  change(level?: number) {
    if (!this.current) return;
    const next = { ...this.current };
    if (level === undefined) next.muted = !next.muted;
    else {
      if (!Number.isInteger(level) || level < 0 || level > 100) return;
      next.level = level;
      next.muted = false;
    }
    this.revision++;
    this.current = this.pending = next;
    this.render(next);
    const delay = this.nextSend - performance.now();
    if (delay <= 0 || level === undefined) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), delay);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const value = this.pending;
    if (!value) return;
    const revision = this.revision;
    this.pending = null;
    this.nextSend = performance.now() + 180;
    this.settleUntil = performance.now() + 1100;
    void this.transfer("set", value)
      .catch(() => null)
      .then((reply) => {
        if (!reply && revision === this.revision) this.reset();
      });
  }

  reset() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.current = this.pending = null;
    this.revision++;
    this.settleUntil = this.nextSend = 0;
    this.render(null);
  }
}
