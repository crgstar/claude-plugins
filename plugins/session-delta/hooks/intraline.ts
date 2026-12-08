export const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const PLAIN_ASCII = /^[\t\x20-\x7e]*$/

export const graphemeList = (s: string): string[] =>
  PLAIN_ASCII.test(s) ? [...s] : Array.from(graphemes.segment(s), g => g.segment)

/** 漢字・かな・カナは 1 文字ずつに分ける。語の切れ目が空白で示されないため。 */
const CJK = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u
const WORD = /^[\p{L}\p{N}\p{M}_$]/u
const SPACE = /^\s+$/
const LETTER = /[\p{L}\p{N}]/u

export type Token = { text: string; at: number }

/** 語（英数字・_・$ の並び）・空白の並び・それ以外の 1 文字を、1 つずつのトークンにする。トークンの境目は書記素の切れ目に来る。 */
export function tokenize(s: string): Token[] {
  const out: Token[] = []
  let kind: 'word' | 'space' | null = null
  let at = 0
  for (const g of graphemeList(s)) {
    const next = SPACE.test(g) ? 'space' : WORD.test(g) && !CJK.test(g) ? 'word' : null
    const last = out[out.length - 1]
    if (next !== null && next === kind && last !== undefined) last.text += g
    else out.push({ text: g, at })
    kind = next
    at += g.length
  }
  return out
}

/**
 * 2 つのトークン列から、順序を保って一致させる組（添字の対）を、一致する文字数が最大になるように選ぶ。
 * トークン数の積（n × m）が `limit` を超えるときは null。
 */
function matchTokens(a: readonly string[], b: readonly string[], limit: number): [number, number][] | null {
  const n = a.length
  const m = b.length
  if (n * m > limit) return null
  const w = m + 1
  const score = new Int32Array((n + 1) * w)
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const skip = Math.max(score[(i - 1) * w + j]!, score[i * w + j - 1]!)
      score[i * w + j] = a[i - 1] === b[j - 1] ? Math.max(skip, score[(i - 1) * w + j - 1]! + a[i - 1]!.length) : skip
    }
  const pairs: [number, number][] = []
  let i = n
  let j = m
  while (i > 0 && j > 0) {
    const here = score[i * w + j]!
    if (here === score[(i - 1) * w + j]) i--
    else if (here === score[i * w + j - 1]) j--
    else {
      pairs.push([i - 1, j - 1])
      i--
      j--
    }
  }
  return pairs.reverse()
}

const sumLength = (tokens: readonly Token[]) => tokens.reduce((n, t) => n + t.text.length, 0)

/** 先頭と末尾で一致するトークンの数。同じトークンを先頭と末尾で二重に数えないよう、末尾は先頭を除いた範囲で数える。 */
function commonEnds(a: readonly Token[], b: readonly Token[]): { head: number; tail: number } {
  let head = 0
  while (head < a.length && head < b.length && a[head]!.text === b[head]!.text) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail]!.text === b[b.length - 1 - tail]!.text) tail++
  return { head, tail }
}

export type Range = { from: number; to: number }

/** 行の中で変えた部分の数の上限。超えたら、最初の変更から最後の変更までを 1 つにまとめる。描く要素の数を抑えるため。 */
export const MAX_CHANGES = 6
const SPAN_LIMIT = 40000

/**
 * 2 つの行で変わった部分の範囲（UTF-16 の位置）。片方にしかない部分は、もう片方では範囲を持たない。
 * 一致した部分に英数字が無ければ、その前後の変更を 1 つにまとめる。`a + b` → `x + y` で、`x` と `y` を別々に塗らず `x + y` をまとめて塗るため。
 */
export function lineChanges(before: string, after: string): { before: Range[]; after: Range[] } {
  const a = tokenize(before)
  const b = tokenize(after)
  const { head, tail } = commonEnds(a, b)
  const am = a.slice(head, a.length - tail)
  const bm = b.slice(head, b.length - tail)
  const pairs = matchTokens(am.map(t => t.text), bm.map(t => t.text), SPAN_LIMIT) ?? []
  type Hunk = { a: [number, number]; b: [number, number] }
  const hunks: Hunk[] = []
  let i = 0
  let j = 0
  for (const [pi, pj] of [...pairs, [am.length, bm.length] as const]) {
    if (pi > i || pj > j) {
      const last = hunks[hunks.length - 1]
      const gap = last === undefined ? '' : am.slice(last.a[1], i).map(t => t.text).join('')
      if (last !== undefined && !LETTER.test(gap)) hunks[hunks.length - 1] = { a: [last.a[0], pi], b: [last.b[0], pj] }
      else hunks.push({ a: [i, pi], b: [j, pj] })
    }
    i = pi + 1
    j = pj + 1
  }
  const ranges = (tokens: readonly Token[], spans: readonly [number, number][]): Range[] => {
    const found = spans
      .filter(([s, e]) => e > s)
      .map(([s, e]) => ({ from: tokens[s]!.at, to: tokens[e - 1]!.at + tokens[e - 1]!.text.length }))
    return found.length > MAX_CHANGES ? [{ from: found[0]!.from, to: found[found.length - 1]!.to }] : found
  }
  return { before: ranges(am, hunks.map(h => h.a)), after: ranges(bm, hunks.map(h => h.b)) }
}

const SIMILARITY_LIMIT = 10000

/** counts は、順序を見ずに数えるときに初めて作る。 */
type Measured = { tokens: Token[]; length: number; counts?: Map<string, number> }

const measure = (line: string): Measured => {
  const tokens = tokenize(line.trim())
  return { tokens, length: sumLength(tokens) }
}

const countsOf = (m: Measured) => {
  if (m.counts === undefined) {
    m.counts = new Map()
    for (const t of m.tokens) m.counts.set(t.text, (m.counts.get(t.text) ?? 0) + 1)
  }
  return m.counts
}

/**
 * 一致するトークンの文字数。n × m が SIMILARITY_LIMIT を超えるときは、順序を見ずに同じトークンを数える。
 * 順序を見ないときは、先頭と末尾を除かず行全体のトークンで数える。一致する先頭と末尾は両方の行に同数あるので、除いて数えても値は同じで、行ごとの数を使い回せる。
 */
function commonLength(x: Measured, y: Measured): number {
  const [a, b] = [x.tokens, y.tokens]
  const { head, tail } = commonEnds(a, b)
  const am = a.slice(head, a.length - tail)
  const bm = b.slice(head, b.length - tail)
  const pairs = matchTokens(am.map(t => t.text), bm.map(t => t.text), SIMILARITY_LIMIT)
  if (pairs !== null)
    return sumLength(a.slice(0, head)) + sumLength(a.slice(a.length - tail)) + pairs.reduce((n, [k]) => n + am[k]!.text.length, 0)
  const [small, large] = [countsOf(x), countsOf(y)].sort((p, q) => p.size - q.size) as [Map<string, number>, Map<string, number>]
  let common = 0
  for (const [text, count] of small) common += text.length * Math.min(count, large.get(text) ?? 0)
  return common
}

export const PAIR_THRESHOLD = 0.4
/** 短い方の行がこの割合以上残っていれば、似ている度合いが低くても対にする。行の後ろに文を足したときなど。 */
const KEPT_THRESHOLD = 0.8
/** 残った割合で対にするのは、短い方の行がこの文字数以上のときだけ。`}` のような短い行が長い行の一部と合うのを避ける。 */
const KEPT_MIN_LENGTH = 10
/** 空白だけの行どうしの似ている度合い。対にはするが、alignLines の合計で中身のある対を押しのけないよう小さくする。 */
const BLANK_LIKENESS = 0.01

function likenessOf(a: Measured, b: Measured): number {
  if (a.length + b.length === 0) return BLANK_LIKENESS
  const common = commonLength(a, b)
  const dice = (2 * common) / (a.length + b.length)
  const shorter = Math.min(a.length, b.length)
  const kept = shorter >= KEPT_MIN_LENGTH && common / shorter >= KEPT_THRESHOLD
  return dice >= PAIR_THRESHOLD || kept ? dice : 0
}

const likenessCache = new Map<string, number>()
const LIKENESS_CACHE_SIZE = 5000
/** 長い行の組はキャッシュしない。キーの文字列を作るだけで時間がかかるため。 */
const CACHED_LENGTH = 2000

function cachedLikeness(before: string, after: string, a: () => Measured, b: () => Measured): number {
  const key = before.length + after.length <= CACHED_LENGTH ? `${before}\0${after}` : null
  const hit = key === null ? undefined : likenessCache.get(key)
  if (hit !== undefined) return hit
  const result = likenessOf(a(), b())
  if (key === null) return result
  if (likenessCache.size >= LIKENESS_CACHE_SIZE) likenessCache.clear()
  likenessCache.set(key, result)
  return result
}

/**
 * 2 つの行を対にするときの似ている度合い（0〜1）。前後の空白を除き、一致するトークンの文字数の割合で測る。
 * 対にしないときは 0。
 */
export const likeness = (before: string, after: string): number =>
  cachedLikeness(before, after, () => measure(before), () => measure(after))

const BLOCK_LIMIT = 400

/**
 * 続く削除の行と追加の行のうち、似ている行どうしを順序を保って対にする（似ている度合いの合計が最大になる組）。
 * 行が多すぎるときは、同じ位置の行どうしを、似ていれば対にする。
 */
export function alignLines(dels: readonly string[], adds: readonly string[]): [number, number][] {
  const n = dels.length
  const m = adds.length
  if (n === 0 || m === 0) return []
  if (n * m > BLOCK_LIMIT)
    return Array.from({ length: Math.min(n, m) }, (_, k) => [k, k] as [number, number]).filter(
      ([k]) => likeness(dels[k]!, adds[k]!) > 0,
    )
  // 測る（トークンに分ける）のを行ごとに 1 度にする。組ごとに測ると、長い 1 行を相手の行の数だけ分けることになる。
  const measured = (lines: readonly string[]) => {
    const memo: (Measured | undefined)[] = []
    return (k: number) => (memo[k] ??= measure(lines[k]!))
  }
  const [del, add] = [measured(dels), measured(adds)]
  const sim = dels.map((d, i) => adds.map((a, j) => cachedLikeness(d, a, () => del(i), () => add(j))))
  const w = m + 1
  const score = new Float64Array((n + 1) * w)
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const s = sim[i - 1]![j - 1]!
      const skip = Math.max(score[(i - 1) * w + j]!, score[i * w + j - 1]!)
      score[i * w + j] = s > 0 ? Math.max(skip, score[(i - 1) * w + j - 1]! + s) : skip
    }
  const pairs: [number, number][] = []
  let i = n
  let j = m
  while (i > 0 && j > 0) {
    const here = score[i * w + j]!
    if (here === score[i * w + j - 1]) j--
    else if (here === score[(i - 1) * w + j]) i--
    else {
      pairs.push([i - 1, j - 1])
      i--
      j--
    }
  }
  return pairs.reverse()
}

/**
 * 左右に並べる順の行。対の行は同じ行に置き、対の間に余った削除と追加は前から順に同じ行に並べる（対ではない）。
 */
export function sideBySide(
  n: number,
  m: number,
  pairs: readonly (readonly [number, number])[],
): { del: number | null; add: number | null; paired: boolean }[] {
  const out: { del: number | null; add: number | null; paired: boolean }[] = []
  let i = 0
  let j = 0
  for (const [pi, pj] of [...pairs, [n, m] as const]) {
    for (let k = 0; k < Math.max(pi - i, pj - j); k++)
      out.push({ del: i + k < pi ? i + k : null, add: j + k < pj ? j + k : null, paired: false })
    if (pi < n && pj < m) out.push({ del: pi, add: pj, paired: true })
    i = pi + 1
    j = pj + 1
  }
  return out
}
