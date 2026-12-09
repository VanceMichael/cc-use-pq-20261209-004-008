import { encodeScore, packEntries, MAX_TRACKS, type Entry, type Motif, type Score, type Track } from '../src/file/score.js';
import type { Venue } from '../src/fixture/venue.js';

export const motifVenue: Venue = {
  edition: 'walk-v2',
  circuits: [
    { id: 'north', soft: 100, hard: 140 },
    { id: 'square', soft: 60, hard: 100 },
  ],
  fixtures: [
    { id: 'arch', zone: 'bridge', circuit: 'north', channels: [90, 75, 10], blend: true, groups: ['paper', 'thread'] },
    { id: 'rail', zone: 'bridge', circuit: 'north', channels: [60, 65, 15], blend: false, groups: ['paper'] },
    { id: 'tree', zone: 'plaza', circuit: 'square', channels: [40, 65, 25], blend: true, groups: ['paper', 'thread'] },
    { id: 'steps', zone: 'plaza', circuit: 'square', channels: [40, 60, 30], blend: true, groups: ['paper', 'thread'] },
  ],
};

export function motif(name: string, entries: Entry[]): Motif {
  return { name, packed: packEntries(entries), count: entries.length, runs: 0, ticks: 0 };
}

export function programTrack(
  fixture: string,
  label: string,
  start: number,
  mode: 'exclusive' | 'add',
  entries: Entry[],
): Track {
  return { fixture, label, start, mode, runs: [], program: { entries: packEntries(entries), count: entries.length } };
}

/**
 * A small score that shares motifs between tracks. `wave` nests `blink`, and
 * `leaf` schedules only a segment of `wave`.
 */
export const parade: Score = {
  edition: 'walk-v2',
  title: 'parade',
  producer: 'paper',
  palette: [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]],
  motifs: [
    motif('blink', [
      { duration: 4, colour: 0, level: 63 },
      { duration: 4, colour: 0, level: 0 },
    ]),
    motif('wave', [
      { duration: 2, colour: 1, level: 63 },
      { ref: 0, offset: 0, length: 2 },
      { duration: 2, colour: 2, level: 63 },
    ]),
    motif('glow', [
      { duration: 4, colour: 3, level: 40 },
    ]),
  ],
  tracks: [
    programTrack('arch', 'main', 0, 'add', [
      { ref: 0, offset: 0, length: 2 },
      { ref: 1, offset: 0, length: 3 },
      { ref: 2, offset: 0, length: 1 },
    ]),
    programTrack('rail', 'echo', 4, 'exclusive', [
      { ref: 0, offset: 0, length: 2 },
    ]),
    programTrack('tree', 'leaf', 8, 'add', [
      { ref: 1, offset: 0, length: 2 },
    ]),
  ],
};

export function motifPacket(score: Score = parade): Buffer {
  return encodeScore(structuredClone(score));
}

export const SYNTHETIC_REFERENCES = 512_000;
export const SYNTHETIC_FIXTURES = 8;

export function syntheticVenue(): Venue {
  const fixtures = [];
  for (let index = 0; index < SYNTHETIC_FIXTURES; index += 1) {
    fixtures.push({
      id: `lamp-${index}`,
      zone: index % 2 === 0 ? 'bridge' : 'plaza',
      circuit: index % 2 === 0 ? 'north' : 'square',
      channels: [40, 65, 25] as [number, number, number],
      blend: true,
      groups: ['paper'],
    });
  }
  return {
    edition: 'walk-v9',
    circuits: [
      { id: 'north', soft: 100_000, hard: 140_000 },
      { id: 'square', soft: 60_000, hard: 100_000 },
    ],
    fixtures,
  };
}

/**
 * Builds a pack that stays small on disk yet expands to well over half a
 * million valid references: every track repeats one shared motif.
 */
export function syntheticPack(references: number = SYNTHETIC_REFERENCES): Buffer {
  const perTrack = Math.ceil(references / MAX_TRACKS);
  const motifs = [motif('pulse', [{ duration: 15, colour: 1, level: 50 }])];
  const tracks: Track[] = [];
  let remaining = references;
  for (let index = 0; index < MAX_TRACKS && remaining > 0; index += 1) {
    const count = Math.min(perTrack, remaining);
    remaining -= count;
    const entries: Entry[] = [];
    for (let entry = 0; entry < count; entry += 1) {
      entries.push({ ref: 0, offset: 0, length: 1 });
    }
    tracks.push(programTrack(`lamp-${index % SYNTHETIC_FIXTURES}`, `t${index}`, 0, 'add', entries));
  }
  return encodeScore({
    edition: 'walk-v9',
    title: 'synthetic',
    producer: 'paper',
    palette: [[255, 0, 0], [0, 255, 0], [0, 0, 255]],
    motifs,
    tracks,
  });
}
