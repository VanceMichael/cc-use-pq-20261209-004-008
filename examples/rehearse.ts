import assert from 'node:assert/strict';
import { compareRehearsals } from '../src/rehearsal/difference.js';
import { isolateEvidence } from '../src/rehearsal/evidence.js';
import { summarizeMotifs } from '../src/rehearsal/motifs.js';
import { rehearse, rehearseDetailed, viewAt } from '../src/rehearsal/report.js';
import { motifPacket, motifVenue } from './motifs.js';
import { interlude, packet, venue } from './scenes.js';

const first = packet();
const second = packet(interlude);
const before = rehearse(venue,[first]);
assert.equal(before.outcome,'blocked');
assert.equal(before.load.find(row => row.circuit === 'north')?.peak,150);
assert.throws(() => rehearse(venue,[first,second.subarray(0,-3)]),/length/);
const after = rehearse(venue,[first,second]);
assert.deepEqual(viewAt(after,8,'bridge').lamps[0].colour,[255,255,0]);
assert.equal(after.load.find(row => row.circuit === 'north')?.peak,225);
const difference = compareRehearsals(before,after);
assert.ok(difference.lamps.some(row => row.fixture === 'arch' && row.start === 7 && row.end === 10));
const evidence = isolateEvidence(after,{ from:7,to:10 },['north']);
assert.deepEqual(evidence.load[0].peakFixtures,['arch','rail']);
assert.equal(evidence.load[0].blocked,3);
const motifRun = rehearseDetailed(motifVenue,[motifPacket()]);
const motifs = summarizeMotifs(motifRun.report,motifRun.tracks);
const wave = motifs.find(row => row.motif === 'paper/parade/wave');
assert.equal(wave?.occurrences,2);
assert.deepEqual(wave?.simultaneous,[{ start:8,end:18,positions:['arch','tree'] }]);
assert.equal(wave?.noticeTicks,2);
console.log(JSON.stringify({ outcome:after.outcome, peak:evidence.load[0].maximum,
  peakFixtures:evidence.load[0].peakFixtures, diff:difference.lamps.length,
  motifs:motifs.map(row => ({ motif:row.motif, occurrences:row.occurrences, simultaneous:row.simultaneous })) }));
