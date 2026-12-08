import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { interlude, packet, venue } from '../examples/scenes.js';
import { readAtMost, decodeJson, writeReport } from '../src/file/system.js';
import { decodeScore } from '../src/file/score.js';

async function work(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(),'lantern-test-'));
  t.after(async () => rm(home,{recursive:true,force:true}));
  const room = join(home,'venue.json');
  await writeFile(room,JSON.stringify(venue));
  const first = join(home,'opening.cue');
  await writeFile(first,packet());
  const second = join(home,'weave.cue');
  await writeFile(second,packet(interlude));
  return { home,room,first,second };
}

function request(...args:string[]) {
  const result = spawnSync(process.execPath,['dist/src/main.js',...args],{ encoding:'utf8',timeout:4000 });
  if (result.error) {
    throw result.error;
  }
  const text = result.status === 1 ? result.stderr : result.stdout;
  return { status:result.status, body:JSON.parse(text) };
}

test('CLI audits a complete file set and leaves the last report intact on malformed input', async t => {
  const { home,room,first,second } = await work(t);
  const report = join(home,'report.json');
  const audited = request('audit',room,report,first,second);
  assert.equal(audited.status,2);
  assert.equal(audited.body.outcome,'blocked');
  const before = await readFile(report,'utf8');
  const saved = JSON.parse(before);
  assert.equal(saved.load[0].peak,225);
  assert.deepEqual(saved.contributions[1].fixtures,['arch','tree']);
  const malformed = join(home,'bad.cue');
  await writeFile(malformed,packet(interlude).subarray(0,-1));
  const rejected = request('audit',room,report,first,malformed);
  assert.equal(rejected.status,1);
  assert.match(rejected.body.error,/body length/);
  assert.equal(await readFile(report,'utf8'),before);
  assert.ok((await readdir(home)).every(name => !name.endsWith('.tmp')));
});

test('CLI covers frame, compare and clipped evidence commands through the normal files', async t => {
  const { room,first,second } = await work(t);
  const preview = request('frame',room,'8','bridge',first,second);
  assert.equal(preview.status,0);
  assert.deepEqual(preview.body.lamps[0].colour,[255,255,0]);
  assert.equal(preview.body.power[0].state,'blocked');
  const comparison = request('compare',room,first,'--',first,second);
  assert.equal(comparison.status,0);
  assert.deepEqual(comparison.body.lamps.map((row:{fixture:string}) => row.fixture),['arch','tree']);
  const evidence = request('evidence',room,'8','12',first,second);
  assert.equal(evidence.status,0);
  assert.equal(evidence.body.load[0].affected,2);
  assert.equal(evidence.body.coverage[0].gaps[0].start,10);
  assert.equal(request('frame',room,'9ms','ALL',first).status,1);
  assert.equal(request('compare',room,first,second,second).status,1);
});

test('CLI packs an editable script before review and extracts a local selection', async t => {
  const { home,room } = await work(t);
  const original = join(home,'authored.json');
  const wire = join(home,'authored.cue');
  const clip = join(home,'clip.cue');
  await writeFile(original,JSON.stringify({
    edition:'walk-v1',title:'authored',producer:'paper',palette:{gold:'#FFE120'},
    tracks:[{fixture:'arch',label:'edge',start:9,mode:'add',
      segments:[{ticks:20,colour:'gold',level:61}]}],
  }));
  const packed = request('pack',original,wire);
  assert.equal(packed.status,0);
  assert.equal(packed.body.bytes,(await readFile(wire)).length);
  const copied = request('extract',wire,clip,'detail','11','13','edge');
  assert.equal(copied.status,0);
  assert.equal(copied.body.sources[0].originalStart,11);
  assert.deepEqual(decodeScore(await readFile(clip)).tracks[0].runs,[{duration:2,colour:0,level:61}]);
  const recorded = request('frame',room,'1','bridge',clip);
  assert.equal(recorded.status,0);
  assert.deepEqual(recorded.body.lamps[0].colour,[247,218,31]);
  assert.equal(request('inspect',clip).body.title,'detail');
});

test('filesystem reading checks real size and preserves original data during a failed replace', async t => {
  const { home,first } = await work(t);
  const original = await readFile(first);
  assert.deepEqual(await readAtMost(first,original.length),original);
  await assert.rejects(readAtMost(first,original.length-1),/permitted size/);
  await assert.rejects(readAtMost(home,1000),/regular file/);
  const directory = join(home,'directory');
  await mkdir(directory);
  await assert.rejects(writeReport(directory,'new'));
  assert.ok((await readdir(home)).every(path => !path.endsWith('.tmp')));
  const destination = join(home,'final.json');
  await writeReport(destination,'{"ok":true}');
  assert.deepEqual(decodeJson(await readAtMost(destination,100)),{ok:true});
  assert.throws(() => decodeJson(Buffer.of(255)),/UTF-8 JSON/);
});
