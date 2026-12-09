import { BitEncoder, Bits, CueError, natural } from './octets.js';
import type { Run } from './score.js';

export const MAX_TICK = 120_000;
export const MAX_PATTERNS = 4096;
export const MAX_PATTERN_ENTRIES = 4096;
export const MAX_PATTERN_BYTES = 0xffff;
export const MAX_TRACK_ENTRIES = MAX_TICK;
export const MAX_DEPTH = 24;
export const MAX_EXPANDED = 1_000_000;
export const MAX_COMBINED = 1_000_000;

/**
 * Decoded entry sequence. Literal runs store duration in `a` and
 * (colour << 6) | level in `b`. Motif references store the motif index in
 * `a` and (offset << 12) | (length - 1) in `b`.
 */
export interface EntryTable {
  kind: Uint8Array;
  a: Uint32Array;
  b: Uint32Array;
}

export interface Motif {
  name: string;
  packed: Buffer;
  count: number;
  runs: number;
  ticks: number;
  table?: EntryTable;
  runPrefix?: Float64Array;
  tickPrefix?: Float64Array;
}

export interface Program {
  entries: Buffer;
  count: number;
}

export type Entry = Run | { ref: number; offset: number; length: number };

function isReference(entry: Entry): entry is { ref: number; offset: number; length: number } {
  return 'ref' in entry;
}

export function packEntries(entries: Entry[]): Buffer {
  const bits = new BitEncoder();
  for (const entry of entries) {
    if (isReference(entry)) {
      bits.write(1, 1);
      bits.write(natural(entry.ref, 'motif index', MAX_PATTERNS - 1), 12);
      bits.write(natural(entry.offset, 'motif offset', MAX_PATTERN_ENTRIES - 1), 12);
      bits.write(natural(entry.length, 'motif length', MAX_PATTERN_ENTRIES, 1) - 1, 12);
    } else {
      bits.write(0, 1);
      bits.write(natural(entry.duration, 'run duration', 1024, 1) - 1, 10);
      bits.write(natural(entry.colour, 'palette index', 15), 4);
      bits.write(natural(entry.level, 'brightness', 63), 6);
    }
  }
  return bits.build();
}

export function decodeEntries(packed: Buffer, count: number, paletteSize: number, origin: number): EntryTable {
  const kind = new Uint8Array(count);
  const a = new Uint32Array(count);
  const b = new Uint32Array(count);
  const bits = new Bits(packed, origin);
  for (let index = 0; index < count; index += 1) {
    if (bits.read(1) === 0) {
      const duration = bits.read(10) + 1;
      const colour = natural(bits.read(4), 'palette index', paletteSize - 1);
      const level = bits.read(6);
      a[index] = duration;
      b[index] = (colour << 6) | level;
    } else {
      kind[index] = 1;
      a[index] = bits.read(12);
      b[index] = (bits.read(12) << 12) | bits.read(12);
    }
  }
  bits.end();
  return { kind, a, b };
}

function defineHidden(motif: Motif, key: 'table' | 'runPrefix' | 'tickPrefix', value: EntryTable | Float64Array): void {
  Object.defineProperty(motif, key, { value, writable: true, configurable: true, enumerable: false });
}

/**
 * Decodes every motif, checks names, reference bounds and cycles, then
 * caches prefix sums of expanded runs and ticks. Analysis is kept on
 * non-enumerable fields so inspection output stays compact.
 */
export function analysePatterns(motifs: Motif[], paletteSize: number): void {
  natural(motifs.length, 'motif count', MAX_PATTERNS);
  const names = new Set<string>();
  for (const motif of motifs) {
    if (names.has(motif.name)) {
      throw new CueError('invalid', `duplicate motif name ${motif.name}`);
    }
    names.add(motif.name);
    if (!motif.table) {
      defineHidden(motif, 'table', decodeEntries(motif.packed, motif.count, paletteSize, 0));
    }
  }
  const states = new Uint8Array(motifs.length);
  const depths = new Uint32Array(motifs.length);
  const visit = (index: number): void => {
    if (states[index] === 2) {
      return;
    }
    const motif = motifs[index];
    if (states[index] === 1) {
      throw new CueError('invalid', `motif ${motif.name} is part of a reference cycle`);
    }
    states[index] = 1;
    const table = motif.table!;
    const runPrefix = new Float64Array(motif.count + 1);
    const tickPrefix = new Float64Array(motif.count + 1);
    let depth = 1;
    for (let entry = 0; entry < motif.count; entry += 1) {
      let runs = 1;
      let ticks = table.a[entry];
      if (table.kind[entry] === 1) {
        const ref = table.a[entry];
        if (ref >= motifs.length) {
          throw new CueError('missing', `motif ${motif.name} refers to an unknown motif`);
        }
        const target = motifs[ref];
        const offset = table.b[entry] >>> 12;
        const length = (table.b[entry] & 0xfff) + 1;
        if (offset + length > target.count) {
          throw new CueError('invalid', `motif ${motif.name} reads a segment outside ${target.name}`);
        }
        visit(ref);
        depth = Math.max(depth, depths[ref] + 1);
        runs = target.runPrefix![offset + length] - target.runPrefix![offset];
        ticks = target.tickPrefix![offset + length] - target.tickPrefix![offset];
      }
      runPrefix[entry + 1] = runPrefix[entry] + runs;
      tickPrefix[entry + 1] = tickPrefix[entry] + ticks;
    }
    depths[index] = depth;
    if (depth > MAX_DEPTH) {
      throw new CueError('limit', 'motif nesting exceeds the published depth');
    }
    motif.runs = runPrefix[motif.count];
    motif.ticks = tickPrefix[motif.count];
    defineHidden(motif, 'runPrefix', runPrefix);
    defineHidden(motif, 'tickPrefix', tickPrefix);
    states[index] = 2;
  };
  for (let index = 0; index < motifs.length; index += 1) {
    visit(index);
  }
}

export function ensureAnalysis(motifs: Motif[], paletteSize: number): void {
  if (motifs.every(motif => motif.table !== undefined && motif.runPrefix !== undefined)) {
    return;
  }
  analysePatterns(motifs, paletteSize);
}

export interface ProgramStats {
  runs: number;
  ticks: number;
}

/** Validates a track program against the motif library without materializing runs. */
export function programStats(motifs: Motif[], program: Program, paletteSize: number, origin = 0): ProgramStats {
  ensureAnalysis(motifs, paletteSize);
  const table = decodeEntries(program.entries, program.count, paletteSize, origin);
  let runs = 0;
  let ticks = 0;
  for (let entry = 0; entry < program.count; entry += 1) {
    if (table.kind[entry] === 0) {
      runs += 1;
      ticks += table.a[entry];
    } else {
      const ref = table.a[entry];
      if (ref >= motifs.length) {
        throw new CueError('missing', 'track refers to an unknown motif');
      }
      const target = motifs[ref];
      const offset = table.b[entry] >>> 12;
      const length = (table.b[entry] & 0xfff) + 1;
      if (offset + length > target.count) {
        throw new CueError('invalid', `track reads a segment outside motif ${target.name}`);
      }
      runs += target.runPrefix![offset + length] - target.runPrefix![offset];
      ticks += target.tickPrefix![offset + length] - target.tickPrefix![offset];
    }
    if (ticks > MAX_TICK) {
      throw new CueError('limit', 'track exceeds rehearsal horizon');
    }
  }
  return { runs, ticks };
}

/** Expands a program into runs one at a time so large packs stay within memory. */
export function* expandProgram(motifs: Motif[], program: Program, paletteSize: number, origin = 0): Generator<Run> {
  ensureAnalysis(motifs, paletteSize);
  const root = decodeEntries(program.entries, program.count, paletteSize, origin);
  const stack: { table: EntryTable; index: number; end: number }[] = [{ table: root, index: 0, end: program.count }];
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top.index >= top.end) {
      stack.pop();
      continue;
    }
    const index = top.index;
    top.index += 1;
    if (top.table.kind[index] === 0) {
      yield { duration: top.table.a[index], colour: (top.table.b[index] >>> 6) & 15, level: top.table.b[index] & 63 };
    } else {
      const motif = motifs[top.table.a[index]];
      const offset = top.table.b[index] >>> 12;
      const length = (top.table.b[index] & 0xfff) + 1;
      stack.push({ table: motif.table!, index: offset, end: offset + length });
    }
  }
}
