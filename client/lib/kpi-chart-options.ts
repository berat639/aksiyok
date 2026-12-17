export type KpiChartOption =
  | 'line' | 'area' | 'bar' | 'step' | 'spark' | 'heat'
  | 'donut' | 'pie' | 'hbar' | 'radar' | 'blocks' | 'stack'
  | 'gauge' | 'ring' | 'progress' | 'segments' | 'number' | 'table'

interface ChartCard {
  kind: 'time' | 'breakdown' | 'goal'
  sourceId: string
  dateRange?: string
  groupByColumnId?: string | null
  aggregation?: 'count' | 'sum' | 'avg'
  targetValue?: number | null
  alert?: unknown
}

interface ChartSource {
  columns: readonly { id: string; fieldType: string }[]
}

const TIME: KpiChartOption[] = ['number', 'area', 'line', 'bar', 'step', 'spark', 'heat', 'table']
const BREAKDOWN: KpiChartOption[] = ['donut', 'pie', 'hbar', 'bar', 'radar', 'blocks', 'stack', 'number', 'table']
const GOAL: KpiChartOption[] = ['gauge', 'ring', 'progress', 'segments', 'number', 'table']
const SNAPSHOTS = new Set(['builtin:assistant_live', 'builtin:stock', 'builtin:staff', 'local:offerings'])

export function kpiBreakdownShowsShares(card: ChartCard, source?: ChartSource): boolean {
  const group = source?.columns.find(column => column.id === card.groupByColumnId)
  return card.aggregation !== 'avg' && Boolean(group && ['select', 'boolean'].includes(group.fieldType))
}

export function kpiChartOptions(card: ChartCard, source?: ChartSource): KpiChartOption[] {
  if (card.alert) return ['number']
  if (card.kind === 'breakdown') {
    if (!card.groupByColumnId) return ['number']
    if (!kpiBreakdownShowsShares(card, source)) {
      return ['hbar', 'bar', 'number', 'table']
    }
    return BREAKDOWN
  }
  if (card.kind === 'goal') return card.targetValue && card.targetValue > 0 ? GOAL : ['number']
  if (SNAPSHOTS.has(card.sourceId) || card.dateRange === 'today') return ['number']
  return TIME
}
