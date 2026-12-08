import { CueError } from '../file/octets.js';
import type { RGB } from '../file/score.js';
import type { LampView, Rehearsal } from './report.js';
import type { PowerReport, PowerSlice } from './load.js';

export interface LampDifference {
  fixture: string;
  zone: string;
  start: number;
  end: number;
  before: RGB;
  after: RGB;
  beforeTracks: string[];
  afterTracks: string[];
}

interface BranchReading {
  amount: number;
  state: PowerSlice['state'];
}

export interface PowerDifference {
  circuit: string;
  start: number;
  end: number;
  before: BranchReading;
  after: BranchReading;
}

interface Timing {
  start: number;
  end: number;
}

function endpoints(left: Timing[], right: Timing[]): number[] {
  const boundaries = new Set<number>();
  for (const list of [left,right]) {
    for (const row of list) {
      boundaries.add(row.start);
      boundaries.add(row.end);
    }
  }
  return [...boundaries].sort((a,b) => a - b);
}

function zipSpans<T extends Timing>(
  left: T[], right: T[], compare: (start: number,end: number,before: T | undefined,after: T | undefined) => void,
): void {
  const sorted = endpoints(left,right);
  let i = 0;
  let j = 0;
  for (let k = 0; k + 1 < sorted.length; k += 1) {
    const start = sorted[k];
    while (i < left.length && left[i].end <= start) {
      i += 1;
    }
    while (j < right.length && right[j].end <= start) {
      j += 1;
    }
    const before = left[i];
    const after = right[j];
    compare(start, sorted[k + 1], before && before.start <= start ? before : undefined,
      after && after.start <= start ? after : undefined);
  }
}

function byFixture(rows: LampView[]): Map<string,LampView[]> {
  const fixtures = new Map<string,LampView[]>();
  for (const row of rows) {
    const list = fixtures.get(row.id);
    if (list) {
      list.push(row);
    } else {
      fixtures.set(row.id,[row]);
    }
  }
  return fixtures;
}

const dark: RGB = [0,0,0];

function sameValues<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value,i) => value === right[i]);
}

function compareFixture(fixture: string, zone: string, left: LampView[], right: LampView[]): LampDifference[] {
  const result: LampDifference[] = [];
  zipSpans(left,right,(start,end,old,current) => {
    const before = old?.colour ?? dark;
    const after = current?.colour ?? dark;
    const beforeTracks = old?.tracks ?? [];
    const afterTracks = current?.tracks ?? [];
    if (sameValues(before,after) && sameValues(beforeTracks,afterTracks)) {
      return;
    }
    const prior = result.at(-1);
    if (prior?.end === start && sameValues(prior.before,before) && sameValues(prior.after,after) &&
        sameValues(prior.beforeTracks,beforeTracks) && sameValues(prior.afterTracks,afterTracks)) {
      prior.end = end;
    } else {
      result.push({ fixture,zone,start,end,before,after,beforeTracks,afterTracks });
    }
  });
  return result;
}

function branchReading(reading: PowerSlice | undefined): BranchReading {
  return { amount:reading?.amount ?? 0, state:reading?.state ?? 'normal' };
}

function matches(left: BranchReading,right: BranchReading): boolean {
  return left.amount === right.amount && left.state === right.state;
}

function compareCircuit(left: PowerReport, right: PowerReport): PowerDifference[] {
  const result: PowerDifference[] = [];
  zipSpans(left.spans,right.spans,(start,end,old,current) => {
    const before = branchReading(old);
    const after = branchReading(current);
    if (matches(before,after)) {
      return;
    }
    const prior = result.at(-1);
    if (prior?.end === start && matches(prior.before,before) && matches(prior.after,after)) {
      prior.end = end;
    } else {
      result.push({ circuit:left.circuit,start,end,before,after });
    }
  });
  return result;
}

export function compareRehearsals(before: Rehearsal, after: Rehearsal) {
  if (before.edition !== after.edition ||
      JSON.stringify(before.policy) !== JSON.stringify(after.policy) ||
      before.load.length !== after.load.length) {
    throw new CueError('conflict','rehearsals require the same venue and fixture placement');
  }
  const left = byFixture(before.lamps);
  const right = byFixture(after.lamps);
  const lamps = before.policy.flatMap(({ fixture, zone }) =>
    compareFixture(fixture,zone,left.get(fixture) ?? [],right.get(fixture) ?? []));
  const branches: PowerDifference[] = [];
  for (const [index, old] of before.load.entries()) {
    const next = after.load[index];
    if (old.circuit !== next.circuit || old.soft !== next.soft || old.hard !== next.hard) {
      throw new CueError('conflict','rehearsal power budgets differ');
    }
    branches.push(...compareCircuit(old,next));
  }
  return {
    edition:before.edition,
    source:{before:before.fingerprint,after:after.fingerprint},
    outcome:{before:before.outcome,after:after.outcome},
    lamps: lamps.sort((a,b) => a.start - b.start || a.fixture.localeCompare(b.fixture)),
    branches: branches.sort((a,b) => a.start - b.start || a.circuit.localeCompare(b.circuit)),
  };
}
