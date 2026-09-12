<template>
  <div>
    <!-- 大纲导航条：点击直达对应子句 -->
    <div v-if="segments.length" class="flex flex-wrap items-center gap-1 mb-2">
      <button
        v-for="(seg, i) in segments" :key="i"
        @click="jumpTo(seg)"
        :title="`跳转到第 ${seg.line} 行`"
        :class="[
          'px-1.5 py-0.5 rounded text-[11px] font-mono border transition-colors',
          kindClass[seg.kind],
          i === activeIdx ? 'ring-1 ring-cyan-400 bg-slate-700' : 'bg-slate-900 hover:bg-slate-700'
        ]"
      >{{ seg.depth > 0 ? '↳ ' : '' }}{{ seg.label }}<span class="text-slate-500">:{{ seg.line }}</span></button>
      <span class="flex-1"></span>
      <button @click="foldAll" class="px-1.5 py-0.5 rounded text-[11px] border border-slate-600 text-slate-400 bg-slate-900 hover:bg-slate-700">全部折叠</button>
      <button @click="unfoldAll" class="px-1.5 py-0.5 rounded text-[11px] border border-slate-600 text-slate-400 bg-slate-900 hover:bg-slate-700">全部展开</button>
    </div>
    <div ref="editorEl" class="h-80 border border-slate-600 rounded overflow-hidden"></div>
    <div class="mt-1 text-[11px] text-slate-600">点击大纲标签或行号槽 ▸ 折叠/展开 · Ctrl+Shift+[ 折叠当前段 · Ctrl+G 跳转行号</div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import { computeSegments, computeFoldingRanges, segmentAtLine, type SqlSegment } from '../utils/sqlSegments'

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()

// Monaco worker（SQL 仅需通用 editor worker）
self.MonacoEnvironment = { getWorker: () => new editorWorker() }

// 主题与折叠 provider 全局只注册一次（避免 HMR 重复注册）
let initialized = (globalThis as any).__sqlEditorInit as boolean
if (!initialized) {
  ;(globalThis as any).__sqlEditorInit = true
  monaco.editor.defineTheme('sql-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword.sql', foreground: '22d3ee', fontStyle: 'bold' },
      { token: 'string.sql', foreground: '86efac' },
      { token: 'number.sql', foreground: 'c084fc' },
    ],
    colors: { 'editor.background': '#0f172a' },
  })
  monaco.languages.registerFoldingRangeProvider('sql', {
    provideFoldingRanges(model) {
      const sql = model.getValue()
      return computeFoldingRanges(sql, computeSegments(sql))
    },
  })
}

const editorEl = ref<HTMLDivElement | null>(null)
const segments = ref<SqlSegment[]>([])
const activeIdx = ref(-1)

const kindClass: Record<SqlSegment['kind'], string> = {
  clause: 'border-cyan-800 text-cyan-400',
  join: 'border-orange-800 text-orange-400',
  cte: 'border-purple-800 text-purple-400',
  subquery: 'border-green-800 text-green-400',
}

let editor: monaco.editor.IStandaloneCodeEditor | null = null

function refreshSegments() {
  if (!editor) return
  const sql = editor.getValue()
  segments.value = computeSegments(sql)
}

function jumpTo(seg: SqlSegment) {
  if (!editor) return
  editor.revealLineInCenter(seg.line)
  editor.setPosition({ lineNumber: seg.line, column: 1 })
  editor.focus()
}

function foldAll() { editor?.trigger('toolbar', 'editor.foldAll', null) }
function unfoldAll() { editor?.trigger('toolbar', 'editor.unfoldAll', null) }

onMounted(() => {
  editor = monaco.editor.create(editorEl.value!, {
    value: props.modelValue,
    language: 'sql',
    theme: 'sql-dark',
    fontSize: 13,
    lineNumbers: 'on',
    folding: true,
    foldingHighlight: true,
    showFoldingControls: 'always',
    minimap: { enabled: true, maxColumn: 60 },
    automaticLayout: true,
    scrollBeyondLastLine: false,
    tabSize: 2,
    padding: { top: 8 },
    renderLineHighlight: 'line',
  })

  editor.onDidChangeModelContent(() => {
    emit('update:modelValue', editor!.getValue())
    refreshSegments()
  })
  editor.onDidChangeCursorPosition((e) => {
    activeIdx.value = segmentAtLine(segments.value, e.position.lineNumber)
  })
  refreshSegments()
})

// 外部切换模板时同步进编辑器
watch(() => props.modelValue, (v) => {
  if (editor && v !== editor.getValue()) editor.setValue(v)
})

onBeforeUnmount(() => {
  editor?.getModel()?.dispose()
  editor?.dispose()
  editor = null
})
</script>
