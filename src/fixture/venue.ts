import { code, CueError, natural } from '../file/octets.js';
import { MAX_COMBINED, programStats } from '../file/program.js';
import type { Score, Track } from '../file/score.js';

export interface Circuit {
  id: string;
  soft: number;
  hard: number;
}

export interface Fixture {
  id: string;
  zone: string;
  circuit: string;
  channels: [number, number, number];
  blend: boolean;
  groups: string[];
}

export interface Venue {
  edition: string;
  circuits: Circuit[];
  fixtures: Fixture[];
}

export interface AdmittedTrack {
  fixture: Fixture;
  track: Track;
  score: Score & { fingerprint: string };
}

type RecordValue = Record<string, unknown>;

function object(value: unknown, label: string): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CueError('invalid', `${label} must be an object`);
  }
  return value as RecordValue;
}

function collection(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) {
    throw new CueError('invalid', `${label} length must be between one and ${max}`);
  }
  return value;
}

function readCircuit(value: unknown): Circuit {
  const row = object(value, 'circuit');
  const id = code(row.id, 'circuit id');
  const soft = natural(row.soft, 'soft budget', 100_000_000, 1);
  const hard = natural(row.hard, 'hard budget', 100_000_000, soft);
  return { id, soft, hard };
}

function readFixture(value: unknown): Fixture {
  const row = object(value, 'fixture');
  const id = code(row.id, 'fixture id');
  const zone = code(row.zone, 'zone id');
  const circuit = code(row.circuit, 'circuit id');
  const ratings = collection(row.channels, 'channel ratings', 3);
  if (ratings.length !== 3 || typeof row.blend !== 'boolean') {
    throw new CueError('invalid', 'fixture requires three channel ratings and a blend decision');
  }
  const channels = ratings.map(watts => natural(watts, 'channel rating', 100_000)) as Fixture['channels'];
  if (channels.every(watts => watts === 0)) {
    throw new CueError('invalid', 'fixture needs at least one rated channel');
  }
  const groups = collection(row.groups, 'creative groups', 24).map(group => code(group, 'creative group'));
  if (new Set(groups).size !== groups.length) {
    throw new CueError('invalid', 'fixture repeats an allowed group');
  }
  return { id, zone, circuit, channels, blend: row.blend, groups };
}

function uniqueById<T extends {id: string}>(rows: T[], label: string): Map<string, T> {
  const result = new Map<string,T>();
  for (const row of rows) {
    if (result.has(row.id)) {
      throw new CueError('invalid', `duplicate ${label} ${row.id}`);
    }
    result.set(row.id, row);
  }
  return result;
}

export function parseVenue(value: unknown): Venue {
  const data = object(value, 'venue');
  const edition = code(data.edition, 'venue edition');
  const circuits = collection(data.circuits, 'circuits', 64).map(readCircuit);
  const fixtures = collection(data.fixtures, 'fixtures', 128).map(readFixture);
  const known = uniqueById(circuits, 'circuit');
  uniqueById(fixtures, 'fixture');
  for (const fixture of fixtures) {
    if (!known.has(fixture.circuit)) {
      throw new CueError('invalid', `fixture ${fixture.id} references an unknown circuit`);
    }
  }
  circuits.sort((a,b) => a.id.localeCompare(b.id));
  fixtures.sort((a,b) => a.id.localeCompare(b.id));
  return { edition, circuits, fixtures };
}

export function admit(venue: Venue, scores: (Score & { fingerprint: string })[]): AdmittedTrack[] {
  const fixtures = new Map(venue.fixtures.map(row => [row.id, row]));
  const seen = new Map<string,string>();
  const accepted: AdmittedTrack[] = [];
  let changeCount = 0;
  for (const score of scores) {
    if (score.edition !== venue.edition) {
      throw new CueError('conflict', `${score.title} was prepared for venue ${score.edition}`);
    }
    const id = `${score.producer}/${score.title}`;
    const previous = seen.get(id);
    if (previous) {
      if (previous !== score.fingerprint) {
        throw new CueError('conflict', `two packets claim score ${id}`);
      }
      continue;
    }
    seen.set(id, score.fingerprint);
    for (const track of score.tracks) {
      const fixture = fixtures.get(track.fixture);
      if (!fixture) {
        throw new CueError('missing', `score ${id} uses an unknown fixture ${track.fixture}`);
      }
      if (!fixture.groups.includes(score.producer)) {
        throw new CueError('denied', `group ${score.producer} cannot use fixture ${fixture.id}`);
      }
      if (track.mode === 'add' && !fixture.blend) {
        throw new CueError('denied', `fixture ${fixture.id} does not allow additive tracks`);
      }
      changeCount += track.program
        ? programStats(score.motifs ?? [], track.program, score.palette.length).runs
        : track.runs.length;
      if (changeCount > MAX_COMBINED) {
        throw new CueError('limit', 'combined scores have too many changes');
      }
      accepted.push({ score, track, fixture });
    }
  }
  return accepted;
}
