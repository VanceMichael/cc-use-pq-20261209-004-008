import type { Rehearsal } from './report.js';

interface Contribution {
  score: string;
  fixtures: Set<string>;
  zones: Set<string>;
  exclusiveTicks: number;
  sharedTicks: number;
  darkTicks: number;
}

interface CueCoverage {
  score: string;
  fixtures: string[];
  zones: string[];
  exclusiveTicks: number;
  sharedTicks: number;
  darkTicks: number;
}

export function summarizeContributions(report: Rehearsal): CueCoverage[] {
  const groups = new Map<string,Contribution>();
  for (const row of report.scores) {
    const score = `${row.producer}/${row.title}`;
    groups.set(score,{ score,fixtures:new Set(),zones:new Set(),exclusiveTicks:0,sharedTicks:0,darkTicks:0 });
  }
  for (const lamp of report.lamps) {
    const activeScores = new Set(lamp.tracks.map(track => track.split('/',2).join('/')));
    for (const id of activeScores) {
      const group = groups.get(id);
      if (!group) {
        throw new Error('composed evidence refers to a score outside the catalogue');
      }
      const duration = lamp.end - lamp.start;
      group.fixtures.add(lamp.id);
      group.zones.add(lamp.zone);
      if (!lamp.colour.some(channel => channel > 0)) {
        group.darkTicks += duration;
      } else if (activeScores.size > 1) {
        group.sharedTicks += duration;
      } else {
        group.exclusiveTicks += duration;
      }
    }
  }
  return [...groups.values()].map(row => ({
    score:row.score,
    fixtures:[...row.fixtures].sort(),
    zones:[...row.zones].sort(),
    exclusiveTicks:row.exclusiveTicks,
    sharedTicks:row.sharedTicks,
    darkTicks:row.darkTicks,
  }));
}
