import type { Circuit, Venue } from '../fixture/venue.js';
import type { LampSlice } from '../timeline/compose.js';

type LoadState = 'normal' | 'notice' | 'blocked';
export interface PowerSlice {
  start: number;
  end: number;
  amount: number;
  state: LoadState;
}

export interface PowerReport {
  circuit: string;
  soft: number;
  hard: number;
  peak: number;
  peakTick: number | null;
  noticeDuration: number;
  blockedDuration: number;
  spans: PowerSlice[];
}

function loadOf(slice: LampSlice): number {
  const ratings = slice.fixture.channels;
  let units = 0;
  for (const [index, channel] of slice.colour.entries()) {
    units += channel * ratings[index];
  }
  return units;
}

function state(units: number, circuit: Circuit): LoadState {
  if (units > circuit.hard * 255) {
    return 'blocked';
  }
  if (units > circuit.soft * 255) {
    return 'notice';
  }
  return 'normal';
}

function inspectCircuit(circuit: Circuit, edges: Map<number,number>): PowerReport {
  const ticks = [...edges.entries()].sort(([a],[b]) => a - b);
  const spans: PowerSlice[] = [];
  let peak = 0;
  let peakTick: number | null = null;
  let total = 0;
  let noticeDuration = 0;
  let blockedDuration = 0;
  for (let index = 0; index + 1 < ticks.length; index += 1) {
    const [start, delta] = ticks[index];
    total += delta;
    const end = ticks[index + 1][0];
    if (total === 0) {
      continue;
    }
    if (total > peak) {
      peak = total;
      peakTick = start;
    }
    const classification = state(total, circuit);
    if (classification === 'notice') {
      noticeDuration += end - start;
    }
    if (classification === 'blocked') {
      blockedDuration += end - start;
    }
    const amount = total / 255;
    const prior = spans.at(-1);
    if (prior && prior.end === start && prior.amount === amount) {
      prior.end = end;
    } else {
      spans.push({ start, end, amount, state: classification });
    }
  }
  return { circuit: circuit.id, soft:circuit.soft, hard:circuit.hard, peak:peak / 255, peakTick,
    noticeDuration, blockedDuration, spans };
}

export function auditLoad(venue: Venue, events: LampSlice[]): PowerReport[] {
  const byBranch = new Map(venue.circuits.map(row => [row.id, new Map<number,number>()]));
  for (const slice of events) {
    const branch = byBranch.get(slice.fixture.circuit);
    if (!branch) {
      throw new Error('fixture refers to missing circuit');
    }
    const load = loadOf(slice);
    if (load) {
      branch.set(slice.start, (branch.get(slice.start) ?? 0) + load);
      branch.set(slice.end, (branch.get(slice.end) ?? 0) - load);
    }
  }
  return venue.circuits.map(circuit => inspectCircuit(circuit, byBranch.get(circuit.id)!));
}
