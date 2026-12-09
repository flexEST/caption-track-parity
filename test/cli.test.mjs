import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (...args) => spawnSync(process.execPath, ['parity.mjs', ...args], {cwd:root, encoding:'utf8'});
const srt = (ranges) => ranges.map(([a,b],i) => {
  const stamp = (ms) => '00:00:' + String(Math.floor(ms / 1000)).padStart(2,'0') + ',' + String(ms % 1000).padStart(3,'0');
  return `${i + 1}\n${stamp(a)} --> ${stamp(b)}\nSynthetic line.`;
}).join('\n\n');

function withTracks(t, source, target, extension = 'srt') {
  const dir = mkdtempSync(join(tmpdir(), 'parity-test-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const files = [join(dir, 'source.srt'), join(dir, 'target.' + extension)];
  writeFileSync(files[0], typeof source === 'string' ? source : srt(source));
  writeFileSync(files[1], typeof target === 'string' ? target : srt(target));
  return (...opts) => run(...files, ...opts);
}

test('demo permits a valid split and merge, but finds delivery drift and one missing cue', () => {
  const r = run('fixtures/source.srt', 'fixtures/translated.vtt', '--strict');
  assert.equal(r.status, 1, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.deepEqual(report.groups.map(x => x.type), ['split', 'merge', 'one-to-one']);
  assert.deepEqual(report.findings, [
    { type:'boundary-drift', source:[4], target:[4], leadMs:400, trailMs:350 },
    { type:'unmatched', side:'source', cue:5, coveredMs:0, durationMs:2000 },
  ]);
});

test('matching cues across different file formats and line endings pass strict', (t) => {
  const check = withTracks(t, '\uFEFF' + srt([[1000,2000]]).replaceAll('\n','\r\n'),
    'WEBVTT\n\nNOTE synthetic example\nignored\n\ncue-1\n00:01.000 --> 00:02.000 align:start\nPrueba.', 'vtt');
  const r = check('--strict');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).findings, []);
});

test('short nontrivial overlap is scaled against the shorter cue', (t) => {
  const check = withTracks(t, [[1000,1100]], [[1020,1120]]);
  const r = check('--strict');
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).groups[0].type, 'one-to-one');
});

test('cue edges that only touch are not matched', (t) => {
  const check = withTracks(t, [[1000,2000]], [[2000,3000]]);
  const report = JSON.parse(check().stdout);
  assert.deepEqual(report.groups, []);
  assert.deepEqual(report.findings.map(x => x.side), ['source', 'target']);
});

test('union coverage does not double count redundant translated cues', (t) => {
  const check = withTracks(t, [[1000,2000]], [[1000,1450],[1000,1450]]);
  const report = JSON.parse(check().stdout);
  const gap = report.findings.find(x => x.type === 'coverage-gap');
  assert.equal(gap.coveredMs, 450);
  assert.equal(gap.durationMs, 1000);
  assert.equal(gap.side, 'source');
});

test('overlapping many-to-many cues are marked ambiguous, not force-paired', (t) => {
  const check = withTracks(t, [[1000,2600],[2400,4000]], [[1000,2750],[2270,4000]]);
  const report = JSON.parse(check().stdout);
  assert.deepEqual(report.findings, [{type:'ambiguous', source:[1,2],target:[1,2]}]);
});

test('explicit negative target shift compensates for a known mastering offset', (t) => {
  const check = withTracks(t, [[1000,2000]], [[4000,5000]]);
  assert.equal(check('--strict').status, 1);
  const r = check('--strict','--shift=-3000');
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).targetShiftMs, -3000);
});

test('non-strict audits exit zero even with findings', (t) => {
  const check = withTracks(t, [], [[1000,2000]]);
  const r = check();
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout).findings.map(x => x.type), ['unmatched']);
});

test('bad timing and bad options return input error, not strict findings', (t) => {
  const check = withTracks(t, [[2000,1000]], []);
  const r = check('--strict');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cue 1: end must be after start/);
  assert.equal(check('--coverage=101').status, 2);
});

test('rejects VTT segmented timestamps rather than silently comparing different clocks', (t) => {
  const check = withTracks(t, [], 'WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:90000\n', 'vtt');
  const r = check();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /timestamp maps are unsupported/);
});

test('custom tolerances change strict outcome at an exact boundary', (t) => {
  const check = withTracks(t, [[1000,2000]], [[1200,2200]]);
  assert.equal(check('--strict','--drift=199').status, 1);
  assert.equal(check('--strict','--drift=200').status, 0);
  assert.equal(check('--strict','--coverage=81').status, 1);
});
