import { CueError } from '../file/octets.js';
import { expandTrack, type Mode, type RGB, type Run } from '../file/score.js';
import type { AdmittedTrack, Fixture } from '../fixture/venue.js';

export interface LampSlice {
  start: number;
  end: number;
  fixture: Fixture;
  colour: RGB;
  tracks: string[];
}

interface Lane {
  id: string;
  mode: Mode;
  palette: readonly RGB[];
  iterator: Generator<Run>;
  run: Run | undefined;
  at: number;
  end: number;
  tinted: RGB;
}

function tint(rgb: RGB, level: number): RGB {
  return [
    Math.round(rgb[0] * level / 63),
    Math.round(rgb[1] * level / 63),
    Math.round(rgb[2] * level / 63),
  ];
}

function pull(lane: Lane): void {
  const next = lane.iterator.next();
  if (next.done) {
    lane.run = undefined;
    lane.end = Infinity;
    return;
  }
  lane.run = next.value;
  lane.end = lane.at + next.value.duration;
  lane.tinted = tint(lane.palette[next.value.colour], next.value.level);
}

function comparable(a: LampSlice, b: LampSlice): boolean {
  return a.end === b.start &&
    a.colour.every((value, index) => value === b.colour[index]) &&
    a.tracks.length === b.tracks.length && a.tracks.every((value, index) => value === b.tracks[index]);
}

/**
 * Sweeps one fixture with a running merge over its tracks. Runs are pulled
 * from generators, so referenced material never accumulates in memory.
 */
function sweep(fixture: Fixture, tracks: AdmittedTrack[], slices: LampSlice[]): void {
  const lanes: Lane[] = tracks.map(({ score, track }) => {
    const lane: Lane = {
      id: `${score.producer}/${score.title}/${track.label}`,
      mode: track.mode,
      palette: score.palette,
      iterator: expandTrack(score, track),
      run: undefined,
      at: track.start,
      end: Infinity,
      tinted: [0, 0, 0],
    };
    pull(lane);
    return lane;
  });
  let tick = Infinity;
  for (const lane of lanes) {
    tick = Math.min(tick, lane.at);
  }
  const ids: string[] = [];
  let previous: LampSlice | undefined;
  while (tick !== Infinity) {
    for (const lane of lanes) {
      if (lane.run && lane.end === tick) {
        lane.at = lane.end;
        pull(lane);
      }
    }
    let red = 0;
    let green = 0;
    let blue = 0;
    let exclusive = false;
    ids.length = 0;
    for (const lane of lanes) {
      if (lane.run && lane.at <= tick && tick < lane.end) {
        exclusive = exclusive || lane.mode === 'exclusive';
        red += lane.tinted[0];
        green += lane.tinted[1];
        blue += lane.tinted[2];
        ids.push(lane.id);
      }
    }
    let next = Infinity;
    for (const lane of lanes) {
      if (lane.run) {
        next = Math.min(next, tick < lane.at ? lane.at : lane.end);
      }
    }
    if (ids.length && next > tick) {
      if (exclusive && ids.length > 1) {
        throw new CueError('conflict',
          `exclusive overlap on ${fixture.id} at tick ${tick} (${[...ids].sort().join(', ')})`);
      }
      const current: LampSlice = {
        start: tick,
        end: next,
        fixture,
        colour: [Math.min(red, 255), Math.min(green, 255), Math.min(blue, 255)],
        tracks: ids.slice().sort(),
      };
      if (previous && comparable(previous, current)) {
        previous.end = next;
      } else {
        previous = current;
        slices.push(current);
      }
    }
    tick = next;
  }
}

export function compose(tracks: AdmittedTrack[]): LampSlice[] {
  const fixtures = new Map<Fixture, AdmittedTrack[]>();
  for (const admitted of tracks) {
    const list = fixtures.get(admitted.fixture);
    if (list) {
      list.push(admitted);
    } else {
      fixtures.set(admitted.fixture, [admitted]);
    }
  }
  const slices: LampSlice[] = [];
  for (const [fixture, list] of fixtures) {
    sweep(fixture, list, slices);
  }
  return slices.sort((a, b) => a.start - b.start || a.fixture.id.localeCompare(b.fixture.id) || a.end - b.end);
}
