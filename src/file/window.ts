import { CueError, code, natural } from './octets.js';
import { decodeScore, encodeScore, MAX_TICK, type Run, type Track } from './score.js';

export interface Window {
  start: number;
  end: number;
}

export interface Extract {
  packet: Buffer;
  sources: { track: string; originalStart: number; originalEnd: number; extractedTicks: number }[];
}

interface TrackWindow {
  track: Track;
  from: number;
  to: number;
}

function trim(track: Track, window: Window): TrackWindow | undefined {
  let cursor = track.start;
  const from = Math.max(cursor, window.start);
  const runs: Run[] = [];
  for (const run of track.runs) {
    const end = cursor + run.duration;
    const left = Math.max(cursor, window.start);
    const right = Math.min(end, window.end);
    if (left < right) {
      const duration = right - left;
      const prior = runs.at(-1);
      if (prior && prior.colour === run.colour && prior.level === run.level && prior.duration + duration <= 1024) {
        prior.duration += duration;
      } else {
        runs.push({ duration, colour:run.colour, level:run.level });
      }
    }
    cursor = end;
    if (cursor >= window.end) {
      break;
    }
  }
  if (!runs.length) {
    return undefined;
  }
  return {
    track: { fixture: track.fixture, label: track.label, start: from - window.start, mode: track.mode, runs },
    from,
    to: Math.min(cursor, window.end),
  };
}

export function extractWindow(packet: Buffer, window: Window, newTitle: string, labels: string[]): Extract {
  const start = natural(window.start,'range start',MAX_TICK - 1);
  const end = natural(window.end,'range end',MAX_TICK,start + 1);
  const title = code(newTitle,'score id');
  const { fingerprint: prior, ...score } = decodeScore(packet);
  if (title === score.title) {
    throw new CueError('conflict','a derived score must use a new title');
  }
  for (const label of labels) {
    code(label,'track label');
  }
  const lookup = new Set(labels);
  if (lookup.size !== labels.length) {
    throw new CueError('invalid','track labels must be distinct');
  }
  const current = new Set(score.tracks.map(track => track.label));
  for (const label of lookup) {
    if (!current.has(label)) {
      throw new CueError('missing',`selected track ${label} is missing from the score`);
    }
  }
  const selected = score.tracks.filter(track => !lookup.size || lookup.has(track.label));
  const cropped = selected.flatMap(track => {
    const range = trim(track,{start,end});
    return range ? [range] : [];
  });
  if (!cropped.length) {
    throw new CueError('missing','selected range contains no score material');
  }
  const derived = encodeScore({
    edition: score.edition,
    title,
    producer: score.producer,
    palette: score.palette,
    tracks: cropped.map(({ track }) => track),
  });
  if (decodeScore(derived).fingerprint === prior) {
    throw new Error('extract failed to create a new score');
  }
  return {
    packet:derived,
    sources:cropped.map(({track,from,to}) => ({
      track:track.label,originalStart:from,originalEnd:to,extractedTicks:to-from,
    })),
  };
}
