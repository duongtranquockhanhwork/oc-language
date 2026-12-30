const MAX_SAMPLES = 1024;

/**
 * Remembers how many calls were active over a run, however long it is. Samples are evenly spaced:
 * when there are too many, every second one goes and the distance doubles.
 */
export class DepthProfile {
  /** `samples[i]` is the depth after `i * interval` instructions. */
  samples: number[] = [];
  interval = 1;

  /** The next step at which a sample is due. */
  get next(): number {
    return this.samples.length * this.interval;
  }

  add(depth: number): void {
    this.samples.push(depth);
    if (this.samples.length < MAX_SAMPLES) return;
    this.samples = this.samples.filter((_, i) => i % 2 === 0);
    this.interval *= 2;
  }
}
