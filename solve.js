// diff-speed: a faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// run(input) returns exactly the patch makefun-diff 1.0.0 returns for { old, new }, by the same rule:
// lines are cut after every "\n" (a last line without one is a line too; two lines are equal only when
// they are the same code units, newline or its absence included); the common prefix of lines is kept,
// then the common suffix of what is left; between them Myers's greedy search from the first lines keeps
// on each diagonal the path reaching furthest into the old text, takes the deletion's path when a
// deletion and an insertion reach the same point, never moves past either text's end, prunes no edge
// diagonal, and follows every run of equal lines as far as it goes; the first path to reach both ends
// is the script. The patch lists each change run's deletions before its insertions, shows up to 3 kept
// lines before and after it, and two runs at most 6 kept lines apart share a hunk; a line that ends its
// text with no newline is written with one and followed by a line "%"; identical texts are the first
// line alone.
//
// How it is faster: lines are hashed once to small integer ids (content plus a has-newline bit), so the
// search compares integers instead of strings; the furthest-reaching frontier lives in Int32Array rows
// (one per edit count, kept as the trace the backtrack walks), so the inner loop allocates nothing and
// touches no objects; tokenizing keeps split's parts as they are instead of rebuilding every line with
// its "\n"; the id arrays carry distinct sentinels past their ends, so a snake needs no bounds checks.
// The search also skips diagonals that cannot lie on the script: an upper bound D' on the edit count
// (from a common subsequence, so D' is never below the true count) confines the winning path at d edits
// to diagonals within D' - d of the target diagonal, and only those are computed — the values on them
// are the unbanded search's own, since every in-band diagonal's predecessors are in band one level up.
// Should a banded search ever fail to reach both ends, the search reruns unbanded. Nothing is cached
// from one case to the next.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** Matches of a greedy walk of A[a0..a1) against B[b0..b1): equal lines in order, resynchronizing
 *  at a mismatch by skipping ahead on whichever side finds the other's line sooner. */
function greedyMatches(A, a0, a1, B, b0, b1) {
  const W = 64;
  let i = a0;
  let j = b0;
  let L = 0;
  while (i < a1 && j < b1) {
    if (A[i] === B[j]) {
      L++;
      i++;
      j++;
      continue;
    }
    let db = 1;
    while (db <= W && j + db < b1 && B[j + db] !== A[i]) db++;
    const foundB = db <= W && j + db < b1;
    let da = 1;
    while (da <= W && i + da < a1 && A[i + da] !== B[j]) da++;
    const foundA = da <= W && i + da < a1;
    if (foundA && (!foundB || da <= db)) i += da;
    else if (foundB) j += db;
    else {
      i++;
      j++;
    }
  }
  return L;
}

/**
 * An upper bound on the edit count of A into B (line ids, lengths N and M): N + M - 2L for a common
 * subsequence of length L. Lines occurring once in each text pair up as anchors; a longest increasing
 * subsequence of the pairs (by position in each text) is a chain of anchors, and a greedy walk
 * matches what it can in each gap between consecutive anchors. Any common subsequence bounds the
 * true edit count from above, which is all the banded search needs.
 */
function editBound(A, B, N, M, idSpace) {
  const cntA = new Int32Array(idSpace);
  const cntB = new Int32Array(idSpace);
  for (let i = 0; i < N; i++) cntA[A[i]]++;
  for (let j = 0; j < M; j++) cntB[B[j]]++;
  const posBof = new Int32Array(idSpace);
  for (let j = 0; j < M; j++) if (cntB[B[j]] === 1) posBof[B[j]] = j;
  const pairA = new Int32Array(N);
  const pairB = new Int32Array(N);
  let np = 0;
  for (let i = 0; i < N; i++) {
    const id = A[i];
    if (cntA[id] === 1 && cntB[id] === 1) {
      pairA[np] = i;
      pairB[np] = posBof[id];
      np++;
    }
  }
  // Longest increasing subsequence of pairB, with parents, so the anchor chain itself is recovered.
  const tails = new Int32Array(np);
  const prevIdx = new Int32Array(np);
  let tLen = 0;
  for (let p = 0; p < np; p++) {
    const v = pairB[p];
    let lo = 0;
    let hi = tLen;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairB[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    prevIdx[p] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = p;
    if (lo === tLen) tLen++;
  }
  const anchors = [];
  if (tLen > 0) {
    let p = tails[tLen - 1];
    const chain = [];
    while (p !== -1) {
      chain.push(p);
      p = prevIdx[p];
    }
    for (let i = chain.length - 1; i >= 0; i--) anchors.push([pairA[chain[i]], pairB[chain[i]]]);
  }
  let L = anchors.length;
  let aPrev = -1;
  let bPrev = -1;
  for (let ai = 0; ai <= anchors.length; ai++) {
    const aEnd = ai < anchors.length ? anchors[ai][0] : N;
    const bEnd = ai < anchors.length ? anchors[ai][1] : M;
    L += greedyMatches(A, aPrev + 1, aEnd, B, bPrev + 1, bEnd);
    if (ai < anchors.length) {
      aPrev = anchors[ai][0];
      bPrev = anchors[ai][1];
    }
  }
  return N + M - 2 * L;
}

/**
 * The edit runs of A into B (line ids, lengths N and M, both > 0): [[kind, count], ...] in order,
 * maximal runs. A and B carry sentinels at A[N] and B[M] (distinct, and no line id), so snakes stop
 * at the ends without bounds checks. Myers's greedy search exactly as the reference states it, on
 * integer ids, with the furthest-reaching x per diagonal stored per edit count for the backtrack.
 * Positions are counts of lines consumed: x of old, y of new, diagonal k = x - y; a diagonal stores
 * x + 1, so 0 is an unreachable diagonal (and a fresh row's zeros need no filling). When Dprime >= 0
 * it bounds the edit count from above and only diagonals within Dprime - d of the target diagonal
 * are computed at d edits (the rest stay 0); the winning path and every value it reads lie inside
 * that band. Returns null when the search reaches N + M edits without reaching both ends (only a
 * band that excludes the script can do that).
 */
function myersRuns(A, B, N, M, Dprime) {
  const trace = [];
  const targetK = N - M;
  const banded = Dprime >= 0;
  // Band edges in j-space (row d stores diagonal k = 2j - d at index j): at d edits the band keeps
  // diagonals within Dprime - d of targetK, i.e. j in [lo0 + d, hi0]; lo0 and hi0 are the
  // d-independent parts of those bounds. Unbanded (Dprime < 0) computes every diagonal and ignores both.
  const lo0 = banded ? (targetK - Dprime) >> 1 : 0;
  const hi0 = banded ? (targetK + Dprime) >> 1 : 0;
  let D = -1;

  // d = 0: the snake from (0, 0).
  {
    const row = new Int32Array(1);
    let s = 0;
    while (A[s] === B[s]) s++;
    row[0] = s + 1;
    trace.push(row);
    if (s === N && s === M) D = 0;
  }

  for (let d = 1; D < 0; d++) {
    const prev = trace[d - 1];
    const cur = new Int32Array(d + 1);
    let jLo = 0;
    let jHi = d;
    if (banded) {
      jLo = lo0 + d;
      if (jLo < 0) jLo = 0;
      jHi = hi0 < d ? hi0 : d;
    }
    let k = 2 * jLo - d;
    for (let j = jLo; j <= jHi; j++, k += 2) {
      // Predecessors on diagonals k - 1 (deletion) and k + 1 (insertion) at d - 1 edits, as x + 1.
      const delV = j > 0 ? prev[j - 1] : 0;
      const addV = j < d ? prev[j] : 0;
      // The candidates as x + 1: furthest into the old text wins, the deletion on a tie; 0 is no
      // candidate (unreachable predecessor, or a move past either text's end).
      const byDel = delV >= 1 && delV <= N ? delV + 1 : 0;
      const byIns = addV >= 1 && addV - 1 - k <= M ? addV : 0;
      if (byDel === 0 && byIns === 0) continue;
      let x = (byDel >= byIns ? byDel : byIns) - 1;
      let y = x - k;
      while (A[x] === B[y]) {
        x++;
        y++;
      }
      cur[j] = x + 1;
    }
    trace.push(cur);
    // Only the target diagonal can reach both ends, so completion is checked once per level.
    if (((targetK + d) & 1) === 0) {
      const jt = (targetK + d) >> 1;
      if (jt >= jLo && jt <= jHi && cur[jt] === N + 1) D = d;
    }
    if (D < 0 && d >= N + M) return null;
  }

  // Backtrack from (N, M): at each edit count, the predecessor the forward pass chose (the same
  // comparison on the stored row), the snake before it, and the move itself.
  const rev = []; // flat [kind, count, ...], in reverse order
  let x = N;
  let y = M;
  let k = targetK;
  let d = D;
  while (d > 0) {
    const prev = trace[d - 1];
    const j = (k + d) >> 1;
    const delV = j > 0 ? prev[j - 1] : 0;
    const addV = j < d ? prev[j] : 0;
    const byDel = delV >= 1 && delV <= N ? delV + 1 : 0;
    const byIns = addV >= 1 && addV - 1 - k <= M ? addV : 0;
    let prevX;
    let prevK;
    let isDel;
    if (byDel >= byIns) {
      isDel = true;
      prevX = delV - 1;
      prevK = k - 1;
    } else {
      isDel = false;
      prevX = addV - 1;
      prevK = k + 1;
    }
    const prevY = prevX - prevK;
    const preX = isDel ? prevX + 1 : prevX;
    const snake = x - preX;
    if (snake > 0) rev.push(KEEP, snake);
    rev.push(isDel ? DELETE : INSERT, 1);
    x = prevX;
    y = prevY;
    k = prevK;
    d--;
  }
  if (x > 0) rev.push(KEEP, x);

  // Reverse into order, coalescing neighbours of one kind.
  const runs = [];
  for (let i = rev.length - 2; i >= 0; i -= 2) {
    const kind = rev[i];
    const count = rev[i + 1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/** One patch line's pieces: the op, the line's content, its newline, and "%" when it had none. */
function pushLine(out, op, content, hasNewline) {
  if (hasNewline) out.push(op, content, '\n');
  else out.push(op, content, '\n%\n');
}

/** makefun-diff 1.0.0's patch of input.old into input.new, faster. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Lines as split parts: line i's content is parts[i]; it has a newline unless it is the last line of
  // a text that does not end in one (split's trailing "" after a final "\n" is no line).
  const aParts = oldText.split('\n');
  const bParts = newText.split('\n');
  const aEndsNL = oldText.length > 0 && oldText.charCodeAt(oldText.length - 1) === 10;
  const bEndsNL = newText.length > 0 && newText.charCodeAt(newText.length - 1) === 10;
  if (aParts[aParts.length - 1] === '') aParts.pop();
  if (bParts[bParts.length - 1] === '') bParts.pop();
  const n = aParts.length;
  const m = bParts.length;

  if (oldText === newText) return `makefun-diff/1 old=${n} new=${m} hunks=0 deleted=0 inserted=0\n`;

  // Line ids: one per distinct content (kept 1-based in a null-prototype dictionary, so an absent
  // key is an unseen content), doubled with the has-newline bit, so equal ids are equal lines.
  const ids = Object.create(null);
  let nextId = 1;
  const aIds = new Int32Array(n);
  const bIds = new Int32Array(m);
  for (let i = 0; i < n; i++) {
    let id = ids[aParts[i]];
    if (id === undefined) {
      id = nextId++;
      ids[aParts[i]] = id;
    }
    aIds[i] = id * 2 + (i === n - 1 && !aEndsNL ? 0 : 1);
  }
  for (let i = 0; i < m; i++) {
    let id = ids[bParts[i]];
    if (id === undefined) {
      id = nextId++;
      ids[bParts[i]] = id;
    }
    bIds[i] = id * 2 + (i === m - 1 && !bEndsNL ? 0 : 1);
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  const minNM = n < m ? n : m;
  while (prefix < minNM && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  let midRuns;
  if (N === 0 && M === 0) midRuns = [];
  else if (N === 0) midRuns = [[INSERT, M]];
  else if (M === 0) midRuns = [[DELETE, N]];
  else {
    // The middle id arrays, with distinct sentinels past their ends for the snakes.
    const A = new Int32Array(N + 1);
    A.set(aIds.subarray(prefix, prefix + N));
    A[N] = -1;
    const B = new Int32Array(M + 1);
    B.set(bIds.subarray(prefix, prefix + M));
    B[M] = -2;
    const bound = N + M >= 512 ? editBound(A, B, N, M, nextId * 2 + 2) : -1;
    midRuns = myersRuns(A, B, N, M, bound);
    if (midRuns === null) {
      midRuns = myersRuns(A, B, N, M, -1);
      if (midRuns === null) throw new Error('makefun-diff: the search ended without reaching both ends');
    }
  }

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (let i = 0; i < midRuns.length; i++) runs.push(midRuns[i]);
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines, as
  // [oldAt, newAt, dels, ins].
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c[0] + c[2] !== o || c[1] + c[3] !== p) {
      c = [o, p, 0, 0];
      changes.push(c);
    }
    if (kind === DELETE) {
      c[2] += count;
      o += count;
      deleted += count;
    } else {
      c[3] += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    if (prev !== undefined && c[0] - (prev[0] + prev[2]) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const aLast = n - 1;
  const bLast = m - 1;
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first[0] - CONTEXT);
    const newStart = first[1] - (first[0] - oldStart);
    const after = Math.min(CONTEXT, n - (last[0] + last[2]));
    const oldEnd = last[0] + last[2] + after;
    const newEnd = last[1] + last[3] + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c[0]; at++) pushLine(out, '=', aParts[at], at !== aLast || aEndsNL);
      for (let i = 0; i < c[2]; i++) {
        const idx = c[0] + i;
        pushLine(out, '-', aParts[idx], idx !== aLast || aEndsNL);
      }
      for (let i = 0; i < c[3]; i++) {
        const idx = c[1] + i;
        pushLine(out, '+', bParts[idx], idx !== bLast || bEndsNL);
      }
      at = c[0] + c[2];
    }
    for (; at < oldEnd; at++) pushLine(out, '=', aParts[at], at !== aLast || aEndsNL);
  }
  return out.join('');
}
