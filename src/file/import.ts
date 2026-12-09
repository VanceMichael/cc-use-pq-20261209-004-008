import { CueError, code, natural } from './octets.js';
import {
  encodeScore,
  MAX_PATTERN_ENTRIES,
  MAX_PATTERNS,
  MAX_RUNS,
  MAX_TICK,
  MAX_TRACK_ENTRIES,
  MAX_TRACKS,
  packEntries,
  type Entry,
  type Motif,
  type RGB,
  type Run,
  type Track,
} from './score.js';

type Fields = Record<string, unknown>;

function entry(value: unknown, label: string): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CueError('invalid', `${label} must be an object`);
  }
  return value as Fields;
}

function keys(value: Fields, supported: string[], label: string): void {
  const unknown = Object.keys(value).filter(key => !supported.includes(key));
  if (unknown.length) {
    throw new CueError('invalid', `${label} contains unsupported fields: ${unknown.join(', ')}`);
  }
}

function list(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value)) {
    throw new CueError('invalid', `${label} must be an array`);
  }
  natural(value.length, label, max, 1);
  return value;
}

function colour(value: unknown): RGB {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    throw new CueError('invalid', 'palette colours must use six-digit RGB notation');
  }
  const data = Buffer.from(value.slice(1), 'hex');
  return [data[0],data[1],data[2]];
}

interface Palette {
  colours: RGB[];
  indices: Map<string,number>;
}

function palette(value: unknown): Palette {
  const input = entry(value, 'palette');
  const names = Object.keys(input).sort();
  natural(names.length,'palette size',16,1);
  const colours: RGB[] = [];
  const indices = new Map<string,number>();
  for (const name of names) {
    code(name, 'palette entry');
    indices.set(name, colours.length);
    colours.push(colour(input[name]));
  }
  return { colours, indices };
}

function expandLine(value: unknown, lookup: Palette, length: number, label: string): Run[] {
  const row = entry(value,label);
  keys(row,['ticks','colour','level'],label);
  const ticks = natural(row.ticks, 'duration', MAX_TICK, 1);
  const key = code(row.colour, 'palette name');
  const index = lookup.indices.get(key);
  if (index === undefined) {
    throw new CueError('invalid', `${label} names an unknown colour ${key}`);
  }
  const level = natural(row.level, 'brightness', 63);
  if (length + ticks > MAX_TICK) {
    throw new CueError('limit', `${label} exceeds the maximum rehearsal duration`);
  }
  const parts: Run[] = [];
  let remain = ticks;
  while (remain) {
    const duration = Math.min(remain,1024);
    parts.push({ duration, colour:index, level });
    remain -= duration;
  }
  return parts;
}

type MotifNames = Map<string, number>;

function expandSegment(value: unknown, lookup: Palette, motifs: MotifNames, label: string): Entry[] {
  const row = entry(value, label);
  if ('ref' in row) {
    keys(row, ['ref', 'offset', 'length'], label);
    const name = code(row.ref, 'motif name');
    const ref = motifs.get(name);
    if (ref === undefined) {
      throw new CueError('invalid', `${label} names an unknown motif ${name}`);
    }
    const offset = natural(row.offset, 'motif offset', MAX_PATTERN_ENTRIES - 1);
    const length = natural(row.length, 'motif length', MAX_PATTERN_ENTRIES, 1);
    return [{ ref, offset, length }];
  }
  return expandLine(value, lookup, 0, label);
}

interface MotifTable {
  list: Motif[];
  indices: MotifNames;
}

function patterns(value: unknown, lookup: Palette): MotifTable {
  const table: MotifTable = { list: [], indices: new Map() };
  if (value === undefined) {
    return table;
  }
  const input = entry(value, 'patterns');
  const names = Object.keys(input).sort();
  natural(names.length, 'pattern count', MAX_PATTERNS, 1);
  for (const [index, name] of names.entries()) {
    table.indices.set(code(name, 'pattern name'), index);
  }
  for (const name of names) {
    const items = list(input[name], `pattern ${name}`, MAX_PATTERN_ENTRIES);
    const entries: Entry[] = [];
    for (const [number, item] of items.entries()) {
      entries.push(...expandSegment(item, lookup, table.indices, `pattern ${name} entry ${number + 1}`));
    }
    natural(entries.length, `pattern ${name} entries`, MAX_PATTERN_ENTRIES, 1);
    table.list.push({ name, packed: packEntries(entries), count: entries.length, runs: 0, ticks: 0 });
  }
  return table;
}

function buildTrack(value: unknown, lookup: Palette, motifs: MotifNames, referenced: boolean, index: number): Track {
  const label = `track ${index + 1}`;
  const input = entry(value,label);
  keys(input,['fixture','label','start','mode','segments'],label);
  const fixture = code(input.fixture, 'fixture');
  const id = code(input.label, 'track label');
  const start = natural(input.start, 'track start', MAX_TICK - 1);
  const mode = input.mode;
  if (mode !== 'exclusive' && mode !== 'add') {
    throw new CueError('invalid', `${label} mode is unsupported`);
  }
  if (referenced) {
    const segments = list(input.segments, 'segments', MAX_TRACK_ENTRIES);
    const entries: Entry[] = [];
    for (const [number, segment] of segments.entries()) {
      entries.push(...expandSegment(segment, lookup, motifs, `${label} segment ${number + 1}`));
    }
    natural(entries.length, `${label} entries`, MAX_TRACK_ENTRIES, 1);
    return { fixture, label: id, start, mode, runs: [], program: { entries: packEntries(entries), count: entries.length } };
  }
  const segments = list(input.segments, 'segments', MAX_RUNS);
  const runs: Run[] = [];
  let end = start;
  for (const [number, segment] of segments.entries()) {
    const expanded = expandLine(segment, lookup, end, `${label} segment ${number + 1}`);
    if (expanded.length + runs.length > MAX_RUNS) {
      throw new CueError('limit', `${label} has too many packed runs`);
    }
    for (const run of expanded) {
      end += run.duration;
      runs.push(run);
    }
  }
  return { fixture,label:id,start,mode,runs };
}

export function packScript(value: unknown): Buffer {
  const input = entry(value, 'lighting script');
  keys(input,['edition','title','producer','palette','patterns','tracks'],'lighting script');
  const edition = code(input.edition,'venue edition');
  const title = code(input.title,'score id');
  const producer = code(input.producer,'creative group');
  const colours = palette(input.palette);
  const motifs = patterns(input.patterns, colours);
  const referenced = motifs.list.length > 0;
  const tracks = list(input.tracks, 'tracks', MAX_TRACKS)
    .map((track, index) => buildTrack(track, colours, motifs.indices, referenced, index));
  return encodeScore({
    edition,
    title,
    producer,
    palette: colours.colours,
    tracks,
    ...(referenced ? { motifs: motifs.list } : {}),
  });
}
