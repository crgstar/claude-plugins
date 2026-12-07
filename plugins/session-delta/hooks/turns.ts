import type { OverviewHunk } from '../types'
import { addedHunks, isHunk, newSpan, oldSpan } from './diff'

type ToolUseLike = { tool_use_id?: string; tool: string; result?: unknown; isError?: true }
type MessageLike = {
  role: 'user' | 'assistant'
  text: string
  uuid?: string
  toolUses?: readonly ToolUseLike[]
  toolResults?: readonly unknown[]
}

/** note は差分の本文を出せない理由か、ファイルを消したこと。 */
export type TurnNote = 'binary' | 'tooLarge' | 'unavailable' | 'deleted'
export type TurnFile = { path: string; hunks: OverviewHunk[]; note?: TurnNote }
/** ターンの中の変更を起きた順に並べたもの。file は Edit / Write の結果、bash は Bash で変わったファイルを保存した呼び出しの tool_use_id。 */
export type TurnPart = { file: TurnFile } | { bash: string }
export type Turn = { id: string; preview: string; parts: TurnPart[] }

const PREVIEW_CHARS = 30

function fileOfResult(result: unknown): TurnFile | null {
  if (typeof result !== 'object' || result === null) return null
  const r = result as { filePath?: unknown; structuredPatch?: unknown; type?: unknown; content?: unknown; staged?: unknown }
  if (typeof r.filePath !== 'string' || r.staged === true) return null
  const hunks = Array.isArray(r.structuredPatch) ? r.structuredPatch.filter(isHunk) : []
  if (hunks.length > 0) return { path: r.filePath, hunks: hunks.map(h => ({ ...h, lines: [...h.lines] })) }
  if (r.type !== 'create' || typeof r.content !== 'string') return null
  return { path: r.filePath, hunks: addedHunks(r.content) }
}

/**
 * ターンの区切りは人が打ったメッセージ（ツールの結果を除く）。
 * id は区切りのメッセージの uuid で、読む範囲の先頭がずれても同じターンを指す。uuid が無いときだけ並びの位置を使う。
 * bashIds は、Bash で変わったファイルを保存した呼び出しの tool_use_id。Bash の呼び出しはこれにあるものだけ載せる。
 */
export function buildTurns(messages: readonly MessageLike[], bashIds: ReadonlySet<string> = new Set()): Turn[] {
  const starts = messages.flatMap((m, i) =>
    m.role === 'user' && (m.toolResults === undefined || m.toolResults.length === 0) && m.text !== '' ? [i] : [],
  )
  const turns = starts.map((start, n) => {
    const slice = messages.slice(start, starts[n + 1])
    const chars = [...slice[0]!.text.replace(/\s+/g, ' ').trim()]
    const preview = chars.length <= PREVIEW_CHARS ? chars.join('') : `${chars.slice(0, PREVIEW_CHARS - 1).join('')}…`
    const parts: TurnPart[] = []
    for (const m of slice) {
      if (m.role !== 'assistant') continue
      for (const use of m.toolUses ?? []) {
        if (use.tool === 'Bash') {
          if (use.tool_use_id !== undefined && bashIds.has(use.tool_use_id)) parts.push({ bash: use.tool_use_id })
          continue
        }
        if ((use.tool !== 'Edit' && use.tool !== 'Write') || use.isError === true) continue
        const file = fileOfResult(use.result)
        if (file !== null) parts.push({ file })
      }
    }
    return { id: slice[0]!.uuid ?? `#${n + 1}`, preview, parts }
  })
  return turns.filter(t => t.parts.length > 0).reverse()
}

/**
 * ターンの変更をファイルごとにまとめる。同じファイルのハンクは起きた順に続け、note は最後の変更のものにする。
 * bashFiles に無い Bash の呼び出し（保存した差分が読めなかったもの）は飛ばす。
 */
export function turnFiles(parts: readonly TurnPart[], bashFiles: ReadonlyMap<string, readonly TurnFile[]>): TurnFile[] {
  const byPath = new Map<string, TurnFile>()
  for (const part of parts)
    for (const file of 'file' in part ? [part.file] : (bashFiles.get(part.bash) ?? [])) {
      const seen = byPath.get(file.path)
      byPath.set(
        file.path,
        seen === undefined
          ? file
          : { path: file.path, hunks: [...seen.hunks, ...file.hunks], ...(file.note === undefined ? {} : { note: file.note }) },
      )
    }
  return [...byPath.values()]
}

const ASK_MAX_LINES = 400
const UNSAFE_NAME = /[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

/** 見えない文字や < > を含むパスは「a file」と書く。ファイル名に書かれた文が、プロンプトへの指示として読まれるのを防ぐため。 */
export function askText(path: string, hunks: readonly OverviewHunk[]): string {
  const name = UNSAFE_NAME.test(path) ? 'a file' : path
  const lines: string[] = []
  for (const h of hunks) {
    lines.push(`@@ -${h.oldStart},${oldSpan(h)} +${h.newStart},${newSpan(h)} @@`, ...h.lines)
  }
  const cut = lines.length > ASK_MAX_LINES
  return [
    `The user attached the diff of ${name} from the diff pane to this prompt:`,
    ...lines.slice(0, ASK_MAX_LINES),
    ...(cut ? [`… (${lines.length - ASK_MAX_LINES} more lines not attached)`] : []),
  ].join('\n')
}
