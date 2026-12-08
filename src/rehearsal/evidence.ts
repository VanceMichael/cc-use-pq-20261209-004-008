import { CueError, natural } from '../file/octets.js';
import { MAX_TICK } from '../file/score.js';
import type { LampView, Rehearsal } from './report.js';
import type { PowerReport, PowerSlice } from './load.js';

export interface ObservationWindow {
  from: number;
  to: number;
}

interface ActiveBranch {
  circuit: string;
  maximum: number;
  peakAt: number | null;
  affected: number;
  blocked: number;
  peakFixtures: string[];
  windows: PowerSlice[];
}

function trimPower(span: PowerSlice, window: ObservationWindow): PowerSlice | undefined {
  const start = Math.max(window.from,span.start);
  const end = Math.min(window.to,span.end);
  return start < end ? { ...span,start,end } : undefined;
}

function hasColour(lamp: LampView): boolean {
  return lamp.colour.some(value => value > 0);
}

function relevantAt(lamps: LampView[], circuit: string, tick: number): string[] {
  return lamps.filter(row => row.circuit === circuit && row.start <= tick &&
      tick < row.end && hasColour(row)).map(row => row.id).sort();
}

function summarize(load: PowerReport, lamps: LampView[], window: ObservationWindow): ActiveBranch {
  const windows: PowerSlice[] = [];
  let maximum = 0;
  let peakAt: number | null = null;
  let affected = 0;
  let blocked = 0;
  for (const span of load.spans) {
    const intersection = trimPower(span,window);
    if (!intersection) {
      continue;
    }
    windows.push(intersection);
    if (intersection.amount > maximum) {
      maximum = intersection.amount;
      peakAt = intersection.start;
    }
    if (intersection.state !== 'normal') {
      affected += intersection.end - intersection.start;
    }
    if (intersection.state === 'blocked') {
      blocked += intersection.end - intersection.start;
    }
  }
  return { circuit:load.circuit, maximum, peakAt, affected, blocked, windows,
    peakFixtures:peakAt === null ? [] : relevantAt(lamps,load.circuit,peakAt) };
}

export function isolateEvidence(report: Rehearsal, input: ObservationWindow, requested: string[]) {
  const from = natural(input.from,'evidence start', MAX_TICK - 1);
  const to = natural(input.to,'evidence end', MAX_TICK, from + 1);
  const selection = new Set(requested);
  if (selection.size !== requested.length || requested.some(x => !report.load.some(row => row.circuit === x))) {
    throw new CueError('invalid','circuit selection includes duplicate or unknown circuits');
  }
  const branch = report.load.filter(row => !selection.size || selection.has(row.circuit));
  const branchIds = new Set(branch.map(row => row.circuit));
  const lamps = report.lamps.filter(row => branchIds.has(row.circuit) && row.start < to && row.end > from)
    .map(row => ({ ...row,start:Math.max(row.start,from),end:Math.min(row.end,to) }));
  const load = branch.map(row => summarize(row,lamps,{from,to}));
  const affected = load.flatMap(row => row.windows.filter(span => span.state !== 'normal' && span.amount > 0)
    .flatMap(span => lamps.filter(lamp => lamp.circuit === row.circuit && lamp.start < span.end &&
      span.start < lamp.end && hasColour(lamp)).flatMap(lamp => lamp.tracks)));
  return {
    edition: report.edition,
    fingerprint: report.fingerprint,
    window:{ from,to },
    load,
    lamps,
    trackSources:[...new Set(affected)].sort(),
  };
}
