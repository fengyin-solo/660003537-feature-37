// SQL 分段解析：把长 SQL 按子句（SELECT/FROM/WHERE/JOIN/子查询/CTE 等）切分为可折叠、可导航的段
// 纯函数实现，不依赖 Monaco，便于单测

export type SegmentKind = 'clause' | 'join' | 'cte' | 'subquery'

export interface SqlSegment {
  kind: SegmentKind
  /** 展示用标签，如 SELECT / LEFT JOIN / CTE: active_users / 子查询 */
  label: string
  /** 起始行（1-based） */
  line: number
  /** 段结束行（1-based，含），用于折叠范围与“当前所在段”判断 */
  endLine: number
  /** 括号嵌套深度，0 为顶层 */
  depth: number
}

export interface FoldingRange {
  start: number
  end: number
}

const CLAUSE_RE = /^\s*(SELECT|FROM|WHERE|GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|OFFSET|UNION(?:\s+ALL)?|EXCEPT|INTERSECT|WITH|INSERT\s+INTO|UPDATE|DELETE\s+FROM|SET|VALUES|RETURNING)\b/i
const JOIN_RE = /^\s*((?:(?:LEFT|RIGHT|FULL|CROSS|INNER)(?:\s+OUTER)?\s+)?JOIN)\b/i
const CTE_RE = /^\s*([a-zA-Z_]\w*)\s+AS\s*\(\s*(?:--.*)?$/i

/** 去掉行内字符串字面量与 -- 注释，避免括号计数被干扰 */
function stripLine(line: string): string {
  return line.replace(/'([^']|'')*'/g, "''").replace(/--.*$/, '')
}

function parenDelta(line: string): number {
  let d = 0
  for (const ch of stripLine(line)) {
    if (ch === '(') d++
    else if (ch === ')') d--
  }
  return d
}

function normalizeKeyword(kw: string): string {
  return kw.replace(/\s+/g, ' ').toUpperCase()
}

/**
 * 解析 SQL，返回分段列表（按行号升序）。
 * 段的 endLine 由“下一个同级或更高级段的前一行”或所在括号块的收尾决定。
 */
export function computeSegments(sql: string): SqlSegment[] {
  const lines = sql.split('\n')
  const n = lines.length
  // depthAfter[i]：第 i 行（0-based）处理完后的括号深度
  const depthAfter: number[] = new Array(n)
  let depth = 0
  for (let i = 0; i < n; i++) {
    depth += parenDelta(lines[i])
    depthAfter[i] = depth
  }

  interface Raw { kind: SegmentKind; label: string; line: number; depth: number }
  const raw: Raw[] = []

  for (let i = 0; i < n; i++) {
    const text = lines[i]
    if (!text.trim()) continue
    const d = i === 0 ? 0 : depthAfter[i - 1]

    const cte = text.match(CTE_RE)
    const seenWith = raw.some(r => r.kind === 'cte' || r.label === 'WITH')
    const mainStarted = raw.some(r => r.kind === 'clause' && r.label !== 'WITH' && r.depth === 0)
    if (cte && seenWith && !mainStarted) {
      raw.push({ kind: 'cte', label: `CTE: ${cte[1]}`, line: i + 1, depth: d })
      continue
    }
    const clause = text.match(CLAUSE_RE)
    if (clause) {
      const kw = normalizeKeyword(clause[1])
      // WITH name AS ( —— CTE 名与 WITH 同行
      if (kw === 'WITH') {
        const inline = text.match(/\bWITH\s+([a-zA-Z_]\w*)\s+AS\s*\(/i)
        if (inline) {
          raw.push({ kind: 'cte', label: `CTE: ${inline[1]}`, line: i + 1, depth: d })
          continue
        }
      }
      raw.push({ kind: 'clause', label: kw, line: i + 1, depth: d })
      continue
    }
    const join = text.match(JOIN_RE)
    if (join) {
      raw.push({ kind: 'join', label: normalizeKeyword(join[1]), line: i + 1, depth: d })
      continue
    }
    // 行尾开括号且下一非空行是 SELECT → 子查询块
    if (stripLine(text).trimEnd().endsWith('(')) {
      for (let j = i + 1; j < n; j++) {
        if (!lines[j].trim()) continue
        if (/^\s*SELECT\b/i.test(lines[j])) {
          raw.push({ kind: 'subquery', label: '子查询', line: i + 1, depth: d })
        }
        break
      }
    }
  }

  // 计算每段 endLine：下一个 depth <= 本段 depth 的段的前一行；
  // 否则为所在括号块的收尾行（depthAfter 首次低于本段深度的行），顶层则到最后一行
  return raw.map((seg, idx) => {
    let end = n
    for (let k = idx + 1; k < raw.length; k++) {
      if (raw[k].depth <= seg.depth) { end = raw[k].line - 1; break }
    }
    if (seg.depth > 0) {
      for (let i = seg.line; i < n; i++) {
        if (depthAfter[i] < seg.depth) { end = Math.min(end, i + 1); break }
      }
    }
    return { ...seg, endLine: Math.max(seg.line, end) }
  })
}

/** 由分段生成 Monaco 折叠范围（start < end），并补充多行括号块折叠 */
export function computeFoldingRanges(sql: string, segments: SqlSegment[]): FoldingRange[] {
  const lines = sql.split('\n')
  const ranges = new Map<number, FoldingRange>()
  const add = (start: number, end: number) => {
    if (end <= start) return
    const prev = ranges.get(start)
    if (!prev || prev.end < end) ranges.set(start, { start, end })
  }

  // 子句段折叠：折叠后段首行（关键字行）保持可见
  for (const s of segments) add(s.line, s.endLine)

  // 多行括号块折叠（子查询、IN 列表、函数参数等）
  const stack: number[] = []
  for (let i = 0; i < lines.length; i++) {
    for (const ch of stripLine(lines[i])) {
      if (ch === '(') stack.push(i + 1)
      else if (ch === ')') {
        const open = stack.pop()
        if (open !== undefined) add(open, i + 1)
      }
    }
  }
  return [...ranges.values()].sort((a, b) => a.start - b.start)
}

/** 光标所在行 → 当前段索引（最后一个 line <= cursor 且 endLine >= cursor 的段），无则 -1 */
export function segmentAtLine(segments: SqlSegment[], cursorLine: number): number {
  let best = -1
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]
    if (s.line <= cursorLine && cursorLine <= s.endLine) best = i
  }
  return best
}
