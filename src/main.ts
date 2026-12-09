import { code, CueError, natural } from './file/octets.js';
import { decodeScore, MAX_SCORE, MAX_TICK } from './file/score.js';
import { extractWindow } from './file/window.js';
import { summarizeContributions } from './rehearsal/contributors.js';
import { inspectCoverage } from './rehearsal/coverage.js';
import { isolateEvidence } from './rehearsal/evidence.js';
import { packScript } from './file/import.js';
import { compareRehearsals } from './rehearsal/difference.js';
import { decodeJson, readAtMost, writeReport } from './file/system.js';
import { motifOccurrences, summarizeMotifs } from './rehearsal/motifs.js';
import { rehearse, rehearseDetailed, scoreCatalogue, summarizeZones, viewAt } from './rehearsal/report.js';

const MAX_VENUE_BYTES = 96 * 1024;
const usage = [
  'npm start -- catalogue VENUE',
  'npm start -- inspect PACK',
  'npm start -- audit VENUE REPORT PACK...',
  'npm start -- frame VENUE TICK ZONE-OR-ALL PACK...',
  'npm start -- pack SCRIPT PACK',
  'npm start -- extract PACK OUT TITLE FROM TO [TRACK...]',
  'npm start -- evidence VENUE FROM TO PACK...',
  'npm start -- compare VENUE BEFORE-PACK... -- AFTER-PACK...',
  'npm start -- motifs VENUE PACK...',
  'npm start -- occurrences VENUE PRODUCER/TITLE/MOTIF FROM TO PACK...',
];

async function packets(paths: string[]): Promise<Buffer[]> {
  natural(paths.length, 'number of score paths', 16, 1);
  const files: Buffer[] = [];
  for (const path of paths) {
    files.push(await readAtMost(path, MAX_SCORE));
  }
  return files;
}

function print(data: unknown): void {
  console.log(JSON.stringify(data,null,2));
}

function readTick(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new CueError('invalid', 'tick must be a nonnegative integer');
  }
  return natural(Number(value),'tick',MAX_TICK);
}

async function main([method, ...args]: string[]): Promise<void> {
  if (!method || method === '--help') {
    console.log(usage.join('\n'));
    return;
  }
  if (method === 'inspect' && args.length === 1) {
    print(decodeScore(await readAtMost(args[0], MAX_SCORE)));
    return;
  }
  if (method === 'catalogue' && args.length === 1) {
    print(scoreCatalogue(decodeJson(await readAtMost(args[0], MAX_VENUE_BYTES))));
    return;
  }
  if (method === 'pack' && args.length === 2) {
    const value = decodeJson(await readAtMost(args[0], MAX_VENUE_BYTES));
    const packet = packScript(value);
    await writeReport(args[1], packet);
    print({ bytes:packet.length, path:args[1] });
    return;
  }
  if (method === 'compare' && args.length >= 4) {
    const gap = args.indexOf('--',1);
    if (gap < 2 || gap === args.length - 1 || args.lastIndexOf('--') !== gap) {
      throw new CueError('invalid','compare needs at least one packet on each side of --');
    }
    const venue = decodeJson(await readAtMost(args[0], MAX_VENUE_BYTES));
    const left = rehearse(venue,await packets(args.slice(1,gap)));
    const right = rehearse(venue,await packets(args.slice(gap + 1)));
    print(compareRehearsals(left,right));
    return;
  }
  if (method === 'extract' && args.length >= 5) {
    const [input, output, title, from, to, ...labels] = args;
    const range = await readAtMost(input,MAX_SCORE);
    const result = extractWindow(range,{ start:readTick(from),end:readTick(to) },title,labels);
    await writeReport(output,result.packet);
    print({ path:output,sources:result.sources });
    return;
  }
  if (method === 'evidence' && args.length >= 4) {
    const [venue, from, to, ...files] = args;
    const input = decodeJson(await readAtMost(venue,MAX_VENUE_BYTES));
    const report = rehearse(input,await packets(files));
    const window = { from:readTick(from),to:readTick(to) };
    const evidence = isolateEvidence(report,window,[]);
    print({ ...evidence,coverage:inspectCoverage(report,window.from,window.to) });
    return;
  }
  if (method === 'audit' && args.length >= 3) {
    const input = decodeJson(await readAtMost(args[0], MAX_VENUE_BYTES));
    const report = rehearse(input, await packets(args.slice(2)));
    const result = { ...report, zones:summarizeZones(report), contributions:summarizeContributions(report) };
    await writeReport(args[1],JSON.stringify(result,null,2) + '\n');
    print({ outcome: report.outcome, fingerprint: report.fingerprint, path: args[1] });
    if (report.outcome === 'blocked') {
      process.exitCode = 2;
    }
    return;
  }
  if (method === 'frame' && args.length >= 4) {
    const input = decodeJson(await readAtMost(args[0], MAX_VENUE_BYTES));
    const tick = readTick(args[1]);
    const zone = args[2] === 'ALL' ? undefined : code(args[2],'preview zone');
    print(viewAt(rehearse(input,await packets(args.slice(3))),tick,zone));
    return;
  }
  if (method === 'motifs' && args.length >= 2) {
    const input = decodeJson(await readAtMost(args[0], MAX_VENUE_BYTES));
    const { report, tracks } = rehearseDetailed(input, await packets(args.slice(1)));
    print({ edition: report.edition, fingerprint: report.fingerprint, motifs: summarizeMotifs(report, tracks) });
    return;
  }
  if (method === 'occurrences' && args.length >= 5) {
    const [venue, name, from, to, ...files] = args;
    const input = decodeJson(await readAtMost(venue, MAX_VENUE_BYTES));
    const { report, tracks } = rehearseDetailed(input, await packets(files));
    print(motifOccurrences(report, tracks, name, { from: readTick(from), to: readTick(to) }));
    return;
  }
  throw new CueError('invalid',usage.join('\n'));
}

void main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof CueError) {
    console.error(JSON.stringify({kind:error.kind,error:error.message,offset:error.offset}));
  } else {
    console.error(JSON.stringify({kind:'io',error:error instanceof Error ? error.message : String(error)}));
  }
  process.exitCode = 1;
});
