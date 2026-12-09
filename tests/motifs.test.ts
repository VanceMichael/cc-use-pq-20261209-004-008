import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Encoder, hash, CueError } from '../src/file/octets.js';
import {
  decodeScore,
  encodeScore,
  packEntries,
  MAX_EXPANDED,
  MAX_SCORE,
  MAX_TICK,
  type Entry,
  type RGB,
  type Score,
} from '../src/file/score.js';
import { extractWindow } from '../src/file/window.js';
import { motifOccurrences, summarizeMotifs } from '../src/rehearsal/motifs.js';
import { rehearse, rehearseDetailed } from '../src/rehearsal/report.js';
import { motifPacket, motifVenue, parade, syntheticPack, syntheticVenue, SYNTHETIC_REFERENCES } from '../examples/motifs.js';
import { packet } from '../examples/scenes.js';

interface RawMotif {
  name: string;
  count: number;
  packed: Buffer;
}

interface RawTrack {
  fixture: string;
  label: string;
  start: number;
  mode: number;
  count: number;
  packed: Buffer;
}

function frameV2(body: Buffer): Buffer {
  const frame = new Encoder();
  frame.put(Buffer.from('LQSC'));
  frame.u8(2);
  frame.u8(0);
  frame.u32(body.length);
  frame.put(body);
  const content = frame.build();
  return Buffer.concat([content, hash(content)]);
}

function packV2(motifs: RawMotif[], tracks: RawTrack[], palette: RGB[] = [[255, 0, 0]]): Buffer {
  const body = new Encoder();
  body.id('walk-v2', 'venue edition');
  body.id('test', 'score id');
  body.id('paper', 'creative group');
  body.u8(palette.length);
  for (const rgb of palette) {
    body.u8(rgb[0]);
    body.u8(rgb[1]);
    body.u8(rgb[2]);
  }
  body.u16(motifs.length);
  for (const motif of motifs) {
    body.id(motif.name, 'motif name');
    body.u16(motif.count);
    body.u16(motif.packed.length);
    body.put(motif.packed);
  }
  body.u8(tracks.length);
  for (const track of tracks) {
    const inner = new Encoder();
    inner.id(track.fixture, 'fixture');
    inner.id(track.label, 'track label');
    inner.u24(track.start);
    inner.u8(track.mode);
    inner.u24(track.count);
    inner.put(track.packed);
    const compiled = inner.build();
    body.u32(compiled.length);
    body.put(compiled);
  }
  return frameV2(body.build());
}

function rawMotif(name: string, entries: Entry[]): RawMotif {
  return { name, count: entries.length, packed: packEntries(entries) };
}

function rawTrack(label: string, entries: Entry[], fixture = 'arch', start = 0, mode = 1): RawTrack {
  return { fixture, label, start, mode, count: entries.length, packed: packEntries(entries) };
}

test('motif packs round-trip through the envelope with references intact', () => {
  const bytes = motifPacket();
  assert.equal(bytes.readUInt8(4), 2);
  const decoded = decodeScore(bytes);
  assert.equal(decoded.motifs?.length, 3);
  assert.equal(decoded.motifs?.[1].runs, 4);
  assert.equal(decoded.motifs?.[1].ticks, 12);
  assert.deepEqual(decoded.tracks[0].runs, [
    { duration: 4, colour: 0, level: 63 },
    { duration: 4, colour: 0, level: 0 },
    { duration: 2, colour: 1, level: 63 },
    { duration: 4, colour: 0, level: 63 },
    { duration: 4, colour: 0, level: 0 },
    { duration: 2, colour: 2, level: 63 },
    { duration: 4, colour: 3, level: 40 },
  ]);
  assert.deepEqual(decoded.tracks[2].runs, [
    { duration: 2, colour: 1, level: 63 },
    { duration: 4, colour: 0, level: 63 },
    { duration: 4, colour: 0, level: 0 },
  ]);
  assert.deepEqual(encodeScore(decoded), bytes);
});

test('directly encoded scores stay readable and carry no program', () => {
  const decoded = decodeScore(packet());
  assert.equal(decoded.motifs, undefined);
  assert.ok(decoded.tracks.every(track => track.program === undefined));
  assert.equal(decodeScore(packet()).tracks[0].runs.length, 3);
});

test('the same motif at two positions is reported with its simultaneous window', () => {
  const { report, tracks } = rehearseDetailed(motifVenue, [motifPacket()]);
  assert.equal(report.outcome, 'attention');
  const summaries = summarizeMotifs(report, tracks);
  assert.deepEqual(summaries.map(row => row.motif), ['paper/parade/blink', 'paper/parade/glow', 'paper/parade/wave']);
  const [blink, glow, wave] = summaries;
  assert.equal(blink.occurrences, 2);
  assert.deepEqual(blink.positions, ['arch', 'rail']);
  assert.deepEqual(blink.simultaneous, [{ start: 4, end: 8, positions: ['arch', 'rail'] }]);
  assert.equal(blink.noticeTicks, 0);
  assert.equal(wave.occurrences, 2);
  assert.deepEqual(wave.zones, ['bridge', 'plaza']);
  assert.deepEqual(wave.simultaneous, [{ start: 8, end: 18, positions: ['arch', 'tree'] }]);
  assert.equal(wave.noticeTicks, 2);
  assert.equal(glow.occurrences, 1);
  assert.equal(glow.noticeTicks, 4);
  assert.deepEqual(glow.simultaneous, []);
});

test('each occurrence keeps its own span and warning impact', () => {
  const { report, tracks } = rehearseDetailed(motifVenue, [motifPacket()]);
  const view = motifOccurrences(report, tracks, 'paper/parade/wave', { from: 0, to: 24 });
  assert.deepEqual(view.window, { from: 0, to: 24 });
  assert.deepEqual(view.occurrences.map(row => [row.fixture, row.start, row.end, row.noticeTicks]), [
    ['arch', 8, 20, 0],
    ['tree', 8, 18, 2],
  ]);
  const clipped = motifOccurrences(report, tracks, 'paper/parade/blink', { from: 5, to: 6 });
  assert.equal(clipped.occurrences.length, 2);
  assert.deepEqual(clipped.occurrences.map(row => [row.start, row.end]), [[0, 8], [4, 12]]);
  assert.throws(() => motifOccurrences(report, tracks, 'paper/parade/nope', { from: 0, to: 24 }), /unknown motif/);
  assert.throws(() => motifOccurrences(report, tracks, 'wave', { from: 0, to: 24 }), /producer\/title\/motif/);
  assert.throws(() => motifOccurrences(report, tracks, 'paper/parade/wave', { from: 9, to: 9 }), /occurrence end/);
});

test('a reference to a missing entry fails the whole packet even at the end', () => {
  const bytes = packV2(
    [rawMotif('blink', [{ duration: 4, colour: 0, level: 63 }])],
    [
      rawTrack('first', [{ duration: 2, colour: 0, level: 10 }]),
      rawTrack('last', [{ duration: 2, colour: 0, level: 10 }, { ref: 3, offset: 0, length: 1 }]),
    ],
  );
  assert.throws(() => decodeScore(bytes), (error: unknown) =>
    error instanceof CueError && error.kind === 'missing' && /unknown motif/.test(error.message));
  assert.throws(() => rehearse(motifVenue, [motifPacket(), bytes]), /unknown motif/);
  assert.equal(rehearse(motifVenue, [motifPacket()]).outcome, 'attention');
});

test('segments outside a motif are rejected as out of bounds', () => {
  const bytes = packV2(
    [rawMotif('blink', [{ duration: 4, colour: 0, level: 63 }, { duration: 4, colour: 0, level: 0 }])],
    [rawTrack('main', [{ ref: 0, offset: 1, length: 2 }])],
  );
  assert.throws(() => decodeScore(bytes), (error: unknown) =>
    error instanceof CueError && error.kind === 'invalid' && /outside/.test(error.message));
  const nested = packV2(
    [
      rawMotif('blink', [{ duration: 4, colour: 0, level: 63 }]),
      rawMotif('wave', [{ ref: 0, offset: 0, length: 2 }]),
    ],
    [rawTrack('main', [{ ref: 1, offset: 0, length: 1 }])],
  );
  assert.throws(() => decodeScore(nested), /outside/);
});

test('reference cycles between motifs are bounded errors', () => {
  const score: Score = {
    edition: 'walk-v2',
    title: 'looped',
    producer: 'paper',
    palette: [[255, 0, 0]],
    motifs: [
      { name: 'alpha', packed: packEntries([{ ref: 1, offset: 0, length: 1 }]), count: 1, runs: 0, ticks: 0 },
      { name: 'beta', packed: packEntries([{ ref: 0, offset: 0, length: 1 }]), count: 1, runs: 0, ticks: 0 },
    ],
    tracks: [],
  };
  score.tracks = [{ fixture: 'arch', label: 'main', start: 0, mode: 'add', runs: [], program: { entries: packEntries([{ ref: 0, offset: 0, length: 1 }]), count: 1 } }];
  assert.throws(() => encodeScore(score), (error: unknown) =>
    error instanceof CueError && error.kind === 'invalid' && /cycle/.test(error.message));
  const bytes = packV2(
    [rawMotif('alpha', [{ ref: 1, offset: 0, length: 1 }]), rawMotif('beta', [{ ref: 0, offset: 0, length: 1 }])],
    [rawTrack('main', [{ ref: 0, offset: 0, length: 1 }])],
  );
  assert.throws(() => decodeScore(bytes), /cycle/);
  const self = packV2(
    [rawMotif('alpha', [{ ref: 0, offset: 0, length: 1 }])],
    [rawTrack('main', [{ duration: 1, colour: 0, level: 1 }])],
  );
  assert.throws(() => decodeScore(self), /cycle/);
});

test('malformed nested bit fields stay bounded errors', () => {
  const truncated = packV2(
    [{ name: 'blink', count: 2, packed: Buffer.of(0b10101010) }],
    [rawTrack('main', [{ duration: 1, colour: 0, level: 1 }])],
  );
  assert.throws(() => decodeScore(truncated), /truncated/);
  const padded = packEntries([{ duration: 4, colour: 0, level: 63 }]);
  padded[padded.length - 1] |= 1;
  const surplus = packV2(
    [{ name: 'blink', count: 1, packed: padded }],
    [rawTrack('main', [{ duration: 1, colour: 0, level: 1 }])],
  );
  assert.throws(() => decodeScore(surplus), /padding/);
  const trackBits = packEntries([{ duration: 4, colour: 0, level: 63 }]);
  const shortTrack = packV2(
    [rawMotif('blink', [{ duration: 4, colour: 0, level: 63 }])],
    [{ fixture: 'arch', label: 'main', start: 0, mode: 1, count: 2, packed: trackBits }],
  );
  assert.throws(() => decodeScore(shortTrack), /truncated/);
});

test('nesting deeper than the published depth is a bounded limit error', () => {
  const motifs = [];
  for (let index = 0; index < 25; index += 1) {
    motifs.push(index === 24
      ? rawMotif(`m${index}`, [{ duration: 1, colour: 0, level: 1 }])
      : rawMotif(`m${index}`, [{ ref: index + 1, offset: 0, length: 1 }]));
  }
  const bytes = packV2(motifs, [rawTrack('main', [{ ref: 0, offset: 0, length: 1 }])]);
  assert.throws(() => decodeScore(bytes), (error: unknown) =>
    error instanceof CueError && error.kind === 'limit' && /depth/.test(error.message));
});

test('work beyond the published limit is a bounded limit error', () => {
  const motifs = [rawMotif('pair', [
    { duration: 1, colour: 0, level: 10 },
    { duration: 1, colour: 0, level: 10 },
  ])];
  const tracks: RawTrack[] = [];
  for (let index = 0; index < 64; index += 1) {
    const entries: Entry[] = [];
    for (let count = 0; count < 8001; count += 1) {
      entries.push({ ref: 0, offset: 0, length: 2 });
    }
    tracks.push(rawTrack(`t${index}`, entries, `lamp-${index % 8}`));
  }
  const over = packV2(motifs, tracks);
  assert.throws(() => decodeScore(over), (error: unknown) =>
    error instanceof CueError && error.kind === 'limit' && /work limit/.test(error.message));
  const under = packV2(motifs, tracks.slice(0, 62));
  const decoded = decodeScore(under);
  assert.equal(decoded.tracks.length, 62);
  assert.ok(62 * 8001 * 2 <= MAX_EXPANDED);
});

test('duplicate references are neither deduplicated nor merged in time', () => {
  const bytes = packV2(
    [rawMotif('blink', [{ duration: 4, colour: 0, level: 63 }])],
    [
      rawTrack('one', [{ ref: 0, offset: 0, length: 1 }, { ref: 0, offset: 0, length: 1 }], 'arch', 0, 1),
      rawTrack('two', [{ ref: 0, offset: 0, length: 1 }], 'steps', 2, 1),
    ],
  );
  const { report, tracks } = rehearseDetailed(motifVenue, [bytes]);
  const [summary] = summarizeMotifs(report, tracks);
  assert.equal(summary.occurrences, 3);
  assert.deepEqual(summary.simultaneous, [{ start: 2, end: 6, positions: ['arch', 'steps'] }]);
  const view = motifOccurrences(report, tracks, 'paper/test/blink', { from: 0, to: MAX_TICK });
  assert.deepEqual(view.occurrences.map(row => [row.track, row.start, row.end]), [
    ['paper/test/one', 0, 4],
    ['paper/test/two', 2, 6],
    ['paper/test/one', 4, 8],
  ]);
  const arch = report.lamps.find(row => row.id === 'arch' && row.start === 0);
  assert.deepEqual(arch?.tracks, ['paper/test/one']);
});

test('extract from a motif pack yields a directly encoded clip', () => {
  const result = extractWindow(motifPacket(), { start: 8, end: 14 }, 'clip', ['main']);
  const cropped = decodeScore(result.packet);
  assert.equal(cropped.motifs, undefined);
  assert.ok(cropped.tracks.every(track => track.program === undefined));
  assert.deepEqual(cropped.tracks[0].runs, [
    { duration: 2, colour: 1, level: 63 },
    { duration: 4, colour: 0, level: 63 },
  ]);
  assert.deepEqual(result.sources, [{ track: 'main', originalStart: 8, originalEnd: 14, extractedTicks: 6 }]);
});

test('an 8 MiB pack with over half a million references stays inside the memory budget', () => {
  const pack = syntheticPack();
  assert.ok(pack.length <= 8 * 1024 * 1024, `pack uses ${pack.length} bytes`);
  const venue = syntheticVenue();
  const warmup = rehearse(venue, [syntheticPack(1600)]);
  assert.equal(warmup.outcome, 'clear');
  const before = process.memoryUsage().rss;
  const { report, tracks } = rehearseDetailed(venue, [pack]);
  const summaries = summarizeMotifs(report, tracks);
  const growth = process.memoryUsage().rss - before;
  assert.ok(growth <= 72 * 1024 * 1024, `resident memory grew by ${growth} bytes`);
  assert.equal(report.outcome, 'clear');
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].occurrences, SYNTHETIC_REFERENCES);
  assert.ok(SYNTHETIC_REFERENCES >= 500_000);
  assert.equal(summaries[0].positions.length, 8);
  assert.deepEqual(summaries[0].simultaneous.map(row => [row.start, row.end]), [[0, MAX_TICK]]);
  assert.ok(MAX_SCORE >= 8 * 1024 * 1024);
});

async function work(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'lantern-motif-'));
  t.after(async () => rm(home, { recursive: true, force: true }));
  const room = join(home, 'venue.json');
  await writeFile(room, JSON.stringify(motifVenue));
  const pack = join(home, 'parade.cue');
  await writeFile(pack, motifPacket());
  return { home, room, pack };
}

function request(...args: string[]) {
  const result = spawnSync(process.execPath, ['dist/src/main.js', ...args], { encoding: 'utf8', timeout: 4000 });
  if (result.error) {
    throw result.error;
  }
  const text = result.status === 1 ? result.stderr : result.stdout;
  return { status: result.status, body: JSON.parse(text) };
}

test('CLI lists motif summaries and per-occurrence warning impact', async t => {
  const { room, pack } = await work(t);
  const motifs = request('motifs', room, pack);
  assert.equal(motifs.status, 0);
  const wave = motifs.body.motifs.find((row: { motif: string }) => row.motif === 'paper/parade/wave');
  assert.equal(wave.occurrences, 2);
  assert.deepEqual(wave.simultaneous, [{ start: 8, end: 18, positions: ['arch', 'tree'] }]);
  const occurrences = request('occurrences', room, 'paper/parade/wave', '0', '24', pack);
  assert.equal(occurrences.status, 0);
  assert.deepEqual(occurrences.body.occurrences.map((row: { fixture: string }) => row.fixture), ['arch', 'tree']);
  assert.equal(occurrences.body.occurrences[1].noticeTicks, 2);
  const missing = request('occurrences', room, 'paper/parade/none', '0', '24', pack);
  assert.equal(missing.status, 1);
  assert.match(missing.body.error, /unknown motif/);
});

test('CLI packs scripts with patterns and rejects unknown references', async t => {
  const { home, room } = await work(t);
  const script = join(home, 'authored.json');
  const wire = join(home, 'authored.cue');
  await writeFile(script, JSON.stringify({
    edition: 'walk-v2',
    title: 'authored',
    producer: 'paper',
    palette: { gold: '#FFE120', dim: '#100200' },
    patterns: {
      sweep: [{ ticks: 3, colour: 'gold', level: 40 }, { ref: 'rest', offset: 0, length: 1 }],
      rest: [{ ticks: 2, colour: 'dim', level: 5 }],
    },
    tracks: [
      { fixture: 'arch', label: 'front', start: 0, mode: 'add', segments: [{ ref: 'sweep', offset: 0, length: 2 }] },
      { fixture: 'steps', label: 'back', start: 1, mode: 'add', segments: [{ ref: 'sweep', offset: 1, length: 1 }] },
    ],
  }));
  const packed = request('pack', script, wire);
  assert.equal(packed.status, 0);
  const inspected = request('inspect', wire);
  assert.equal(inspected.status, 0);
  assert.equal(inspected.body.motifs.length, 2);
  const motifs = request('motifs', room, wire);
  assert.equal(motifs.status, 0);
  const sweep = motifs.body.motifs.find((row: { motif: string }) => row.motif === 'paper/authored/sweep');
  assert.equal(sweep.occurrences, 2);
  assert.deepEqual(sweep.simultaneous, [{ start: 1, end: 3, positions: ['arch', 'steps'] }]);
  const broken = join(home, 'broken.json');
  await writeFile(broken, JSON.stringify({
    edition: 'walk-v2',
    title: 'broken',
    producer: 'paper',
    palette: { gold: '#FFE120' },
    patterns: { sweep: [{ ticks: 3, colour: 'gold', level: 40 }] },
    tracks: [{ fixture: 'arch', label: 'front', start: 0, mode: 'add', segments: [{ ref: 'missing', offset: 0, length: 1 }] }],
  }));
  const rejected = request('pack', broken, join(home, 'broken.cue'));
  assert.equal(rejected.status, 1);
  assert.match(rejected.body.error, /unknown motif missing/);
});

test('CLI audit refuses to replace a report when a late reference dangles', async t => {
  const { home, room, pack } = await work(t);
  const report = join(home, 'report.json');
  const audited = request('audit', room, report, pack);
  assert.equal(audited.status, 0);
  assert.equal(audited.body.outcome, 'attention');
  const saved = await readFile(report, 'utf8');
  const dangling = join(home, 'dangling.cue');
  await writeFile(dangling, packV2(
    [rawMotif('blink', [{ duration: 4, colour: 0, level: 63 }])],
    [rawTrack('last', [{ duration: 2, colour: 0, level: 10 }, { ref: 9, offset: 0, length: 1 }])],
  ));
  const rejected = request('audit', room, report, pack, dangling);
  assert.equal(rejected.status, 1);
  assert.match(rejected.body.error, /unknown motif/);
  assert.equal(await readFile(report, 'utf8'), saved);
  const overloaded = join(home, 'overloaded.cue');
  const motifs = [rawMotif('pair', [{ duration: 1, colour: 0, level: 10 }, { duration: 1, colour: 0, level: 10 }])];
  const tracks: RawTrack[] = [];
  for (let index = 0; index < 64; index += 1) {
    const entries: Entry[] = [];
    for (let count = 0; count < 8001; count += 1) {
      entries.push({ ref: 0, offset: 0, length: 2 });
    }
    tracks.push(rawTrack(`t${index}`, entries, `lamp-${index % 8}`));
  }
  await writeFile(overloaded, packV2(motifs, tracks));
  const refused = request('audit', room, report, overloaded);
  assert.equal(refused.status, 1);
  assert.match(refused.body.error, /work limit/);
  assert.equal(await readFile(report, 'utf8'), saved);
});
