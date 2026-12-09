#!/usr/bin/env node
import { readFileSync } from 'node:fs';

function time(s, vtt) {
  const m = (vtt ? /^(?:(\d{2,4}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/ : /^(\d{2,4}):([0-5]\d):([0-5]\d),(\d{3})$/).exec(s);
  if (!m) throw Error('invalid timestamp: ' + s);
  return (((+(m[1] ?? 0) * 60 + +m[2]) * 60) + +m[3]) * 1000 + +m[4];
}

function parse(file) {
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const blocks = raw ? raw.split(/\n[\t ]*\n(?:[\t ]*\n)*/) : [];
  const vtt = /^WEBVTT(?:[\t ]|\n|$)/.test(blocks[0] ?? '');
  if (/\.vtt$/i.test(file) && !vtt) throw Error(file + ': missing WEBVTT header');
  if (vtt && /X-TIMESTAMP-MAP/i.test(blocks.shift())) throw Error(file + ': segmented timestamp maps are unsupported');
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    if (vtt && /^(?:NOTE(?:[\t ]|$)|STYLE$|REGION$)/.test(lines[0])) continue;
    const no = cues.length + 1;
    try {
      const i = lines[0].includes('-->') ? 0 : 1;
      if ((!vtt && (i !== 1 || !/^\d+$/.test(lines[0].trim()))) || !lines[i + 1]?.trim()) throw Error('expected cue identifier, timing and non-empty text');
      const match = /^([^\s]+)[\t ]+-->[\t ]+([^\s]+)(?:[\t ]+.*)?$/.exec(lines[i]?.trim() ?? '');
      if (!match) throw Error('invalid timing line');
      const start = time(match[1], vtt), end = time(match[2], vtt);
      if (start >= end) throw Error('end must be after start');
      cues.push({ no, start, end, edges: [] });
    } catch (error) {
      throw Error(file + ': cue ' + no + ': ' + error.message);
    }
  }
  return cues;
}

function unionLength(ranges) {
  let end = -Infinity, total = 0;
  for (const [a, b] of ranges.sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return total;
}

const duration = (x) => x.end - x.start;

function compare(source, target, opt) {
  for (const cue of target) {
    cue.start += opt.shift;
    cue.end += opt.shift;
  }
  const timeline = [...source.map(c => ({ c, side: 0 })), ...target.map(c => ({ c, side: 1 }))]
    .sort((a, b) => a.c.start - b.c.start || a.side - b.side || a.c.no - b.c.no);
  const active = [new Set(), new Set()];
  // Walk starts in order; live cues from the opposite track are the only candidates.
  for (const {c, side} of timeline) {
    for (const other of active[1 - side]) {
      if (other.end <= c.start) {
        active[1 - side].delete(other);
        continue;
      }
      const b = Math.min(other.end, c.end);
      if (b - c.start < Math.min(opt.edge, Math.ceil(Math.min(duration(c), duration(other)) * 0.4))) continue;
      c.edges.push(other);
      other.edges.push(c);
    }
    active[side].add(c);
  }
  const findings = [], groups = [], seen = new Set();
  for (const {c, side} of timeline) {
    const matched = unionLength(c.edges.map(e => [Math.max(c.start, e.start), Math.min(c.end, e.end)]));
    if (matched * 100 < duration(c) * opt.coverage) {
      findings.push({ type: c.edges.length ? 'coverage-gap' : 'unmatched', side: side ? 'target' : 'source', cue: c.no, coveredMs: matched, durationMs: duration(c) });
    }
    if (seen.has(c) || !c.edges.length) continue;
    const stack = [{ c, side }], pair = [[], []];
    seen.add(c);
    while (stack.length) {
      const current = stack.pop();
      pair[current.side].push(current.c);
      for (const next of current.c.edges) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push({ c: next, side: 1 - current.side });
        }
      }
    }
    const [s, t] = pair.map(rows => rows.map(x => x.no).sort((a,b) => a-b));
    const type = s.length === 1 && t.length === 1 ? 'one-to-one' : s.length === 1 ? 'split' : t.length === 1 ? 'merge' : 'ambiguous';
    const key = { source: s, target: t };
    groups.push({ type, ...key });
    if (type === 'ambiguous') {
      findings.push({ type, ...key });
      continue;
    }
    const envelope = (rows) => rows.reduce(([a, b], cue) => [Math.min(a, cue.start), Math.max(b, cue.end)], [Infinity, -Infinity]);
    const [sRange, tRange] = pair.map(envelope);
    const leadMs = tRange[0] - sRange[0], trailMs = tRange[1] - sRange[1];
    if (Math.max(Math.abs(leadMs), Math.abs(trailMs)) > opt.drift) findings.push({ type: 'boundary-drift', ...key, leadMs, trailMs });
  }
  return { sourceCues: source.length, targetCues: target.length, targetShiftMs: opt.shift, groups, findings };
}

function main(args) {
  const opt = {shift:0, edge:120, coverage:80, drift:250};
  const positional = [];
  let strict = false;
  for (const arg of args) {
    if (arg === '--strict') strict = true;
    else if (arg.startsWith('--')) {
      const m = /^--(shift|edge|coverage|drift)=(-?\d+)$/.exec(arg);
      if (!m) throw Error('unknown option: ' + arg);
      const n = Number(m[2]);
      const [min, max] = {shift:[-86400000,86400000], edge:[1,60000], coverage:[1,100], drift:[0,60000]}[m[1]];
      if (!Number.isSafeInteger(n) || n < min || n > max) throw Error('option out of range: ' + arg);
      opt[m[1]] = n;
    } else positional.push(arg);
  }
  if (positional.length !== 2) throw Error('usage: node parity.mjs SOURCE TARGET [--strict] [--shift=MS] [--edge=MS] [--coverage=PERCENT] [--drift=MS]');
  const report = compare(...positional.map(parse), opt);
  console.log(JSON.stringify(report, null, 2));
  if (strict && report.findings.length) process.exitCode = 1;
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 2;
}
