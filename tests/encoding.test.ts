import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BitEncoder, Bits, CueError, Cursor, Encoder, hash } from '../src/file/octets.js';
import { decodeScore, encodeScore, MAX_SCORE, MAX_TICK, type Score } from '../src/file/score.js';
import { extractWindow } from '../src/file/window.js';
import { packScript } from '../src/file/import.js';
import { opening, packet } from '../examples/scenes.js';

function repair(bytes: Buffer): Buffer {
  const body = bytes.subarray(0,-32);
  return Buffer.concat([body,hash(body)]);
}

const minimal: Score = {
  edition:'walk',title:'a',producer:'b',palette:[[30,7,0]],
  tracks:[{fixture:'c',label:'d',start:5,mode:'add',runs:[{duration:24,colour:0,level:30}]}],
};

test('the packed file keeps original timing, palettes and identity', () => {
  const bytes = packet();
  const {fingerprint,...decoded} = decodeScore(bytes);
  assert.deepEqual(decoded,opening);
  assert.equal(fingerprint,bytes.subarray(-32).toString('hex'));
  assert.deepEqual(encodeScore(decoded),bytes);
  assert.notDeepEqual(encodeScore({ ...decoded, title:'another' }),bytes);
  assert.equal(bytes.readUInt32BE(6), bytes.length - 42);
});

test('every nonempty proper prefix is rejected without a runtime-bounds exception', () => {
  const bytes = packet();
  for (let length = 1; length < bytes.length; length += 1) {
    const sample = bytes.subarray(0,length);
    assert.throws(() => decodeScore(sample), (error: unknown) =>
      error instanceof CueError && error.kind === 'invalid', `length ${length}`);
  }
  assert.throws(() => decodeScore(Buffer.alloc(0)), /truncated/);
  assert.equal(decodeScore(bytes).producer,opening.producer);
});

test('outer flags, declared size and digest take distinct error paths', () => {
  const original = packet();
  const wrong = (offset: number) => {
    const data = Buffer.from(original);
    data[offset] ^= 1;
    return data;
  };
  assert.throws(() => decodeScore(wrong(0)), /identifier/);
  assert.throws(() => decodeScore(wrong(4)), /version/);
  assert.throws(() => decodeScore(wrong(5)), /flags/);
  assert.throws(() => decodeScore(wrong(9)), /body length/);
  assert.throws(() => decodeScore(wrong(10)), /checksum/);
  assert.throws(() => decodeScore(Buffer.concat([original,Buffer.of(0)])), /body length/);
  assert.throws(() => decodeScore(Buffer.alloc(MAX_SCORE + 1)), error =>
    error instanceof CueError && error.kind === 'limit');
});

test('a valid checksum does not authorize bad inner data or surplus bits', () => {
  const data = encodeScore(minimal);
  const copy = Buffer.from(data);
  copy[11] = 0xff;
  assert.throws(() => decodeScore(repair(copy)), /UTF-8/);
  const padding = Buffer.from(data);
  padding[padding.length - 33] ^= 1;
  assert.throws(() => decodeScore(repair(padding)), /padding/);
  const huge = Buffer.from(data);
  huge.writeUInt16BE(0xffff, 24);
  assert.throws(() => decodeScore(repair(huge)), error => error instanceof CueError);
  assert.equal(decodeScore(data).tracks[0].runs[0].duration,24);
});

test('fixed-seed corruptions cannot alter the accepted score', () => {
  const original = packet();
  let seed = 72;
  for (let i = 0; i < 130; i += 1) {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    const changed = Buffer.from(original);
    const index = seed % changed.length;
    changed[index] ^= 1 << ((seed >>> 20) & 7);
    assert.throws(() => decodeScore(changed), error => error instanceof CueError);
  }
  assert.equal(decodeScore(original).title,opening.title);
});

test('bit fields round-trip across byte boundaries and identify short reads', () => {
  const out = new BitEncoder();
  out.write(1023,10);
  out.write(2,4);
  out.write(58,6);
  const bits = new Bits(out.build(),100);
  assert.equal(bits.read(10),1023);
  assert.equal(bits.read(4),2);
  assert.equal(bits.read(6),58);
  bits.end();
  const short = new Bits(Buffer.of(0xff),51);
  assert.throws(() => short.read(10), error => error instanceof CueError && error.offset === 51);
  assert.throws(() => new Bits(Buffer.alloc(1),0).end(),/padding/);
});

test('identifier and integer cursors respect the enclosing field', () => {
  const out = new Encoder();
  out.id('west-2','id');
  out.u8(1);
  out.u16(35);
  out.u24(100_000);
  out.u32(4_294_967_295);
  const source = new Cursor(out.build(),31);
  assert.equal(source.id('id'),'west-2');
  assert.equal(source.position,38);
  const inner = source.sub(6);
  assert.equal(inner.u8(),1);
  assert.equal(inner.u16(),35);
  assert.equal(inner.u24(),100_000);
  inner.end();
  assert.throws(() => inner.u8(),error => error instanceof CueError && error.offset === 44);
  assert.equal(source.u32(),4_294_967_295);
  source.end();
  assert.throws(() => out.u24(16_777_216),/integer range/);
  assert.throws(() => out.id('UPPER','id'),/lower-case/);
});

test('encoder validates run boundaries and independent track identity', () => {
  const track = minimal.tracks[0];
  assert.throws(() => encodeScore({ ...minimal,tracks:[track,track] }),/duplicate track/);
  assert.throws(() => encodeScore({ ...minimal, tracks:[] }),/track count/);
  assert.throws(() => encodeScore({ ...minimal,palette:[] }),/palette count/);
  assert.throws(() => encodeScore({ ...minimal,tracks:[
    { ...track,runs:[{ duration:1,colour:1,level:40 }] },
  ] }),/palette index/);
  assert.throws(() => encodeScore({ ...minimal,tracks:[
    { ...track,start:MAX_TICK - 10 },
  ] }),/horizon/);
  assert.equal(decodeScore(encodeScore({ ...minimal, tracks:[
    { ...track,start:MAX_TICK - 24 },
  ] })).tracks[0].start,MAX_TICK - 24);
});

const script = {
  edition:'walk-v1',
  title:'handdrawn',
  producer:'paper',
  palette:{ warm:'#F02B0C',dark:'#000000' },
  tracks:[{ fixture:'arch',label:'still',start:7,mode:'add',
    segments:[{ ticks:2050,colour:'warm',level:12 },{ ticks:9,colour:'dark',level:0 }] }],
};

test('author scripts expand long spans without changing duration or colour', () => {
  const output = packScript(script);
  const decoded = decodeScore(output);
  assert.deepEqual(decoded.palette,[[0,0,0],[240,43,12]]);
  assert.deepEqual(decoded.tracks[0].runs,[
    { duration:1024,colour:1,level:12 },
    { duration:1024,colour:1,level:12 },
    { duration:2,colour:1,level:12 },
    { duration:9,colour:0,level:0 },
  ]);
  const reordered = { ...script,palette:{ dark:'#000000',warm:'#F02B0C' } };
  assert.deepEqual(packScript(reordered),output);
  assert.equal(decoded.tracks[0].start,7);
});

test('invalid scripts cannot substitute a misspelled field or unregistered colour', () => {
  assert.throws(() => packScript({ ...script, vendor:'manual' }),/unsupported fields/);
  assert.throws(() => packScript({ ...script,palette:{ warm:'#00',dark:'#000000' } }),/RGB notation/);
  const original = script.tracks[0];
  assert.throws(() => packScript({ ...script,tracks:[
    { ...original,segments:[{ ...original.segments[0],colour:'cold' }] },
  ] }),/unknown colour cold/);
  assert.throws(() => packScript({ ...script,tracks:[
    { ...original,segments:[{ ...original.segments[0],ticks:MAX_TICK }] },
  ] }),/maximum rehearsal duration/);
  assert.throws(() => packScript({ ...script,tracks:[{ ...original,mode:'guess' }] }),/mode is unsupported/);
  assert.equal(decodeScore(packScript(script)).title,'handdrawn');
});

test('extract keeps scheduled darkness and offsets clips to their intended window', () => {
  const result = extractWindow(packet(),{ start:2,end:12 },'entrance',['glow','edge']);
  const cropped = decodeScore(result.packet);
  assert.equal(cropped.title,'entrance');
  assert.equal(cropped.tracks[0].start,0);
  assert.equal(cropped.tracks[1].start,3);
  assert.deepEqual(cropped.tracks[0].runs,[
    { duration:8,colour:0,level:63 },
    { duration:2,colour:0,level:0 },
  ]);
  assert.deepEqual(result.sources,[
    { track:'glow',originalStart:2,originalEnd:12,extractedTicks:10 },
    { track:'edge',originalStart:5,originalEnd:12,extractedTicks:7 },
  ]);
  assert.deepEqual(decodeScore(packet()).tracks,opening.tracks);
});

test('extract rejects empty or misidentified requests before emitting a packet', () => {
  const bytes = packet();
  assert.throws(() => extractWindow(bytes,{start:1,end:1},'entrance',[]),/range end/);
  assert.throws(() => extractWindow(bytes,{start:25,end:30},'entrance',[]),/no score/);
  assert.throws(() => extractWindow(bytes,{start:1,end:10},'entrance',['nope']),/missing/);
  assert.throws(() => extractWindow(bytes,{start:1,end:10},'entrance',['edge','edge']),/distinct/);
  assert.throws(() => extractWindow(bytes,{start:1,end:10},opening.title,[]),/new title/);
  const parsed = decodeScore(extractWindow(bytes,{start:1,end:10},'new',['edge']).packet);
  assert.deepEqual(parsed.tracks.map(track => track.label),['edge']);
});
