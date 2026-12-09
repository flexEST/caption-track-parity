# Caption Track Parity

Catch timing regressions between a source subtitle track and its translation before delivery. Translation legitimately changes how lines split and merge; this audit compares cue windows rather than assuming both files have the same line count.

## Quick start

Requires Node.js 20 or newer. No downloads, package installation, video, or network required.

```sh
npm run demo
npm test
node parity.mjs fixtures/source.srt fixtures/translated.vtt --strict
```

The synthetic station-announcement demo accepts the split of source cue 1 into translated cues 1 and 2, and the merge of source cues 2 and 3 into translated cue 3. It flags cue 4's delayed boundaries (+400 ms start, +350 ms end) and source cue 5's missing translation timing. The strict demo intentionally exits 1.

## Audit a delivery

```sh
node parity.mjs editorial.srt es.vtt --strict > parity.json
node parity.mjs editorial.srt es.vtt --shift=-300 --coverage=85 --drift=220
```

Use standalone SRT or WebVTT on the same media timeline. Options use `--name=value`:

| Option | Default | Meaning |
|---|---:|---|
| `--strict` | off | Exit 1 when the report contains findings. |
| `--shift` | 0 | Signed milliseconds added to target times for a known clock offset. |
| `--edge` | 120 | Overlap cap in ms for forming a candidate link. A link needs at least the smaller of this and 40% of the shorter cue (rounded up to ms). |
| `--coverage` | 80 | Minimum percentage of each source and target cue covered by linked cues. |
| `--drift` | 250 | Flag boundary differences strictly larger than this many milliseconds. |

Standard output is JSON; counts and cue numbers reflect file order (1-based, independent of file IDs). Errors go to standard error. Exit 0 means the report was produced; exit 2 means invalid input/options or a read failure.

## What the report means

- **One-to-one, split, merge:** Candidate cue links form connected groups. Normal splits and merges alone do not fail the check.
- **Unmatched or coverage gap:** Overlap is measured as the union of linked intervals, so overlapping or repeated cues never inflate coverage. Both tracks are checked, which can identify orphan translations as well as missing ones.
- **Boundary drift:** Start and end of the linked group are compared. Positive means the target is later after applying any explicit shift.
- **Ambiguous:** Several source and several target cues overlap within the same group; inspect these manually. The tool does not guess individual correspondence or report per-group drift for those groups.

This checks timings, not language, meaning, typography, reading speed, or text equivalence. Minor intentional timing adjustments may need project-specific tolerances. Use one dialogue track at a time: heavily layered tracks with overlapping speaker cues can produce ambiguity. Segmented WebVTT timestamp maps are not supported; export a standalone track first. Cue text isn't emitted in reports.

MIT licensed.
