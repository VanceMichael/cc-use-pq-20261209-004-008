import { timingSafeEqual } from 'node:crypto';
import { Bits, BitEncoder, Cursor, CueError, Encoder, code, hash, natural } from './octets.js';

const magic = Buffer.from('LQSC');
export const MAX_SCORE = 192 * 1024;
export const MAX_TICK = 120_000;
export const MAX_TRACKS = 64;
export const MAX_RUNS = 512;
export const MAX_EVENTS = 8192;

export type RGB = readonly [number, number, number];
export type Mode = 'exclusive' | 'add';

export interface Run {
  duration: number;
  colour: number;
  level: number;
}

export interface Track {
  fixture: string;
  label: string;
  start: number;
  mode: Mode;
  runs: Run[];
}

export interface Score {
  edition: string;
  title: string;
  producer: string;
  palette: RGB[];
  tracks: Track[];
}

function readPalette(cursor: Cursor): RGB[] {
  const count = natural(cursor.u8(), 'palette count', 16, 1);
  const palette: RGB[] = [];
  for (let index = 0; index < count; index += 1) {
    palette.push([cursor.u8(), cursor.u8(), cursor.u8()]);
  }
  return palette;
}

function readTrack(cursor: Cursor, palette: RGB[]): Track {
  const fixture = cursor.id('fixture');
  const label = cursor.id('track label');
  const start = natural(cursor.u24(), 'track start', MAX_TICK - 1);
  const mode = cursor.u8();
  if (mode > 1) {
    throw new CueError('invalid', 'unsupported track mode', cursor.position - 1);
  }
  const count = natural(cursor.u16(), 'run count', MAX_RUNS, 1);
  const origin = cursor.position;
  const bits = new Bits(cursor.take(cursor.remaining), origin);
  const runs: Run[] = [];
  let end = start;
  for (let index = 0; index < count; index += 1) {
    const duration = bits.read(10) + 1;
    const colour = natural(bits.read(4), 'palette index', palette.length - 1);
    const level = bits.read(6);
    end += duration;
    if (end > MAX_TICK) {
      throw new CueError('limit', 'track exceeds rehearsal horizon');
    }
    runs.push({ duration, colour, level });
  }
  bits.end();
  return { fixture, label, start, mode: mode ? 'add' : 'exclusive', runs };
}

function writePalette(writer: Encoder, palette: RGB[]): void {
  writer.u8(natural(palette.length, 'palette count', 16, 1));
  for (const colour of palette) {
    if (colour.length !== 3) {
      throw new CueError('invalid', 'palette entries must contain three channels');
    }
    for (const channel of colour) {
      writer.u8(channel);
    }
  }
}

function writeTrack(track: Track, palette: RGB[]): Buffer {
  const writer = new Encoder();
  writer.id(track.fixture, 'fixture');
  writer.id(track.label, 'track label');
  writer.u24(natural(track.start, 'track start', MAX_TICK - 1));
  if (track.mode !== 'exclusive' && track.mode !== 'add') {
    throw new CueError('invalid', 'unsupported track mode');
  }
  writer.u8(track.mode === 'add' ? 1 : 0);
  writer.u16(natural(track.runs.length, 'run count', MAX_RUNS, 1));
  const bits = new BitEncoder();
  let end = track.start;
  for (const run of track.runs) {
    end += natural(run.duration, 'run duration', 1024, 1);
    if (end > MAX_TICK) {
      throw new CueError('limit', 'track exceeds rehearsal horizon');
    }
    bits.write(run.duration - 1, 10);
    bits.write(natural(run.colour, 'palette index', palette.length - 1), 4);
    bits.write(run.level, 6);
  }
  writer.put(bits.build());
  return writer.build();
}

export function encodeScore(score: Score): Buffer {
  const writer = new Encoder();
  writer.id(score.edition, 'venue edition');
  writer.id(score.title, 'score id');
  writer.id(score.producer, 'creative group');
  writePalette(writer, score.palette);
  writer.u8(natural(score.tracks.length, 'track count', MAX_TRACKS, 1));
  const labels = new Set<string>();
  let events = 0;
  for (const track of score.tracks) {
    const compiled = writeTrack(track, score.palette);
    if (labels.has(track.label)) {
      throw new CueError('invalid', 'duplicate track label');
    }
    labels.add(track.label);
    events += track.runs.length;
    if (events > MAX_EVENTS) {
      throw new CueError('limit', 'score contains too many changes');
    }
    writer.u16(compiled.length);
    writer.put(compiled);
  }
  const body = writer.build();
  const frame = new Encoder();
  frame.put(magic);
  frame.u8(1);
  frame.u8(0);
  frame.u32(body.length);
  frame.put(body);
  const content = frame.build();
  if (content.length + 32 > MAX_SCORE) {
    throw new CueError('limit', 'score exceeds byte limit');
  }
  return Buffer.concat([content, hash(content)]);
}

export function decodeScore(bytes: Buffer): Score & { fingerprint: string } {
  if (bytes.length > MAX_SCORE) {
    throw new CueError('limit', 'score exceeds byte limit');
  }
  const envelope = new Cursor(bytes);
  if (!envelope.take(4).equals(magic)) {
    throw new CueError('invalid', 'unknown score identifier', 0);
  }
  if (envelope.u8() !== 1 || envelope.u8() !== 0) {
    throw new CueError('invalid', 'unsupported format version or flags', 4);
  }
  const length = envelope.u32();
  if (length + 32 !== envelope.remaining) {
    throw new CueError('invalid', 'score body length does not match bytes', 6);
  }
  const cursor = envelope.sub(length);
  const fingerprint = hash(bytes.subarray(0, -32));
  if (!timingSafeEqual(fingerprint, envelope.take(32))) {
    throw new CueError('invalid', 'score checksum mismatch', envelope.position - 32);
  }
  envelope.end();
  const edition = cursor.id('venue edition');
  const title = cursor.id('score id');
  const producer = cursor.id('creative group');
  const palette = readPalette(cursor);
  const count = natural(cursor.u8(), 'track count', MAX_TRACKS, 1);
  const tracks: Track[] = [];
  const labels = new Set<string>();
  let events = 0;
  for (let index = 0; index < count; index += 1) {
    const size = cursor.u16();
    const track = readTrack(cursor.sub(size), palette);
    if (labels.has(track.label)) {
      throw new CueError('invalid', 'duplicate track label');
    }
    labels.add(track.label);
    events += track.runs.length;
    if (events > MAX_EVENTS) {
      throw new CueError('limit', 'score contains too many changes');
    }
    tracks.push(track);
  }
  cursor.end();
  return { edition, title, producer, palette, tracks, fingerprint: fingerprint.toString('hex') };
}
