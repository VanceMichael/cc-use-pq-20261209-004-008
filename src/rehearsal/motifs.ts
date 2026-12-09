import { CueError, natural } from '../file/octets.js';
import { MAX_TICK, decodeEntries, ensureAnalysis } from '../file/program.js';
import type { AdmittedTrack } from '../fixture/venue.js';
import type { PowerSlice } from './load.js';
import type { Rehearsal } from './report.js';

export interface MotifOccurrence {
  motif: string;
  track: string;
  fixture: string;
  zone: string;
  start: number;
  end: number;
  noticeTicks: number;
  blockedTicks: number;
}

export interface SimultaneousWindow {
  start: number;
  end: number;
  positions: string[];
}

export interface MotifSummary {
  motif: string;
  occurrences: number;
  positions: string[];
  zones: string[];
  noticeTicks: number;
  blockedTicks: number;
  simultaneous: SimultaneousWindow[];
}

interface RawOccurrence {
  motif: string;
  track: string;
  fixture: string;
  zone: string;
  circuit: string;
  start: number;
  end: number;
}

/**
 * Walks track programs and yields every direct motif reference with its own
 * time span. Occurrences are never deduplicated or merged: two references to
 * the same content stay two occurrences.
 */
function* occurrencesOf(tracks: AdmittedTrack[]): Generator<RawOccurrence> {
  for (const { score, track, fixture } of tracks) {
    const program = track.program;
    const motifs = score.motifs;
    if (!program || !motifs) {
      continue;
    }
    ensureAnalysis(motifs, score.palette.length);
    const table = decodeEntries(program.entries, program.count, score.palette.length, 0);
    const id = `${score.producer}/${score.title}/${track.label}`;
    let tick = track.start;
    for (let index = 0; index < program.count; index += 1) {
      if (table.kind[index] === 0) {
        tick += table.a[index];
        continue;
      }
      const motif = motifs[table.a[index]];
      const offset = table.b[index] >>> 12;
      const length = (table.b[index] & 0xfff) + 1;
      const ticks = motif.tickPrefix![offset + length] - motif.tickPrefix![offset];
      yield {
        motif: `${score.producer}/${score.title}/${motif.name}`,
        track: id,
        fixture: fixture.id,
        zone: fixture.zone,
        circuit: fixture.circuit,
        start: tick,
        end: tick + ticks,
      };
      tick += ticks;
    }
  }
}

interface WarningSpans {
  notice: PowerSlice[];
  blocked: PowerSlice[];
}

function warningIndex(report: Rehearsal): Map<string, WarningSpans> {
  const index = new Map<string, WarningSpans>();
  for (const row of report.load) {
    index.set(row.circuit, {
      notice: row.spans.filter(span => span.state === 'notice'),
      blocked: row.spans.filter(span => span.state === 'blocked'),
    });
  }
  return index;
}

function overlap(spans: PowerSlice[], from: number, to: number): number {
  let total = 0;
  for (const span of spans) {
    if (span.end <= from) {
      continue;
    }
    if (span.start >= to) {
      break;
    }
    total += Math.min(span.end, to) - Math.max(span.start, from);
  }
  return total;
}

/**
 * Reports the maximal windows in which one motif is scheduled at two or more
 * distinct positions at once, along with the positions involved.
 */
function simultaneous(starts: number[], ends: number[], fixtures: string[]): SimultaneousWindow[] {
  const count = starts.length;
  if (count < 2) {
    return [];
  }
  const order = new Uint32Array(count);
  for (let index = 0; index < count; index += 1) {
    order[index] = index;
  }
  order.sort((left, right) => starts[left] - starts[right] || ends[left] - ends[right] ||
    (fixtures[left] < fixtures[right] ? -1 : fixtures[left] > fixtures[right] ? 1 : 0));
  const heap: number[] = [];
  const earlier = (left: number, right: number): boolean =>
    ends[left] < ends[right] || (ends[left] === ends[right] && left < right);
  const push = (index: number): void => {
    heap.push(index);
    let at = heap.length - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!earlier(heap[at], heap[parent])) {
        break;
      }
      [heap[at], heap[parent]] = [heap[parent], heap[at]];
      at = parent;
    }
  };
  const pop = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let at = 0;
      for (;;) {
        const left = 2 * at + 1;
        const right = left + 1;
        let smallest = at;
        if (left < heap.length && earlier(heap[left], heap[smallest])) {
          smallest = left;
        }
        if (right < heap.length && earlier(heap[right], heap[smallest])) {
          smallest = right;
        }
        if (smallest === at) {
          break;
        }
        [heap[at], heap[smallest]] = [heap[smallest], heap[at]];
        at = smallest;
      }
    }
    return top;
  };
  const active = new Map<string, number>();
  const windows: SimultaneousWindow[] = [];
  let open = -1;
  let key = '';
  const refresh = (at: number): void => {
    if (active.size >= 2) {
      const next = [...active.keys()].sort().join('|');
      if (open < 0) {
        open = at;
        key = next;
      } else if (next !== key) {
        if (at > open) {
          windows.push({ start: open, end: at, positions: key.split('|') });
        }
        open = at;
        key = next;
      }
    } else if (open >= 0) {
      if (at > open) {
        windows.push({ start: open, end: at, positions: key.split('|') });
      }
      open = -1;
    }
  };
  const expire = (at: number): void => {
    while (heap.length && ends[heap[0]] <= at) {
      const gone = pop();
      const remaining = active.get(fixtures[gone])! - 1;
      if (remaining > 0) {
        active.set(fixtures[gone], remaining);
      } else {
        active.delete(fixtures[gone]);
      }
    }
  };
  let cursor = 0;
  while (cursor < count) {
    const at = starts[order[cursor]];
    expire(at);
    do {
      const index = order[cursor];
      push(index);
      active.set(fixtures[index], (active.get(fixtures[index]) ?? 0) + 1);
      cursor += 1;
    } while (cursor < count && starts[order[cursor]] === at);
    refresh(at);
  }
  while (heap.length) {
    const at = ends[heap[0]];
    expire(at);
    refresh(at);
  }
  return windows;
}

export function summarizeMotifs(report: Rehearsal, tracks: AdmittedTrack[]): MotifSummary[] {
  const warnings = warningIndex(report);
  const groups = new Map<string, {
    starts: number[];
    ends: number[];
    fixtures: string[];
    zones: Set<string>;
    positions: Set<string>;
    notice: number;
    blocked: number;
  }>();
  for (const occurrence of occurrencesOf(tracks)) {
    let group = groups.get(occurrence.motif);
    if (!group) {
      group = { starts: [], ends: [], fixtures: [], zones: new Set(), positions: new Set(), notice: 0, blocked: 0 };
      groups.set(occurrence.motif, group);
    }
    group.starts.push(occurrence.start);
    group.ends.push(occurrence.end);
    group.fixtures.push(occurrence.fixture);
    group.positions.add(occurrence.fixture);
    group.zones.add(occurrence.zone);
    const spans = warnings.get(occurrence.circuit);
    if (spans) {
      group.notice += overlap(spans.notice, occurrence.start, occurrence.end);
      group.blocked += overlap(spans.blocked, occurrence.start, occurrence.end);
    }
  }
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([motif, group]) => ({
    motif,
    occurrences: group.starts.length,
    positions: [...group.positions].sort(),
    zones: [...group.zones].sort(),
    noticeTicks: group.notice,
    blockedTicks: group.blocked,
    simultaneous: simultaneous(group.starts, group.ends, group.fixtures),
  }));
}

export function motifOccurrences(
  report: Rehearsal,
  tracks: AdmittedTrack[],
  name: string,
  window: { from: number; to: number },
): { edition: string; fingerprint: string; motif: string; window: { from: number; to: number }; occurrences: MotifOccurrence[] } {
  const from = natural(window.from, 'occurrence start', MAX_TICK - 1);
  const to = natural(window.to, 'occurrence end', MAX_TICK, from + 1);
  if (!/^[a-z][a-z0-9-]{0,23}(\/[a-z][a-z0-9-]{0,23}){2}$/.test(name)) {
    throw new CueError('invalid', 'motif must be named as producer/title/motif');
  }
  const known = new Set<string>();
  for (const { score } of tracks) {
    for (const motif of score.motifs ?? []) {
      known.add(`${score.producer}/${score.title}/${motif.name}`);
    }
  }
  if (!known.has(name)) {
    throw new CueError('missing', `unknown motif ${name}`);
  }
  const warnings = warningIndex(report);
  const occurrences: MotifOccurrence[] = [];
  for (const occurrence of occurrencesOf(tracks)) {
    if (occurrence.motif !== name || occurrence.end <= from || occurrence.start >= to) {
      continue;
    }
    const spans = warnings.get(occurrence.circuit);
    occurrences.push({
      motif: occurrence.motif,
      track: occurrence.track,
      fixture: occurrence.fixture,
      zone: occurrence.zone,
      start: occurrence.start,
      end: occurrence.end,
      noticeTicks: spans ? overlap(spans.notice, occurrence.start, occurrence.end) : 0,
      blockedTicks: spans ? overlap(spans.blocked, occurrence.start, occurrence.end) : 0,
    });
  }
  occurrences.sort((left, right) => left.start - right.start ||
    left.fixture.localeCompare(right.fixture) || left.track.localeCompare(right.track));
  return {
    edition: report.edition,
    fingerprint: report.fingerprint,
    motif: name,
    window: { from, to },
    occurrences,
  };
}
