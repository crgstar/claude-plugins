import type { DiffStyle } from '../types'
import { graphemeList, graphemes, lineChanges, type Range } from './intraline'

export type StyleSpec = {
  id: DiffStyle
  /** 変更行の背景。キーの無い側は塗らない。 */
  line: { del?: string; add?: string }
  /** 行番号の後ろに色付きの + / - を置く */
  marker: boolean
  /** 削除と追加が対になる行で、変わった部分だけを塗る色。 */
  word?: { del: string; add: string }
}

// テーマ `dark-ansi` では差分の色が端末の ANSI 色になり、控えめな色のキーでも濃く出る。
// そのため hex を直接書く。背景より暗い色は灰色に沈む。
/** 端末の背景。画面から測った値。 */
export const TERMINAL_BG = '#282828'
const GREEN = '#2ea043'
const RED = '#f85149'

/** 色は #rrggbb 形式のみ。alpha は 0〜1。 */
export function blend(base: string, color: string, alpha: number): string {
  const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
  const [b, c] = [rgb(base), rgb(color)]
  return `#${b.map((v, i) => Math.round(v * (1 - alpha) + c[i]! * alpha).toString(16).padStart(2, '0')).join('')}`
}

const tint = (alpha: number) => ({ del: blend(TERMINAL_BG, RED, alpha), add: blend(TERMINAL_BG, GREEN, alpha) })

export const HATCH_COLOR = blend(TERMINAL_BG, '#ffffff', 0.1)

export const STYLES: readonly StyleSpec[] = [
  { id: 'soft', line: tint(0.15), marker: false },
  { id: 'faint', line: tint(0.08), marker: false },
  {
    id: 'word',
    line: tint(0.15),
    marker: false,
    word: tint(0.4),
  },
  { id: 'marker', line: {}, marker: true },
  { id: 'theme', line: { del: 'diffRemovedDimmed', add: 'diffAddedDimmed' }, marker: false },
]

export const DEFAULT_STYLE: DiffStyle = 'word'

export const isStyle = (v: unknown): v is DiffStyle => STYLES.some(s => s.id === v)

export const styleSpec = (id: DiffStyle): StyleSpec =>
  STYLES.find(s => s.id === id) ?? STYLES.find(s => s.id === DEFAULT_STYLE)!

/** plain は構文の色を付けずに描く部分。 */
export type Span = { text: string; changed: boolean; plain?: true }

export type Syntax = { comment: '//' | '#' | '--' | null }

const SLASH = 'js jsx mjs cjs ts tsx mts cts go rs c h cc cpp cxx hpp hh m mm java kt kts swift cs scala dart php groovy gradle proto zig jsonc json5 scss less sol vue svelte'
const HASH = 'py pyi sh bash zsh fish rb pl pm r yaml yml toml nix conf ex exs tf hcl ps1 jl cmake mk dockerfile makefile gemfile rakefile zshrc bashrc profile'
const DASH = 'sql lua hs'
const PROSE = new Set(['md', 'markdown', 'mdx', 'txt', 'rst', 'adoc', 'org', 'tex'])
const SYNTAXES = new Map<string, Syntax>([
  ...SLASH.split(' ').map(x => [x, { comment: '//' }] as const),
  ...HASH.split(' ').map(x => [x, { comment: '#' }] as const),
  ...DASH.split(' ').map(x => [x, { comment: '--' }] as const),
])

/**
 * ファイルの拡張子から、文字列と行コメントの書き方を返す。文章のファイル（PROSE）は null。
 * 行コメントの書き方を知らない種類は comment が null になり、文字列だけを扱う。
 */
export function syntaxOf(path: string): Syntax | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase().replace(/^\./, '')
  const dot = name.lastIndexOf('.')
  const key = dot > 0 ? name.slice(dot + 1) : name
  if (PROSE.has(key)) return null
  return SYNTAXES.get(key) ?? { comment: null }
}

const startsComment = (gs: readonly string[], k: number, comment: Syntax['comment']) =>
  comment === '//'
    ? gs[k] === '/' && gs[k + 1] === '/'
    : comment === '--'
      ? gs[k] === '-' && gs[k + 1] === '-'
      : comment === '#' && gs[k] === '#' && (k === 0 || /^\s$/.test(gs[k - 1]!))

/** 行の中の文字列（' " `）と行コメントの範囲。閉じていない文字列とコメントは行末まで。 */
export function literalRegions(text: string, syntax: Syntax): Range[] {
  const gs = graphemeList(text)
  const out: Range[] = []
  let open: { from: number; quote: string } | null = null
  let at = 0
  for (let k = 0; k < gs.length; k++) {
    const g = gs[k]!
    if (open !== null) {
      if (g === '\\' && k + 1 < gs.length) {
        at += g.length + gs[k + 1]!.length
        k++
        continue
      }
      if (g === open.quote) {
        out.push({ from: open.from, to: at + g.length })
        open = null
      }
    } else if (g === '"' || g === "'" || g === '`') open = { from: at, quote: g }
    else if (startsComment(gs, k, syntax.comment)) {
      out.push({ from: at, to: text.length })
      return out
    }
    at += g.length
  }
  if (open !== null) out.push({ from: open.from, to: text.length })
  return out
}

/**
 * 変わった部分で行を切った部分の並び。部分は別の Code 要素になり、構文の色が部分ごとに独立して付く。
 * そのため文字列やコメントの途中で切ると、後ろの部分の色がずれる。途中で切る文字列とコメントは、構文の色を付けずに描く。
 */
function toSpans(text: string, changed: readonly Range[], syntax: Syntax | null): Span[] {
  const cuts = changed.flatMap(r => [r.from, r.to])
  const plain = (syntax === null ? [] : literalRegions(text, syntax)).filter(r => cuts.some(c => c > r.from && c < r.to))
  const points = [...new Set([0, text.length, ...cuts, ...plain.flatMap(r => [r.from, r.to])])].sort((x, y) => x - y)
  const spans: Span[] = []
  for (let k = 0; k + 1 < points.length; k++) {
    const [from, to] = [points[k]!, points[k + 1]!]
    if (to <= from) continue
    const isChanged = changed.some(r => r.from <= from && to <= r.to)
    const isPlain = plain.some(r => r.from <= from && to <= r.to)
    const last = spans[spans.length - 1]
    if (last !== undefined && last.changed === isChanged && (last.plain ?? false) === isPlain) last.text += text.slice(from, to)
    else spans.push({ text: text.slice(from, to), changed: isChanged, ...(isPlain ? { plain: true as const } : {}) })
  }
  return spans
}

const spanCache = new Map<string, { before: Span[]; after: Span[] }>()
const SPAN_CACHE_SIZE = 2000

/**
 * 削除と追加が対になる 2 つの行を、変わった部分とそれ以外の部分に分ける。
 * 見積もりと描画が同じ行の組を分けるので、結果を行の組ごとにキャッシュする。
 */
export function wordSpans(before: string, after: string, path = ''): { before: Span[]; after: Span[] } {
  const key = `${path}\0${before}\0${after}`
  const hit = spanCache.get(key)
  if (hit !== undefined) return hit
  const changes = lineChanges(before, after)
  const syntax = syntaxOf(path)
  const result = { before: toSpans(before, changes.before, syntax), after: toSpans(after, changes.after, syntax) }
  if (spanCache.size >= SPAN_CACHE_SIZE) spanCache.clear()
  spanCache.set(key, result)
  return result
}

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/

// 書記素の全文字が結合文字・書式文字・制御文字のときだけ 0 列。先頭の文字だけで判定すると、後ろの文字と 1 つの書記素になる前置きの書式文字（U+0600 等）を含む書記素全体が 0 列になる。
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}]+$/u
// tsconfig は Claude Code が配るものを継承していて target を変えられず、ES2024 より前なので、v フラグの正規表現リテラルが型検査を通らない。
const EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v')

const isWide = (code: number) =>
  (code >= 0x1100 && code <= 0x115f) ||
  (code >= 0x2e80 && code <= 0xa4cf) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe30 && code <= 0xfe4f) ||
  (code >= 0xff00 && code <= 0xff60) ||
  (code >= 0xffe0 && code <= 0xffe6) ||
  (code >= 0x20000 && code <= 0x3fffd)

/** 端末で使う列数。全角と絵文字は 2 列、結合文字と制御文字は 0 列。 */
export function cellWidth(text: string): number {
  if (PRINTABLE_ASCII.test(text)) return text.length
  let width = 0
  for (const { segment } of graphemes.segment(text)) {
    if (ZERO_WIDTH.test(segment)) continue
    width += EMOJI.test(segment) || isWide(segment.codePointAt(0)!) ? 2 : 1
  }
  return width
}

export const expandTabs = (text: string) => text.replace(/\t/g, '    ')

export function numberWidth(numbers: readonly number[]): number {
  return Math.max(1, ...numbers.map(n => String(n).length))
}
