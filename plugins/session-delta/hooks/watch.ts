import type { CoreEngineInterface } from 'claude-code'

import type { OverviewHunk } from '../types'
import { addedHunks, fileLines, isHunk } from './diff'
import { parseHunks } from './sources'
import { MAX_BASE_BYTES, placeOf } from './touches'
import type { TurnFile, TurnNote } from './turns'

type Engine = Pick<CoreEngineInterface, 'fs' | 'process'>

/** 中身を覚えておくファイルの数と、覚えた中身の文字数の合計の上限。超えたら、最も長く触っていないファイルから忘れる。 */
export const KNOWN_MAX_FILES = 200
export const KNOWN_MAX_CHARS = 16_000_000
/** 1 つのコマンドから拾うパスの数の上限。 */
export const COMMAND_PATHS_MAX = 32

/** ファイルの大きさと更新時刻。どちらかが変わったら中身を読み直す。 */
export type FileSig = { size: number; mtimeMs: number }
/** text が null のときは、中身を比べられない理由を note に持つ。 */
export type Remembered = { sig: FileSig; text: string } | { sig: FileSig; text: null; note: Exclude<TurnNote, 'deleted'> }

// 更新時刻は ms 未満を切り捨てて比べる。フォルダの一覧と stat で、ms 未満の桁の持ち方が揃うとは限らないため。
export const sameSig = (a: FileSig | null, b: FileSig | null): boolean =>
  a === null || b === null ? a === b : a.size === b.size && Math.trunc(a.mtimeMs) === Math.trunc(b.mtimeMs)

/** 同じフォルダのパスがこの数以上あれば、1 つずつ stat せず、フォルダの一覧から大きさと更新時刻を取る。 */
export const LIST_FROM = 4

/** パスを、フォルダの一覧で調べるもの（フォルダごと）と、1 つずつ stat するものに分ける。 */
export function splitByDir(paths: readonly string[], listFrom = LIST_FROM): { dirs: Map<string, string[]>; single: string[] } {
  const byDir = new Map<string, string[]>()
  for (const path of paths) {
    const dir = path.slice(0, path.lastIndexOf('/')) || '/'
    byDir.set(dir, [...(byDir.get(dir) ?? []), path])
  }
  const dirs = new Map([...byDir].filter(([, inDir]) => inDir.length >= listFrom))
  return { dirs, single: [...byDir].flatMap(([, inDir]) => (inDir.length >= listFrom ? [] : inDir)) }
}

/** このセッションで触ったファイルの、最後に見た中身。Bash がファイルを変えたかを、実行の前後でこれと比べて見分ける。 */
export class KnownFiles {
  private readonly files = new Map<string, Remembered>()
  private chars = 0

  constructor(
    private readonly maxFiles = KNOWN_MAX_FILES,
    private readonly maxChars = KNOWN_MAX_CHARS,
  ) {}

  get(path: string): Remembered | undefined {
    return this.files.get(path)
  }

  paths(): string[] {
    return [...this.files.keys()]
  }

  /** 覚え直したファイルは、最も新しく触ったものとして並びの末尾に移す。 */
  set(path: string, entry: Remembered): void {
    this.delete(path)
    this.files.set(path, entry)
    this.chars += entry.text?.length ?? 0
    for (const [oldest, held] of this.files) {
      if (this.files.size <= this.maxFiles && this.chars <= this.maxChars) break
      if (oldest === path) continue
      this.files.delete(oldest)
      this.chars -= held.text?.length ?? 0
    }
  }

  delete(path: string): void {
    const held = this.files.get(path)
    if (held === undefined) return
    this.files.delete(path)
    this.chars -= held.text?.length ?? 0
  }

  clear(): void {
    this.files.clear()
    this.chars = 0
  }
}

// パスの直前に来てよい文字。: を入れないのは、https://host/... の // 以降を拾わないため。
const PATH_IN_COMMAND = /(?<=^|[\s'"`=(;|&<>])(?:~|\$HOME|\$\{HOME\})?\/[^\s'"`;|&<>()$*?[\]{}\\]+/g

/** . と .. を解いた絶対パス。ルートより上に出るものは null。 */
export function normalizePath(path: string): string | null {
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
    } else out.push(part)
  }
  return out.length === 0 ? null : `/${out.join('/')}`
}

/**
 * コマンドの文字列に出てくる絶対パス（~/ と $HOME/ で始まるものを含む）を、出てきた順に重ねずに返す。
 * ワイルドカードや変数を含むパスは、その手前で切れる。
 */
export function commandPaths(command: string, home: string, max = COMMAND_PATHS_MAX): string[] {
  const found = new Set<string>()
  for (const [raw] of command.matchAll(PATH_IN_COMMAND)) {
    const trimmed = raw.replace(/[.,:]+$/, '')
    const homed = trimmed.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/)/, home)
    if (!homed.startsWith('/') || homed.startsWith('//')) continue
    const path = normalizePath(homed)
    if (path !== null) found.add(path)
    if (found.size >= max) break
  }
  return [...found]
}

export const removedHunks = (text: string): OverviewHunk[] => {
  const lines = fileLines(text)
  return lines.length === 0 ? [] : [{ oldStart: 1, newStart: 0, lines: lines.map(l => `-${l}`) }]
}

/** Bash を実行する直前の 1 ファイルの状態。sig が null なら、ファイルが無かった。 */
export type Before = { path: string; sig: FileSig | null; held: Remembered | null }

/**
 * 実行の前後の状態から、そのファイルの変更を 1 件にする。変わっていなければ null。
 * after は実行後に読んだ状態で、hunks は前後の中身が両方あるときに差分を取った結果（取れなければ null）。
 */
export function bashChange(before: Before, after: Remembered | null, hunks: OverviewHunk[] | null): TurnFile | null {
  const { path, held } = before
  const noBody = (note: TurnNote): TurnFile => ({ path, hunks: [], note })
  if (after === null) {
    if (before.sig === null) return null
    return held === null || held.text === null ? noBody('deleted') : { path, hunks: removedHunks(held.text), note: 'deleted' }
  }
  if (after.text === null) return noBody(after.note)
  if (before.sig === null) return { path, hunks: addedHunks(after.text) }
  if (held === null) return noBody('unavailable')
  if (held.text === null) return noBody(held.note)
  if (held.text === after.text) return null
  return hunks === null || hunks.length === 0 ? noBody('unavailable') : { path, hunks }
}

async function sigOf($: Engine, path: string): Promise<FileSig | null> {
  const stat = await $.fs.stat(path).catch(() => null)
  return stat === null || stat.kind !== 'file' ? null : { size: stat.size, mtimeMs: stat.mtimeMs }
}

/**
 * 多くのパスの状態をまとめて取る。一覧に載らない形（リンク等）や一覧を読めないフォルダは、1 つずつ stat する。
 * 一覧に名前が無いパスも stat する。大文字小文字や Unicode の正規化（NFC / NFD）だけが違う名前は、一覧では引けないため。
 */
async function sigsOf($: Engine, paths: readonly string[]): Promise<Map<string, FileSig | null>> {
  const { dirs, single } = splitByDir(paths)
  const sigs = new Map<string, FileSig | null>()
  const statEach = (some: readonly string[]) => Promise.all(some.map(async p => void sigs.set(p, await sigOf($, p))))
  await Promise.all([
    statEach(single),
    ...[...dirs].map(async ([dir, inDir]) => {
      const entries = await $.fs.list(dir).catch(() => null)
      if (entries === null) return statEach(inDir)
      const byName = new Map(entries.map(e => [e.name, e]))
      const rest: string[] = []
      for (const path of inDir) {
        const entry = byName.get(path.slice(dir === '/' ? 1 : dir.length + 1))
        if (entry !== undefined && entry.kind === 'file' && !entry.isLink) sigs.set(path, { size: entry.size, mtimeMs: entry.mtimeMs })
        else rest.push(path)
      }
      await statEach(rest)
    }),
  ])
  return sigs
}

async function readRemembered($: Engine, sig: FileSig, path: string): Promise<Remembered> {
  if (sig.size > MAX_BASE_BYTES) return { sig, text: null, note: 'tooLarge' }
  const text = await $.fs.read(path).catch(() => null)
  if (typeof text !== 'string') return { sig, text: null, note: 'unavailable' }
  return text.includes('\0') ? { sig, text: null, note: 'binary' } : { sig, text }
}

/** いまの中身を覚える。Read / Edit / Write のあとに呼ぶ。ファイルが無ければ忘れる。 */
export async function remember($: Engine, known: KnownFiles, path: string): Promise<void> {
  const sig = await sigOf($, path)
  if (sig === null) return known.delete(path)
  if (sameSig(known.get(path)?.sig ?? null, sig)) return
  known.set(path, await readRemembered($, sig, path))
}

/**
 * Bash を実行する直前に、覚えているファイルと、コマンドに出てくる絶対パスのファイルの状態を取る。
 * 覚えた後に Bash の外（エディタ等）で変わったファイルは、ここで読み直す。その変更を Bash の変更に数えないため。
 */
export async function watchBefore($: Engine, known: KnownFiles, command: string, home: string): Promise<Before[]> {
  const paths = [...new Set([...known.paths(), ...commandPaths(command, home)])]
  const sigs = await sigsOf($, paths)
  return Promise.all(
    paths.map(async (path): Promise<Before> => {
      const sig = sigs.get(path) ?? null
      if (sig === null) {
        known.delete(path)
        return { path, sig, held: null }
      }
      const seen = known.get(path)
      if (seen !== undefined && sameSig(seen.sig, sig)) return { path, sig, held: seen }
      const held = await readRemembered($, sig, path)
      known.set(path, held)
      return { path, sig, held }
    }),
  )
}

async function diffHunks($: Engine, before: string, path: string): Promise<OverviewHunk[] | null> {
  const ran = await $.process
    .run(['diff', '-u', '--label', 'before', '--label', 'after', '-', path], { stdin: before })
    .catch(() => null)
  return ran === null || ran.exitCode > 1 ? null : parseHunks(ran.stdout.split('\n'))
}

/** Bash を実行した直後に、watchBefore で取った状態と比べて変わったファイルを返し、覚えた中身を新しくする。 */
export async function watchAfter($: Engine, known: KnownFiles, befores: readonly Before[]): Promise<TurnFile[]> {
  const sigs = await sigsOf($, befores.map(b => b.path))
  const changes = await Promise.all(
    befores.map(async before => {
      const sig = sigs.get(before.path) ?? null
      if (sameSig(before.sig, sig)) return null
      if (sig === null) {
        known.delete(before.path)
        return bashChange(before, null, null)
      }
      const after = await readRemembered($, sig, before.path)
      known.set(before.path, after)
      const old = before.held?.text ?? null
      const hunks = old !== null && after.text !== null && old !== after.text ? await diffHunks($, old, before.path) : null
      return bashChange(before, after, hunks)
    }),
  )
  return changes.filter((c): c is TurnFile => c !== null)
}

const TOOL_USE_ID = /^[A-Za-z0-9_-]{1,128}$/
const NOTES: readonly string[] = ['binary', 'tooLarge', 'unavailable', 'deleted']

/** 保存した 1 回分を読む。形の合わないファイルは捨てる。 */
export function parseBashEdit(text: string): TurnFile[] | null {
  try {
    const value = JSON.parse(text) as { files?: unknown }
    if (!Array.isArray(value.files)) return null
    return value.files.flatMap((f: unknown) => {
      if (typeof f !== 'object' || f === null) return []
      const { path, hunks, note } = f as { path?: unknown; hunks?: unknown; note?: unknown }
      if (typeof path !== 'string' || !Array.isArray(hunks) || !hunks.every(isHunk)) return []
      if (note !== undefined && !(typeof note === 'string' && NOTES.includes(note))) return []
      return [{ path, hunks: hunks as OverviewHunk[], ...(note === undefined ? {} : { note: note as TurnNote }) }]
    })
  } catch {
    return null
  }
}

/** Bash の 1 回の呼び出しで変わったファイルを、呼び出しの tool_use_id の名前で保存する。 */
export async function saveBashEdit($: Engine, toolUseId: string, files: readonly TurnFile[]): Promise<void> {
  const place = await placeOf($, 'bash-edits')
  if (place === null || files.length === 0 || !TOOL_USE_ID.test(toolUseId)) return
  await $.fs.write(`${place.root}/${place.session}/${toolUseId}.json`, JSON.stringify({ files }))
}

/** このセッションで Bash の変更を保存した呼び出しの tool_use_id。 */
export async function listBashEdits($: Engine): Promise<Set<string>> {
  const place = await placeOf($, 'bash-edits')
  if (place === null) return new Set()
  const entries = await $.fs.list(`${place.root}/${place.session}`).catch(() => [])
  return new Set(entries.flatMap(e => (e.name.endsWith('.json') ? [e.name.slice(0, -'.json'.length)] : [])).filter(id => TOOL_USE_ID.test(id)))
}

export async function readBashEdit($: Engine, toolUseId: string): Promise<TurnFile[]> {
  const place = await placeOf($, 'bash-edits')
  if (place === null || !TOOL_USE_ID.test(toolUseId)) return []
  const text = await $.fs.read(`${place.root}/${place.session}/${toolUseId}.json`).catch(() => null)
  return (typeof text === 'string' ? parseBashEdit(text) : null) ?? []
}
