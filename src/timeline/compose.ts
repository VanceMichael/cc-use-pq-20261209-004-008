import { CueError } from '../file/octets.js';
import type { Mode, RGB } from '../file/score.js';
import type { AdmittedTrack, Fixture } from '../fixture/venue.js';

interface Contribution {
  id: string;
  colour: RGB;
  mode: Mode;
}

interface Edge {
  tick: number;
  incoming?: Contribution;
  id: string;
}

export interface LampSlice {
  start: number;
  end: number;
  fixture: Fixture;
  colour: RGB;
  tracks: string[];
}

function tint(rgb: RGB, level: number): RGB {
  return [
    Math.round(rgb[0] * level / 63),
    Math.round(rgb[1] * level / 63),
    Math.round(rgb[2] * level / 63),
  ];
}

function schedule(tracks: AdmittedTrack[]): Map<Fixture, Edge[]> {
  const events = new Map<Fixture, Edge[]>();
  for (const { fixture, score, track } of tracks) {
    const id = `${score.producer}/${score.title}/${track.label}`;
    const existing = events.get(fixture);
    const edges = existing ?? [];
    if (!existing) {
      events.set(fixture, edges);
    }
    let tick = track.start;
    for (const run of track.runs) {
      edges.push({ tick, id, incoming: { id, colour: tint(score.palette[run.colour], run.level), mode: track.mode } });
      tick += run.duration;
    }
    edges.push({ tick, id });
  }
  return events;
}

function combined(active: Map<string,Contribution>, fixture: Fixture, tick: number): RGB {
  let red = 0;
  let green = 0;
  let blue = 0;
  for (const entry of active.values()) {
    if (entry.mode === 'exclusive' && active.size > 1) {
      throw new CueError('conflict', `exclusive overlap on ${fixture.id} at tick ${tick} (${[...active.keys()].sort().join(', ')})`);
    }
    red += entry.colour[0];
    green += entry.colour[1];
    blue += entry.colour[2];
  }
  return [Math.min(red, 255), Math.min(green, 255), Math.min(blue, 255)];
}

function comparable(a: LampSlice, b: LampSlice): boolean {
  return a.end === b.start &&
    a.colour.every((value, index) => value === b.colour[index]) &&
    a.tracks.length === b.tracks.length && a.tracks.every((value, index) => value === b.tracks[index]);
}

export function compose(tracks: AdmittedTrack[]): LampSlice[] {
  const slices: LampSlice[] = [];
  for (const [fixture, edges] of schedule(tracks)) {
    edges.sort((a,b) => a.tick - b.tick || a.id.localeCompare(b.id));
    const active = new Map<string,Contribution>();
    let index = 0;
    let previous: LampSlice | undefined;
    while (index < edges.length) {
      const tick = edges[index].tick;
      do {
        const change = edges[index];
        if (change.incoming) {
          active.set(change.id,change.incoming);
        } else {
          active.delete(change.id);
        }
        index += 1;
      } while (index < edges.length && edges[index].tick === tick);
      const next = edges[index]?.tick;
      if (!active.size || next === undefined) {
        continue;
      }
      const current: LampSlice = {
        start: tick, end: next, fixture, colour: combined(active, fixture, tick),
        tracks: [...active.keys()].sort(),
      };
      if (previous && comparable(previous,current)) {
        previous.end = next;
      } else {
        previous = current;
        slices.push(current);
      }
    }
  }
  return slices.sort((a,b) => a.start - b.start || a.fixture.id.localeCompare(b.fixture.id) || a.end - b.end);
}
