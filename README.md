# diff-speed

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/robinfrietz/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/robinfrietz/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for make.fun's own makefun-diff 1.0.0, entered in
[diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126): `run(input)` in
`solve.js` returns exactly the patch makefun-diff 1.0.0 returns for every `{ old, new }` pair of
texts, and `main.ts` is the program the harness runs.

The rule, as the reference states it: lines are cut after every `\n` (a last line without one is a
line too; two lines are equal only when they are the same code units, newline or its absence
included); the common prefix of lines is kept, then the common suffix of what is left; between them
Myers's greedy search from the first lines keeps on each diagonal the path reaching furthest into
the old text, takes the deletion's path when a deletion and an insertion reach the same point,
never moves past either text's end, prunes no edge diagonal, and follows every run of equal lines
as far as it goes; the first path to reach both ends is the script. The patch's first line is
`makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`; each hunk's line is `@ os ol ns nl`
followed by one line per line it covers (`=` kept, `-` deleted, `+` inserted); each change run
lists its deletions before its insertions and shows up to 3 kept lines before and after it, and two
runs at most 6 kept lines apart share a hunk; a line that ends its text with no newline is written
with one and followed by a line `%`; identical texts are the first line alone.

How it is faster: lines are hashed once to small integer ids (content plus a has-newline bit), so
the search compares integers instead of strings; the furthest-reaching frontier lives in
`Int32Array` rows, one per edit count, kept as the trace the backtrack walks, so the inner loop
allocates nothing and touches no objects; tokenizing keeps `split`'s parts as they are instead of
rebuilding every line with its `\n`. Nothing is cached from one case to the next.

## Running

Node 22, no dependencies. The harness runs:

```
node main.ts
```

It reads `/input/cases.json` (a JSON array of `{ "id", "input" }`, each input `{ "old", "new" }`)
and writes `/output/answers.json` (a JSON array of patch strings, one per case, in order). Outside
a container, `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` stand in for `/input` and `/output`:

```
MAKEFUN_INPUT_DIR=/path/to/input MAKEFUN_OUTPUT_DIR=/path/to/output node main.ts
```

To use the diff directly, import `run` from `solve.js`:

```js
import { run } from './solve.js';
const patch = run({ old: 'a\nb\n', new: 'a\nc\n' });
```

## License

MIT (see `LICENSE`).
