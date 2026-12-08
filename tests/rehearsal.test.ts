import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interlude, opening, packet, venue } from '../examples/scenes.js';
import { decodeScore } from '../src/file/score.js';
import { admit, parseVenue } from '../src/fixture/venue.js';
import { rehearse, summarizeZones, viewAt } from '../src/rehearsal/report.js';
import { compose } from '../src/timeline/compose.js';
import { compareRehearsals } from '../src/rehearsal/difference.js';
import { isolateEvidence } from '../src/rehearsal/evidence.js';
import { inspectCoverage } from '../src/rehearsal/coverage.js';
import { summarizeContributions } from '../src/rehearsal/contributors.js';

test('catalogue normalizes order and tightly checks fixture circuit links', () => {
  const value = parseVenue(venue);
  assert.deepEqual(value.fixtures.map(row => row.id), ['arch','rail','steps','tree']);
  assert.deepEqual(value.circuits.map(row => row.id), ['north','square']);
  const altered = structuredClone(venue);
  altered.fixtures[0].circuit = 'unknown';
  assert.throws(() => parseVenue(altered),/unknown circuit/);
  altered.fixtures[0].circuit = 'north';
  altered.circuits[0].soft = 141;
  assert.throws(() => parseVenue(altered),/hard budget/);
  altered.circuits[0].soft = 100;
  altered.fixtures[0].channels = [0,0,0];
  assert.throws(() => parseVenue(altered),/rated channel/);
  assert.equal(parseVenue(venue).edition,'walk-v1');
});

test('catalogue rejects duplicate identities, duplicate grants, and invalid ratings', () => {
  const revised = structuredClone(venue);
  revised.circuits.push(revised.circuits[0]);
  assert.throws(() => parseVenue(revised),/duplicate circuit north/);
  revised.circuits.pop();
  revised.fixtures.push(revised.fixtures[0]);
  assert.throws(() => parseVenue(revised),/duplicate fixture arch/);
  revised.fixtures.pop();
  revised.fixtures[0].groups.push('paper');
  assert.throws(() => parseVenue(revised),/repeats an allowed group/);
  revised.fixtures[0].groups.pop();
  revised.fixtures[1].channels[1] = -1;
  assert.throws(() => parseVenue(revised),/channel rating/);
});

test('admission distinguishes venue edition, group grants and fixed device blend mode', () => {
  const old = { ...opening,edition:'walk-v0' };
  assert.throws(() => rehearse(venue,[packet(old)]),/prepared for venue walk-v0/);
  const stray = structuredClone(interlude);
  stray.tracks[0].fixture = 'missing';
  assert.throws(() => rehearse(venue,[packet(stray)]),/unknown fixture missing/);
  stray.tracks[0].fixture = 'rail';
  assert.throws(() => rehearse(venue,[packet(stray)]),/cannot use fixture rail/);
  const own = structuredClone(opening);
  own.tracks[1].mode = 'add';
  assert.throws(() => rehearse(venue,[packet(own)]),/does not allow additive/);
  assert.equal(rehearse(venue,[packet()]).edition,'walk-v1');
});

test('exact retransmissions cannot multiply the effect of a score or change fingerprint', () => {
  const main = packet();
  const other = packet(interlude);
  const once = rehearse(venue,[main,other]);
  const again = rehearse(venue,[other,main,other,main]);
  assert.deepEqual(again,once);
  const tampered = structuredClone(opening);
  tampered.tracks[0].runs[0].level = 20;
  assert.throws(() => rehearse(venue,[main,packet(tampered)]),/two packets claim score/);
  const different = structuredClone(venue);
  different.circuits[0].soft = 99;
  assert.notEqual(rehearse(different,[main,other]).fingerprint,once.fingerprint);
});

test('interval boundaries process ending and starting tracks as one event', () => {
  const pieces = structuredClone(opening);
  pieces.tracks = [
    { fixture:'rail',label:'early',start:0,mode:'exclusive',
      runs:[{ duration:6,colour:0,level:63 }] },
    { fixture:'rail',label:'late',start:6,mode:'exclusive',
      runs:[{ duration:6,colour:1,level:63 }] },
  ];
  const report = rehearse(venue,[packet(pieces)]);
  assert.deepEqual(viewAt(report,5,'bridge').lamps[1].colour,[255,0,0]);
  assert.deepEqual(viewAt(report,6,'bridge').lamps[1].colour,[0,255,0]);
  assert.deepEqual(viewAt(report,12,'bridge').lamps[1].tracks,[]);
  pieces.tracks[1].start = 5;
  assert.throws(() => rehearse(venue,[packet(pieces)]),/exclusive overlap on rail at tick 5/);
});

test('exclusive blocking catches even a black scheduled track', () => {
  const old = structuredClone(opening);
  old.tracks[0].mode = 'exclusive';
  old.tracks[0].runs[0].level = 0;
  assert.throws(() => rehearse(venue,[packet(old),packet(interlude)]),/exclusive overlap on arch at tick 7/);
  const without = rehearse(venue,[packet(old)]);
  const view = viewAt(without,8,'bridge');
  assert.deepEqual(view.lamps[0].colour,[0,0,0]);
  assert.equal(view.lamps[0].tracks.length,1);
  assert.equal(view.power[0].amount,60);
});

test('compositor saturates colour before converting it to load', () => {
  const alt = structuredClone(interlude);
  alt.palette[1] = [220,0,0];
  const rehearsed = rehearse(venue,[packet(),packet(alt)]);
  assert.deepEqual(viewAt(rehearsed,9,'bridge').lamps[0].colour,[255,0,0]);
  const branch = rehearsed.load[0];
  assert.equal(branch.peak,150);
  assert.equal(branch.blockedDuration,5);
  assert.equal(branch.peakTick,5);
});

test('load uses the union of events and classifies strict limits separately', () => {
  const values = structuredClone(venue);
  values.circuits[0].soft = 135;
  values.circuits[0].hard = 150;
  const result = rehearse(values,[packet(),packet(interlude)]);
  const north = result.load.find(row => row.circuit === 'north');
  assert.ok(north);
  assert.equal(north.peak,225);
  assert.equal(north.peakTick,7);
  assert.deepEqual(north.spans.map(x => [x.start,x.end,x.state]), [
    [0,5,'normal'],[5,7,'notice'],[7,10,'blocked'],[10,15,'normal'],[15,20,'notice'],
  ]);
  assert.equal(north.noticeDuration,7);
  assert.equal(north.blockedDuration,3);
  assert.equal(result.outcome,'blocked');
});

test('compound reports combine overlapping windows instead of double counting', () => {
  const result = rehearse(venue,[packet(),packet(interlude)]);
  assert.deepEqual(summarizeZones(result),[
    { zone:'bridge',usedTicks:20,litTicks:20,fixtures:2,usableFixtures:2 },
    { zone:'plaza',usedTicks:10,litTicks:10,fixtures:2,usableFixtures:1 },
  ]);
  const groups = summarizeContributions(result);
  assert.equal(groups[0].score,'paper/opening');
  assert.equal(groups[0].sharedTicks,3);
  assert.equal(groups[0].darkTicks,5);
  assert.deepEqual(groups[1].fixtures,['arch','tree']);
  assert.equal(groups[1].exclusiveTicks,10);
});

test('coverage preserves scheduled black versus a fixture with no score', () => {
  const report = rehearse(venue,[packet()]);
  const [bridge,plaza] = inspectCoverage(report,7,17);
  assert.equal(bridge.entirelyDark,0);
  assert.deepEqual(bridge.gaps,[{start:10,end:15,inactive:['arch'],scheduled:['arch']}]);
  assert.equal(plaza.entirelyDark,10);
  assert.deepEqual(plaza.gaps,[{start:7,end:17,inactive:['steps','tree'],scheduled:[]}]);
  assert.throws(() => inspectCoverage(report,17,7),/coverage end/);
});

test('bounded evidence reports first peak within a clipped window and its participants', () => {
  const report = rehearse(venue,[packet(),packet(interlude)]);
  const proof = isolateEvidence(report,{from:8,to:12},['north']);
  assert.equal(proof.fingerprint,report.fingerprint);
  assert.deepEqual(proof.window,{from:8,to:12});
  assert.equal(proof.load.length,1);
  assert.equal(proof.load[0].peakAt,8);
  assert.equal(proof.load[0].maximum,225);
  assert.equal(proof.load[0].blocked,2);
  assert.deepEqual(proof.load[0].peakFixtures,['arch','rail']);
  assert.deepEqual(proof.trackSources,['paper/opening/edge','paper/opening/glow','thread/weave/accents']);
  assert.throws(() => isolateEvidence(report,{from:8,to:12},['none']),/unknown circuits/);
});

test('comparisons identify half-open lighting changes and distinguish them from branch changes', () => {
  const first = rehearse(venue,[packet()]);
  const second = rehearse(venue,[packet(),packet(interlude)]);
  const delta = compareRehearsals(first,second);
  assert.deepEqual(delta.source,{before:first.fingerprint,after:second.fingerprint});
  assert.deepEqual(delta.lamps.map(row => [row.fixture,row.start,row.end]),[['arch',7,10],['tree',10,20]]);
  assert.deepEqual(delta.branches.map(row => [row.circuit,row.start,row.end]),[['north',7,10],['square',10,20]]);
  assert.deepEqual(delta.lamps[0].before,[255,0,0]);
  assert.deepEqual(delta.lamps[0].after,[255,255,0]);
  assert.equal(delta.branches[0].after.amount,225);
  assert.deepEqual(compareRehearsals(first,first).lamps,[]);
});

test('comparisons check both version and circuit rules before combining two reports', () => {
  const first = rehearse(venue,[packet()]);
  const alternate = structuredClone(venue);
  alternate.fixtures[0].zone = 'elsewhere';
  assert.throws(() => compareRehearsals(first,rehearse(alternate,[packet()])),/placement/);
  alternate.fixtures[0].zone = 'bridge';
  alternate.circuits[0].soft = 97;
  assert.throws(() => compareRehearsals(first,rehearse(alternate,[packet()])),/budgets differ/);
  const second = rehearse(venue,[packet(interlude)]);
  const changes = compareRehearsals(first,second);
  assert.equal(changes.lamps[0].afterTracks.length,0);
  assert.equal(changes.lamps.find(row => row.fixture === 'tree')?.beforeTracks.length,0);
});

test('preview enforces available zones and displays dark fixtures after the last slice', () => {
  const composed = compose(admit(parseVenue(venue),[decodeScore(packet())]));
  assert.equal(composed.at(-1)?.end,20);
  const report = rehearse(venue,[packet()]);
  assert.throws(() => viewAt(report,-1),/preview tick/);
  assert.throws(() => viewAt(report,10,'missing'),/does not occur/);
  const after = viewAt(report,20);
  assert.equal(after.lamps.length,4);
  assert.ok(after.lamps.every(row => !row.tracks.length));
  assert.ok(after.power.every(row => row.amount === 0 && row.state === 'normal'));
});

test('revealing the steps preview distinguishes complete dry-run changes and borrowed dark material', () => {
  const staged = structuredClone(interlude);
  staged.tracks[1].fixture = 'steps';
  staged.tracks[1].runs = [
    { duration:3,colour:1,level:61 },
    { duration:3,colour:2,level:0 },
    { duration:4,colour:0,level:63 },
  ];
  const mixed = rehearse(venue,[packet(),packet(staged)]);
  const frame = viewAt(mixed,15,'plaza');
  assert.equal(frame.lamps[0].fixture,'steps');
  assert.deepEqual(frame.lamps[0].colour,[0,0,0]);
  assert.deepEqual(frame.lamps[0].tracks,['thread/weave/branches']);
  const affected = inspectCoverage(mixed,12,16).find(row => row.zone === 'plaza');
  assert.ok(affected);
  assert.deepEqual(affected.gaps,[
    {start:12,end:13,inactive:['tree'],scheduled:[]},
    {start:13,end:16,inactive:['steps','tree'],scheduled:['steps']},
  ]);
  const window = isolateEvidence(mixed,{from:12,to:16},['square']);
  assert.equal(window.load[0].peakAt,12);
  assert.deepEqual(window.load[0].peakFixtures,['steps']);
  assert.equal(window.load[0].windows[0].end,13);
});

test('dark zones keep their register while a bad alternative cannot replace valid overlap', () => {
  const report = rehearse(venue,[packet()]);
  assert.ok(summarizeZones(report).some(row => row.zone === 'plaza' && row.litTicks === 0 && row.fixtures === 2));
  const alt = structuredClone(interlude);
  alt.tracks[0].mode = 'exclusive';
  assert.throws(() => rehearse(venue,[packet(),packet(alt)]),/overlap/);
  const check = rehearse(venue,[packet()]);
  assert.deepEqual(check,report);
  const onlyDark = isolateEvidence(report,{from:15,to:19},['square']);
  assert.deepEqual(onlyDark.load[0].windows,[]);
  assert.equal(onlyDark.load[0].peakAt,null);
});
