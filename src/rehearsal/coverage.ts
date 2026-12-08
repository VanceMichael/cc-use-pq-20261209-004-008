import { natural } from '../file/octets.js';
import { MAX_TICK } from '../file/score.js';
import type { LampView, Rehearsal } from './report.js';

interface Gap {
  start: number;
  end: number;
  inactive: string[];
  scheduled: string[];
}

interface Edge {
  begin: string[];
  stop: string[];
  lit: string[];
  unlit: string[];
}

function makeEdge(edges: Map<number,Edge>,tick: number): Edge {
  let edge = edges.get(tick);
  if (!edge) {
    edge = { begin:[],stop:[],lit:[],unlit:[] };
    edges.set(tick,edge);
  }
  return edge;
}

function boundaries(lamps: LampView[],from: number,to: number): Map<number,Edge> {
  const edges = new Map<number,Edge>();
  makeEdge(edges,from);
  makeEdge(edges,to);
  for (const lamp of lamps) {
    if (lamp.end <= from || lamp.start >= to) {
      continue;
    }
    const begin = makeEdge(edges,Math.max(lamp.start,from));
    const end = makeEdge(edges,Math.min(lamp.end,to));
    begin.begin.push(lamp.id);
    end.stop.push(lamp.id);
    if (lamp.colour.some(value => value > 0)) {
      begin.lit.push(lamp.id);
      end.unlit.push(lamp.id);
    }
  }
  return edges;
}

function same(left:string[],right:string[]):boolean {
  return left.length === right.length && left.every((value,index) => value === right[index]);
}

function gaps(expected: string[], lamps: LampView[],from:number,to:number): Gap[] {
  const edges = [...boundaries(lamps,from,to).entries()].sort(([a],[b]) => a - b);
  const scheduled = new Set<string>();
  const lit = new Set<string>();
  const views:Gap[] = [];
  for (let index = 0; index + 1 < edges.length; index += 1) {
    const [start,event] = edges[index];
    const end = edges[index+1][0];
    for (const fixture of event.stop) {
      scheduled.delete(fixture);
    }
    for (const fixture of event.unlit) {
      lit.delete(fixture);
    }
    for (const fixture of event.begin) {
      scheduled.add(fixture);
    }
    for (const fixture of event.lit) {
      lit.add(fixture);
    }
    const inactive = expected.filter(fixture => !lit.has(fixture));
    if (!inactive.length) {
      continue;
    }
    const dark = inactive.filter(fixture => scheduled.has(fixture));
    const prior = views.at(-1);
    if (prior?.end === start && same(prior.inactive,inactive) && same(prior.scheduled,dark)) {
      prior.end = end;
    } else {
      views.push({ start,end,inactive,scheduled:dark });
    }
  }
  return views;
}

export function inspectCoverage(report: Rehearsal,fromValue: number,toValue:number) {
  const from = natural(fromValue,'coverage start', MAX_TICK - 1);
  const to = natural(toValue,'coverage end', MAX_TICK, from + 1);
  const zones = new Map<string,string[]>();
  for (const {fixture,zone} of report.policy) {
    const list = zones.get(zone);
    if (list) {
      list.push(fixture);
    } else {
      zones.set(zone,[fixture]);
    }
  }
  return [...zones.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([zone,expected]) => {
    const missing = gaps(expected,report.lamps.filter(row => row.zone === zone),from,to);
    const entirelyDark = missing.reduce((sum,row) =>
      sum + (row.inactive.length === expected.length ? row.end - row.start : 0),0);
    return { zone, entirelyDark, gaps:missing };
  });
}
