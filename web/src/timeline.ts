import type { DepthProfile } from '../../src/lang/depth-profile.ts';
import { byId } from './dom.ts';
import type { Runner } from './runner.ts';

/** Height of the deepest call, in the 0 to 100 of the drawing. */
const HILL_HEIGHT = 78;
const GROUND = 100;

/**
 * The run from its first to its last instruction, as a walk for a snail. The hills are the function
 * calls: the more calls are active at a moment, the higher the snail is.
 */
export class Timeline {
  private readonly input = byId<HTMLInputElement>('timeline');
  private readonly crawler = byId<SVGElement>('crawler');
  private readonly trail = this.crawler.parentElement!;
  private at = 0;

  constructor(onSeek: (step: number) => void) {
    this.input.addEventListener('input', () => onSeek(Number(this.input.value)));
  }

  render({ debug, reached, activity }: Runner): void {
    const steps = debug?.steps ?? 0;
    this.input.disabled = activity === 'running' || reached === 0;
    this.input.max = String(Math.max(reached, 1));
    this.input.value = String(steps);
    const count = (n: number) => n.toLocaleString('en');
    byId('moment').textContent = reached
      ? `step ${count(steps)} of ${count(reached)}`
      : 'not started';

    const at = steps / Math.max(reached, 1);
    // It looks where it is going. A new run always starts forwards.
    if (at !== this.at) this.crawler.classList.toggle('backwards', reached > 0 && at < this.at);
    this.at = at;
    const heights = debug ? hills(debug.depthProfile, reached) : [];
    const height = heights.findLast(([x]) => x <= at * 1000)?.[1] ?? 0;
    this.trail.style.setProperty('--at', String(at));
    this.trail.style.setProperty('--height', String(height / GROUND));
    const line = heights.map(([x, y]) => `${x.toFixed(1)} ${(GROUND - y).toFixed(1)}`);
    const last = heights.at(-1)?.[0] ?? 0;
    const path = line.length > 0 ? `M0 ${GROUND}L${line.join('L')}L${last} ${GROUND}Z` : '';
    byId('hills-ahead').setAttribute('d', path);
    byId('hills-behind').setAttribute('d', path);
  }
}

/** Points along the skyline, x from 0 to 1000. */
function hills({ samples, interval }: DepthProfile, reached: number): [x: number, y: number][] {
  const deepest = Math.max(4, ...samples);
  const width = 1000 / Math.max(reached, 1);
  const points = samples.map((depth, i): [number, number] => {
    return [i * interval * width, ((Math.max(depth, 1) - 1) / (deepest - 1)) * HILL_HEIGHT];
  });
  const last = points.at(-1);
  // The last sample can be some way before the end.
  if (last && last[0] < 1000) points.push([1000, last[1]]);
  return points.filter(([x]) => x <= 1000);
}
