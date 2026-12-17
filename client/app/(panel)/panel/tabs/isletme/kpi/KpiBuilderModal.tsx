'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  Plus,
  Send,
  Sparkles,
  X,
} from 'lucide-react'
import depth from '@/styles/clinic-depth.module.css'
import { kpiChartOptions } from '@/lib/kpi-chart-options'
import ConfirmModal from '../../../../../admin/components/ConfirmModal'
import InfoTooltip from '../../../../../admin/components/ui/InfoTooltip'
import type {
  KpiAggregation,
  KpiCardConfig,
  KpiChartType,
  KpiChipTone,
  KpiDateRange,
  KpiMetricKind,
  KpiSourceDescriptor,
} from './kpi-types'
import {
  CHART_META,
  CHIP_COLORS,
  DATE_RANGE_LABELS,
  kpiAlertConditionText,
  kpiAlertText,
  suggestCardTitle,
} from './kpi-utils'
import s from './kpi.module.css'

interface MeasureChoice {
  key: string
  label: string
  kind: KpiMetricKind
  aggregation: KpiAggregation
  valueColumnId?: string | null
  groupByColumnId?: string | null
}

interface KpiChatSuggestion {
  preset: KpiCardConfig
  sourceName: string
  reason: string
  charts: KpiChartType[]
  saved?: boolean
}

interface KpiChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  suggestions?: KpiChatSuggestion[]
}

type AlertOperator = NonNullable<KpiCardConfig['alert']>['operator']
const ALERT_OPERATORS: { value: AlertOperator; label: string }[] = [
  { value: 'gt', label: 'Üzerine çıkarsa' },
  { value: 'gte', label: 'Ulaşırsa veya geçerse' },
  { value: 'lt', label: 'Altına düşerse' },
  { value: 'lte', label: 'Eşit veya altında olursa' },
  { value: 'eq', label: 'Eşit olursa' },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isKpiCardConfig(value: unknown): value is KpiCardConfig {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.sourceId === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.aggregation === 'string' &&
    value.aggregation !== 'avg' &&
    typeof value.chart === 'string' &&
    typeof value.dateRange === 'string'
}

function buildMeasureChoices(source: KpiSourceDescriptor | undefined): MeasureChoice[] {
  if (!source) return []
  const live = source.id === 'builtin:assistant_live'
  const list: MeasureChoice[] = live ? [] : [
    { key: 'count', label: 'Kayıt sayısı', kind: 'time', aggregation: 'count' },
  ]
  for (const col of source.columns) {
    if (col.fieldType === 'currency' || col.fieldType === 'number') {
      list.push({
        key: `sum:${col.id}`,
        label: `Toplam ${col.name}`,
        kind: 'time',
        aggregation: 'sum',
        valueColumnId: col.id,
      })
    }
  }
  for (const col of source.columns) {
    if (['select', 'multiselect', 'boolean', 'relation'].includes(col.fieldType)) {
      list.push({
        key: `brk:${col.id}`,
        label: `${col.name} dağılımı`,
        kind: 'breakdown',
        aggregation: 'count',
        groupByColumnId: col.id,
      })
      for (const value of source.columns) {
        if (value.fieldType !== 'currency' && value.fieldType !== 'number') continue
        list.push({
          key: `brk:${col.id}:sum:${value.id}`,
          label: `${col.name} · Toplam ${value.name}`,
          kind: 'breakdown',
          aggregation: 'sum',
          groupByColumnId: col.id,
          valueColumnId: value.id,
        })
      }
    }
  }
  return list
}

function measureKeyFromCard(card: KpiCardConfig): string {
  if (card.kind === 'breakdown' && card.groupByColumnId) {
    return card.aggregation === 'count' ? `brk:${card.groupByColumnId}`
      : `brk:${card.groupByColumnId}:${card.aggregation}:${card.valueColumnId}`
  }
  if (card.aggregation === 'sum' && card.valueColumnId) return `sum:${card.valueColumnId}`
  if (card.aggregation === 'avg' && card.valueColumnId) return `avg:${card.valueColumnId}`
  return 'count'
}

function indicatorValue(sourceId: string, measureKey: string): string {
  return JSON.stringify([sourceId, measureKey])
}

const EDGE = 12
const GAP = 8

export function KpiBuilderModal({
  open,
  anchorEl,
  sources,
  presets,
  editing,
  existingCards,
  onClose,
  onSave,
  onQuickAddPreset,
  onChangeChart,
}: {
  open: boolean
  anchorEl: HTMLElement | null
  sources: KpiSourceDescriptor[]
  presets: KpiCardConfig[]
  editing: KpiCardConfig | null
  existingCards: KpiCardConfig[]
  onClose: () => void
  onSave: (card: KpiCardConfig) => void
  onQuickAddPreset: (presets: KpiCardConfig[]) => Promise<boolean>
  onChangeChart: (cardId: string, chart: KpiChartType) => Promise<boolean>
}) {
  const [sourceId, setSourceId] = useState<string>(sources[0]?.id || 'builtin:finance')
  const [measureKey, setMeasureKey] = useState<string>('count')
  const [chart, setChart] = useState<KpiChartType>('number')
  const [targetValue, setTargetValue] = useState<string>('')
  const [alertEnabled, setAlertEnabled] = useState(false)
  const [alertOperator, setAlertOperator] = useState<AlertOperator>('gt')
  const [alertThreshold, setAlertThreshold] = useState('')
  const [pendingConfirmation, setPendingConfirmation] = useState<KpiCardConfig | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [title, setTitle] = useState<string>('')
  const [titleTouched, setTitleTouched] = useState(false)
  const [dateRange, setDateRange] = useState<KpiDateRange>('30d')
  const [filterColumnId, setFilterColumnId] = useState<string>('')
  const [filterValue, setFilterValue] = useState<string>('')
  const [chip, setChip] = useState<KpiChipTone>('brand')
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null)
  const [aiPrompt, setAiPrompt] = useState('')
  const [promptSuggestionIndex, setPromptSuggestionIndex] = useState<number | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiMessages, setAiMessages] = useState<KpiChatMessage[]>([])
  const panelRef = useRef<HTMLFormElement>(null)
  const aiLogRef = useRef<HTMLDivElement>(null)
  const aiRequestRef = useRef(0)

  const existingById = useMemo(() => new Map(existingCards.map(card => [card.id, card])), [existingCards])
  const existingIds = useMemo(() => new Set(existingById.keys()), [existingById])
  const source = useMemo(() => sources.find((x) => x.id === sourceId), [sources, sourceId])
  const measures = useMemo(() => buildMeasureChoices(source), [source])
  const activeMeasure = useMemo(
    () => measures.find((m) => m.key === measureKey),
    [measures, measureKey]
  )
  const filterCols = useMemo(
    () => (source?.columns ?? []).filter((c) => ['select', 'multiselect', 'boolean', 'relation'].includes(c.fieldType)),
    [source]
  )
  const activeFilterCol = useMemo(
    () => filterCols.find((c) => c.id === filterColumnId),
    [filterCols, filterColumnId]
  )

  useEffect(() => {
    if (!open) return
    if (editing) {
      setSourceId(editing.sourceId)
      setMeasureKey(measureKeyFromCard(editing))
      setChart(editing.chart)
      setTargetValue(editing.targetValue ? String(editing.targetValue) : '')
      setAlertEnabled(Boolean(editing.alert))
      setAlertOperator(editing.alert?.operator ?? 'gt')
      setAlertThreshold(editing.alert ? String(editing.alert.threshold) : '')
      setPendingConfirmation(null)
      setTitle(editing.title)
      setTitleTouched(true)
      setDateRange(editing.dateRange || '30d')
      setFilterColumnId(editing.filterColumnId || '')
      setFilterValue(editing.filterValue || '')
      setChip(editing.chip || 'brand')
      setMoreOpen(false)
      return
    }
    const first = sources[0]
    const firstMeasures = buildMeasureChoices(first)
    const defaultM = firstMeasures[1] || firstMeasures[0]
    setSourceId(first?.id || 'builtin:finance')
    setMeasureKey(defaultM?.key || 'count')
    setChart(defaultM?.kind === 'breakdown' ? 'donut' : 'number')
    setTargetValue('')
    setAlertEnabled(false)
    setAlertOperator('gt')
    setAlertThreshold('')
    setPendingConfirmation(null)
    setTitleTouched(false)
    setDateRange(first?.id === 'builtin:stock' || first?.id === 'builtin:staff' || first?.id === 'local:offerings' ? 'all' : '30d')
    setFilterColumnId('')
    setFilterValue('')
    setChip('brand')
    setMoreOpen(false)
  }, [open, editing, sources])

  useEffect(() => {
    if (open) return
    aiRequestRef.current += 1
    setAiPrompt('')
    setPromptSuggestionIndex(null)
    setAiBusy(false)
    setAiMessages([])
  }, [open])

  useEffect(() => {
    const log = aiLogRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [aiBusy, aiMessages])

  const effectiveKind: KpiMetricKind = activeMeasure?.kind === 'breakdown' ? 'breakdown'
    : editing?.kind === 'goal' && editing.sourceId === source?.id && measureKey === measureKeyFromCard(editing)
      ? 'goal' : 'time'

  useEffect(() => {
    if (!open || titleTouched || !activeMeasure) return
    setTitle(
      suggestCardTitle(
        source,
        effectiveKind,
        activeMeasure.aggregation,
        activeMeasure.valueColumnId,
        activeMeasure.groupByColumnId,
        filterValue || null
      )
    )
  }, [open, titleTouched, source, activeMeasure, effectiveKind, filterValue])

  const reposition = useCallback(() => {
    const panel = panelRef.current
    if (!panel || !anchorEl || !anchorEl.isConnected) return
    const rect = anchorEl.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const pw = panel.offsetWidth || Math.min(392, vw - EDGE * 2)
    const ph = panel.offsetHeight || 360

    let left = rect.right - pw
    left = Math.max(EDGE, Math.min(left, vw - pw - EDGE))

    const spaceBelow = vh - rect.bottom - GAP - EDGE
    const spaceAbove = rect.top - GAP - EDGE
    let top: number
    let maxHeight: number
    if (spaceBelow >= Math.min(ph, 260) || spaceBelow >= spaceAbove) {
      top = Math.max(EDGE, rect.bottom + GAP)
      maxHeight = Math.max(220, vh - top - EDGE)
    } else {
      maxHeight = Math.max(220, spaceAbove)
      top = Math.max(EDGE, rect.top - GAP - Math.min(ph, maxHeight))
    }
    setPos({ top, left, maxHeight })
  }, [anchorEl])

  useLayoutEffect(() => {
    if (!open || !anchorEl) {
      setPos(null)
      return
    }
    reposition()
    const raf = window.requestAnimationFrame(reposition)
    return () => window.cancelAnimationFrame(raf)
  }, [open, anchorEl, editing?.id, moreOpen, chart, alertEnabled, reposition])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (pendingConfirmation) setPendingConfirmation(null)
      else onClose()
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (pendingConfirmation) return
      if (panelRef.current?.contains(target)) return
      if (anchorEl?.contains(target)) return
      if (target.closest('[role="tooltip"]')) return
      onClose()
    }
    const onScrollOrResize = (e: Event) => {
      const target = e.target as Node | null
      if (target && panelRef.current?.contains(target)) return
      reposition()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [open, anchorEl, onClose, pendingConfirmation, reposition])

  if (!open || typeof document === 'undefined' || !document.body) return null

  const dynamicSourceIds = new Set(sources.filter(source => source.kind === 'dynamic_table').map(source => source.id))
  const availablePresets = presets.filter(preset =>
    preset.aggregation !== 'avg' && (dynamicSourceIds.has(preset.sourceId) || !existingIds.has(preset.id)))
  const suggestionPrompt = (preset: KpiCardConfig) => `${preset.title} için analiz kartı öner`
  const currentSuggestion = promptSuggestionIndex === null ? null : availablePresets[promptSuggestionIndex]
  const canChooseSuggestion = availablePresets.length > 0 && (
    !aiPrompt || Boolean(currentSuggestion && aiPrompt === suggestionPrompt(currentSuggestion))
  )
  const chooseSuggestion = (index: number) => {
    setPromptSuggestionIndex(index)
    setAiPrompt(suggestionPrompt(availablePresets[index]))
  }
  const addSuggestion = async (messageId: string, suggestion: KpiChatSuggestion) => {
    setAiBusy(true)
    try {
      const card = { ...suggestion.preset, chart: suggestion.charts[0] }
      const alreadyExists = existingIds.has(card.id)
      const saved = alreadyExists || await onQuickAddPreset([card])
      setAiMessages(messages => messages.map(message => message.id !== messageId ? message : {
        ...message,
        text: saved ? alreadyExists ? 'Bu kart zaten ekli.' : 'Kart eklendi.' : 'Kart kaydedilemedi. Tekrar deneyin.',
        suggestions: message.suggestions?.map(item => item.preset.id === suggestion.preset.id ? { ...item, saved } : item),
      }))
    } catch (error) {
      console.error('Kart kaydedilemedi.', error)
      setAiMessages(messages => messages.map(message => message.id !== messageId ? message : {
        ...message, text: 'Kart kaydedilemedi. Tekrar deneyin.',
      }))
    } finally {
      setAiBusy(false)
    }
  }
  const changeSuggestionChart = async (suggestion: KpiChatSuggestion, chart: KpiChartType) => {
    const card = existingById.get(suggestion.preset.id)
    if (chart === (card?.chart ?? suggestion.charts[0])) return
    if (card || suggestion.saved) {
      setAiBusy(true)
      try {
        if (!await onChangeChart(suggestion.preset.id, chart)) {
          setAiMessages(messages => [...messages, {
            id: `error-${Date.now()}`, role: 'assistant', text: 'Grafik görünümü kaydedilemedi. Tekrar deneyin.',
          }])
          return
        }
      } catch (error) {
        console.error('Grafik görünümü kaydedilemedi.', error)
        setAiMessages(messages => [...messages, {
          id: `error-${Date.now()}`, role: 'assistant', text: 'Grafik görünümü kaydedilemedi. Tekrar deneyin.',
        }])
        return
      } finally {
        setAiBusy(false)
      }
    }
    setAiMessages(messages => messages.map(message => ({
      ...message,
      suggestions: message.suggestions?.map(item =>
        item.preset.id === suggestion.preset.id ? { ...item, charts: [chart] } : item),
    })))
  }
  const askAiForSuggestions = async () => {
    const prompt = aiPrompt.trim()
    if (aiBusy) return
    if (prompt.length < 2) {
      setAiMessages((prev) => [
        ...prev,
        { id: `assistant-${Date.now()}`, role: 'assistant', text: 'Lütfen en az iki karakterlik bir istek yazın.' },
      ])
      return
    }
    const requestId = ++aiRequestRef.current
    setAiMessages((prev) => [
      ...prev,
      { id: `user-${requestId}`, role: 'user', text: prompt },
    ])
    setAiPrompt('')
    setPromptSuggestionIndex(null)
    const localPreset = availablePresets.find(
      (preset) => preset.sourceId === 'local:offerings' && suggestionPrompt(preset) === prompt
    )
    if (localPreset) {
      const options = kpiChartOptions(localPreset, sources.find(item => item.id === localPreset.sourceId))
      const suggestion: KpiChatSuggestion = {
        preset: localPreset,
        sourceName: sources.find((item) => item.id === localPreset.sourceId)?.name || 'Ürün ve hizmetler',
        reason: 'Ürün ve hizmetlerinizin dağılımını gösterir.',
        charts: [options.includes(localPreset.chart) ? localPreset.chart : options[0]],
      }
      setAiMessages((prev) => [
        ...prev,
        {
          id: `assistant-${requestId}`,
          role: 'assistant',
          text: 'Kart kaydediliyor…',
          suggestions: [suggestion],
        },
      ])
      await addSuggestion(`assistant-${requestId}`, suggestion)
      return
    }
    setAiBusy(true)

    try {
      const response = await fetch('/api/dynamic-tables/kpi/suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          prompt, existingIds: [...existingIds],
          history: aiMessages.at(-1)?.role === 'assistant' && aiMessages.at(-1)?.text.includes('?') && !aiMessages.at(-1)?.suggestions?.length
            ? aiMessages.slice(-8).map(({ role, text }) => ({ role, text })) : [],
        }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const message = isRecord(payload) && typeof payload.error === 'string'
          ? payload.error
          : 'Öneriler alınamadı. Lütfen tekrar deneyin.'
        throw new Error(message)
      }
      if (requestId !== aiRequestRef.current) return

      if (!isRecord(payload) || !Array.isArray(payload.suggestions) || typeof payload.reply !== 'string') {
        throw new Error('Öneri yanıtı okunamadı.')
      }
      const reply = payload.reply
      if (payload.suggestions.length > 1) throw new Error('Kart yanıtı geçersiz.')
      const suggestions = payload.suggestions.map((item): KpiChatSuggestion => {
        if (
          !isRecord(item) ||
          !isKpiCardConfig(item.preset) ||
          typeof item.sourceName !== 'string' ||
          typeof item.reason !== 'string'
        ) throw new Error('Kart önerisi geçersiz.')
        const preset = item.preset
        const supported = kpiChartOptions(preset, sources.find(source => source.id === preset.sourceId))
        const selected = Array.isArray(item.charts) ? item.charts : []
        const chart = selected.find((choice): choice is KpiChartType => supported.some(option => option === choice))
        return {
          preset,
          sourceName: item.sourceName,
          reason: item.reason,
          charts: [chart ?? (supported.includes(preset.chart) ? preset.chart : supported[0])],
        }
      })
      setAiMessages((prev) => [
        ...prev,
        {
          id: `assistant-${requestId}`,
          role: 'assistant',
          text: suggestions[0] && !suggestions[0].preset.alert ? 'Kart kaydediliyor…' : reply,
          suggestions,
        },
      ])
      if (suggestions[0] && !suggestions[0].preset.alert) await addSuggestion(`assistant-${requestId}`, suggestions[0])
    } catch (error) {
      if (requestId !== aiRequestRef.current) return
      setAiMessages((prev) => [
        ...prev,
        {
          id: `assistant-${requestId}`,
          role: 'assistant',
          text: error instanceof Error && !(error instanceof TypeError)
            ? error.message
            : 'Öneriler alınamadı. Bağlantınızı kontrol edip tekrar deneyin.',
        },
      ])
    } finally {
      if (requestId === aiRequestRef.current) setAiBusy(false)
    }
  }

  const handleAiPromptKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.nativeEvent.isComposing) {
      if (canChooseSuggestion) {
        const nextIndex = promptSuggestionIndex === null ? 0 : promptSuggestionIndex + 1
        if (nextIndex < availablePresets.length) {
          event.preventDefault()
          chooseSuggestion(nextIndex)
        } else {
          setPromptSuggestionIndex(null)
        }
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void askAiForSuggestions()
    }
  }

  const parsedTarget = Number(targetValue)
  const validTarget = Number.isFinite(parsedTarget) && parsedTarget > 0
  const threshold = Number(alertThreshold)
  const validFilter = !filterColumnId || Boolean(activeFilterCol && filterValue.trim())
  const validAlert = !alertEnabled || (
    effectiveKind === 'time' && alertThreshold.trim() !== '' && Number.isFinite(threshold) && threshold >= 0 &&
    (activeMeasure?.aggregation !== 'count' || Number.isInteger(threshold))
  )
  const chartChoices: KpiChartType[] = editing && source && activeMeasure
    ? kpiChartOptions({
      ...editing, sourceId: source.id, kind: effectiveKind, dateRange,
      aggregation: activeMeasure.aggregation, groupByColumnId: activeMeasure.groupByColumnId,
      targetValue: effectiveKind === 'goal' && validTarget ? parsedTarget : null,
      alert: alertEnabled,
    }, source)
    : []
  const snapshot = source && ['builtin:assistant_live', 'builtin:stock', 'builtin:staff', 'local:offerings'].includes(source.id)

  const selectCompatibleChart = (
    nextSource: KpiSourceDescriptor | undefined, nextMeasure: MeasureChoice | undefined, nextRange: KpiDateRange,
    nextAlertEnabled = alertEnabled,
  ) => {
    if (!editing || !nextSource || !nextMeasure) return
    const kind = nextMeasure.kind === 'breakdown' ? 'breakdown'
      : editing.kind === 'goal' && editing.sourceId === nextSource.id && nextMeasure.key === measureKeyFromCard(editing)
        ? 'goal' : 'time'
    const options = kpiChartOptions({
      ...editing, sourceId: nextSource.id, kind, dateRange: nextRange,
      aggregation: nextMeasure.aggregation, groupByColumnId: nextMeasure.groupByColumnId,
      targetValue: kind === 'goal' && validTarget ? parsedTarget : null,
      alert: nextAlertEnabled,
    }, nextSource)
    setChart(previous => options.includes(previous) ? previous : options[0])
  }

  const handleIndicatorChange = (value: string) => {
    for (const nextSource of sources) {
      const nextMeasure = buildMeasureChoices(nextSource).find(item => indicatorValue(nextSource.id, item.key) === value)
      if (!nextMeasure) continue
      const sourceChanged = nextSource.id !== sourceId
      const nextRange = !sourceChanged ? dateRange : nextSource.id === 'builtin:ai_usage' ? 'today'
        : ['builtin:assistant_live', 'builtin:stock', 'builtin:staff', 'local:offerings'].includes(nextSource.id) ? 'all' : '30d'
      setSourceId(nextSource.id)
      setMeasureKey(nextMeasure.key)
      if (sourceChanged) {
        setFilterColumnId('')
        setFilterValue('')
        setDateRange(nextRange)
      }
      selectCompatibleChart(nextSource, nextMeasure, nextRange)
      return
    }
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!editing || !source || !activeMeasure || !validFilter || !validAlert || (effectiveKind === 'goal' && !validTarget)) return
    const firstDateCol = source.columns.find((c) => c.fieldType === 'date')
    const unchangedMeasure = source.id === editing.sourceId && measureKey === measureKeyFromCard(editing) && dateRange === editing.dateRange
    const validChart = chartChoices.includes(chart) || (!alertEnabled && chart === editing.chart && unchangedMeasure) ? chart : chartChoices[0]
    const icon =
      source.id === 'builtin:assistant_live'
        ? activeMeasure.valueColumnId === 'activeAccounts'
          ? 'cloud'
          : 'phone'
        : source.id === 'builtin:ai_usage'
          ? activeMeasure.valueColumnId === 'replyCount'
            ? 'bot'
            : 'credit'
          : activeMeasure.valueColumnId &&
            source.columns.find((c) => c.id === activeMeasure.valueColumnId)?.fieldType === 'currency'
            ? 'wallet'
            : effectiveKind === 'breakdown'
              ? 'channels'
              : effectiveKind === 'goal'
                ? 'target'
                : 'sales'

    const updated: KpiCardConfig = {
      ...editing,
      id: editing.id,
      title: title.trim() || source.name,
      sourceId: source.id,
      kind: effectiveKind,
      aggregation: activeMeasure.aggregation,
      valueColumnId: activeMeasure.valueColumnId ?? null,
      groupByColumnId: effectiveKind === 'breakdown' ? activeMeasure.groupByColumnId ?? null : null,
      dateColumnId: source.id === editing.sourceId ? editing.dateColumnId : firstDateCol?.id || '__createdAt__',
      dateRange,
      filterColumnId: filterColumnId && filterValue ? filterColumnId : null,
      filterValue: filterColumnId && filterValue ? filterValue : null,
      targetValue: effectiveKind === 'goal' ? parsedTarget : null,
      chart: validChart,
      icon: editing?.icon || icon,
      chip,
      alert: alertEnabled ? { operator: alertOperator, threshold } : undefined,
    }
    const conditionChanged = Boolean(editing.alert || updated.alert) && (
      editing.sourceId !== updated.sourceId ||
      editing.aggregation !== updated.aggregation ||
      (editing.valueColumnId ?? null) !== (updated.valueColumnId ?? null) ||
      (editing.dateColumnId ?? null) !== (updated.dateColumnId ?? null) ||
      editing.dateRange !== updated.dateRange ||
      (editing.filterColumnId ?? null) !== (updated.filterColumnId ?? null) ||
      (editing.filterValue ?? null) !== (updated.filterValue ?? null) ||
      (editing.alert?.operator ?? null) !== (updated.alert?.operator ?? null) ||
      (editing.alert?.threshold ?? null) !== (updated.alert?.threshold ?? null)
    )
    if (conditionChanged) setPendingConfirmation(updated)
    else onSave(updated)
  }

  const chartSection = (
    <div className={s.formLabel}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        Grafik görünümü
        <InfoTooltip title="Grafik görünümü" glyph="?">
          Sade sayı veya istediğiniz grafik türünü seçin.
        </InfoTooltip>
      </span>
      <div className={s.chartChoiceGrid} role="radiogroup" aria-label="Grafik görünümü">
        {[...(chartChoices.includes(chart) ? [] : [chart]), ...chartChoices].map((id) => {
          const meta = CHART_META[id]
          const Icon = meta.icon
          const on = chart === id
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={!chartChoices.includes(id)}
              title={meta.hint}
              className={on ? s.chartChoiceOn : s.chartChoice}
              onClick={() => setChart(id)}
            >
              <Icon size={12} color={on ? '#ffffff' : undefined} style={{ flexShrink: 0 }} />
              <span className={s.chartChoiceText}>{meta.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )

  const indicatorSelection = (
    <label className={s.formLabel}>
      <span>Gösterge</span>
      <select
        className={s.formField}
        value={indicatorValue(sourceId, measureKey)}
        onChange={(e) => handleIndicatorChange(e.target.value)}
      >
        {(!source || !activeMeasure) && (
          <option value={indicatorValue(sourceId, measureKey)} disabled>Gösterge bulunamadı</option>
        )}
        {sources.map((item) => {
          const choices = buildMeasureChoices(item)
          if (!choices.length) return null
          return (
            <optgroup key={item.id} label={item.name}>
              {choices.map((choice) => (
                <option key={choice.key} value={indicatorValue(item.id, choice.key)}>
                  {item.name} — {choice.label}
                </option>
              ))}
            </optgroup>
          )
        })}
      </select>
    </label>
  )

  return createPortal(
    <>
    <form
      ref={panelRef}
      className={s.dropdownPanel}
      role="dialog"
      aria-label={editing ? 'Kartı Düzenle' : 'Analiz Kartı Ekle'}
      style={{
        top: pos?.top ?? 12,
        left: pos?.left ?? 12,
        maxHeight: pos?.maxHeight ?? 560,
        visibility: pos ? 'visible' : 'hidden',
      }}
      onClick={(e) => e.stopPropagation()}
      onSubmit={submit}
    >
      <div className={s.dropdownBody}>
        {!editing && (
          <>
            <div className={s.dropSectionHead}>
              <button type="button" className={s.iconToolBtn} style={{ width: 24, height: 24, marginLeft: 'auto' }} aria-label="Kapat" onClick={onClose}>
                <X size={14} />
              </button>
            </div>
            <section className={s.aiChat} aria-label="Yapay zekâ kart önerileri">
              <div
                ref={aiLogRef}
                className={s.aiChatLog}
                role="log"
                aria-label="Öneri sohbeti"
                aria-live="polite"
                tabIndex={0}
              >
                {availablePresets.length > 0 && (
                  <div className={s.aiPresetGrid} aria-label="Hazır kart önerileri">
                    {availablePresets.map((preset, index) => (
                      <button
                        key={preset.id}
                        type="button"
                        className={s.aiPresetButton}
                        onClick={() => chooseSuggestion(index)}
                      >
                        {preset.title}
                      </button>
                    ))}
                  </div>
                )}
                {aiMessages.map((message) => (
                  <div
                    key={message.id}
                    className={message.role === 'user' ? s.aiUserMessage : s.aiAssistantMessage}
                  >
                    {message.role === 'user' && <strong>Siz</strong>}
                    <p>{message.text}</p>
                    {message.suggestions && message.suggestions.length > 0 && (
                      <div className={s.aiSuggestionList}>
                        {message.suggestions.map((suggestion) => {
                          const { preset, sourceName, charts } = suggestion
                          const added = suggestion.saved || existingIds.has(preset.id)
                          const existingCard = existingById.get(preset.id)
                          const currentCard = existingCard ?? preset
                          const cardSource = sources.find(item => item.id === currentCard.sourceId)
                          const currency = cardSource?.columns.find(col => col.id === currentCard.valueColumnId)?.currencySymbol
                          const measure = buildMeasureChoices(cardSource).find(item => item.key === measureKeyFromCard(currentCard))
                          const filter = cardSource?.columns.find(col => col.id === currentCard.filterColumnId)
                          const isSnapshot = ['builtin:assistant_live', 'builtin:stock', 'builtin:staff', 'local:offerings'].includes(currentCard.sourceId)
                          const chartOptions = kpiChartOptions(currentCard, cardSource)
                          const selectedChart = existingCard?.chart ?? charts[0]
                          return (
                            <article className={s.aiSuggestionCard} key={preset.id}>
                              <div className={s.aiSuggestionTitle}>{preset.title}</div>
                              <div className={s.aiSuggestionReason}>
                                <div>Gösterge: {cardSource?.name ?? sourceName} — {measure?.label ?? 'Gösterge bilgisi bulunamadı'}</div>
                                <div>Dönem: {isSnapshot ? 'Anlık' : DATE_RANGE_LABELS[currentCard.dateRange ?? '30d']}</div>
                                {currentCard.filterColumnId && currentCard.filterValue && (
                                  <div>Filtre: {filter?.name ?? 'Alan bulunamadı'} — {currentCard.filterValue}</div>
                                )}
                                <div>Uyarı koşulu: {currentCard.alert ? kpiAlertConditionText(currentCard, currency) : 'Yok'}</div>
                              </div>
                              {!preset.alert && (
                                <div className={s.aiChartChoices} role="radiogroup" aria-label={`${preset.title} grafik türleri`}>
                                  {!chartOptions.includes(selectedChart) && (
                                    <button type="button" role="radio" aria-checked="true" tabIndex={-1}
                                      className={s.aiChartChoiceOn} disabled>
                                      {CHART_META[selectedChart].label} · Mevcut
                                    </button>
                                  )}
                                  {chartOptions.map(option => {
                                    const Icon = CHART_META[option].icon
                                    if (chartOptions.length === 1) return (
                                      <span key={option} className={s.aiChartSingle}><Icon size={12} />{CHART_META[option].label}</span>
                                    )
                                    const selected = selectedChart === option
                                    return (
                                      <button
                                        key={option}
                                        type="button"
                                        role="radio"
                                        aria-checked={selected}
                                        tabIndex={selected || (!chartOptions.includes(selectedChart) && option === chartOptions[0]) ? 0 : -1}
                                        className={selected ? s.aiChartChoiceOn : s.aiChartChoice}
                                        title={CHART_META[option].hint}
                                        disabled={aiBusy}
                                        onClick={() => void changeSuggestionChart(suggestion, option)}
                                        onKeyDown={event => {
                                          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
                                          event.preventDefault()
                                          const offset = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
                                          const next = chartOptions[(chartOptions.indexOf(option) + offset + chartOptions.length) % chartOptions.length]
                                          const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')
                                          void changeSuggestionChart(suggestion, next).then(() => {
                                            window.requestAnimationFrame(() => buttons?.[chartOptions.indexOf(next)]?.focus())
                                          })
                                        }}
                                      >
                                        <Icon size={12} />{CHART_META[option].label}
                                      </button>
                                    )
                                  })}
                                </div>
                              )}
                              <button
                                type="button"
                                className={s.aiAddButton}
                                aria-label={`${preset.title} ${preset.alert ? 'onayla' : 'ekle'}`}
                                disabled={Boolean(added) || aiBusy}
                                onClick={() => void addSuggestion(message.id, suggestion)}
                              >
                                {added ? <Check size={12} /> : <Plus size={12} />}
                                {added ? 'Eklendi' : preset.alert ? 'Onayla' : 'Ekle'}
                              </button>
                            </article>
                          )
                        })}
                      </div>
                    )}
                  </div>
                ))}
                {aiBusy && (
                  <div className={s.aiAssistantMessage} role="status">
                    <p className={s.aiLoadingText}><LoaderCircle size={13} /> Kartlar hazırlanıyor…</p>
                  </div>
                )}
              </div>
              <div className={s.aiComposer}>
                <textarea
                  aria-label="Kart önerisi isteği"
                  className={s.aiPrompt}
                  placeholder={availablePresets.length ? `Örn. ${suggestionPrompt(availablePresets[0])}` : 'Nasıl bir analiz kartı arıyorsunuz?'}
                  value={aiPrompt}
                  maxLength={600}
                  onChange={(event) => {
                    setAiPrompt(event.target.value)
                    setPromptSuggestionIndex(null)
                  }}
                  onKeyDown={handleAiPromptKeyDown}
                />
                <div className={s.aiComposerControls}>
                  <button
                    type="button"
                    className={s.aiSendButton}
                    disabled={aiBusy || aiPrompt.trim().length < 2}
                    onClick={() => void askAiForSuggestions()}
                  >
                    <Sparkles size={13} />
                    <span>Ekle</span>
                    <Send size={12} />
                  </button>
                </div>
              </div>
            </section>
          </>
        )}

        {editing && <>
        <div className={s.dropSectionHead}>
          <span className={s.dropSectionLabel}>
            Kartı Düzenle
          </span>
          <button type="button" className={s.iconToolBtn} style={{ width: 24, height: 24 }} aria-label="Kapat" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        {indicatorSelection}
        {(!source || !activeMeasure) && (
          <p className={s.formLabel} role="alert">
            Bu gösterge artık seçilemiyor. Değişiklik için başka bir gösterge seçin.
          </p>
        )}

        {effectiveKind === 'goal' && (
          <label className={s.formLabel}>
            <span>Hedef değer</span>
            <input
              type="number"
              min="0"
              step="any"
              required
              className={s.formField}
              value={targetValue}
              onChange={(e) => setTargetValue(e.target.value)}
            />
            {!validTarget && <span role="alert">Hedef değer sıfırdan büyük olmalıdır.</span>}
          </label>
        )}

        <label className={s.formLabel}>
          <span>Dönem</span>
          <select
            className={s.formField}
            value={dateRange}
            disabled={Boolean(snapshot)}
            onChange={(e) => {
              const nextRange = e.target.value as KpiDateRange
              setDateRange(nextRange)
              selectCompatibleChart(source, activeMeasure, nextRange)
            }}
          >
            {snapshot ? <option value={dateRange}>Anlık</option> : (Object.keys(DATE_RANGE_LABELS) as KpiDateRange[]).map((k) => (
              <option key={k} value={k}>{DATE_RANGE_LABELS[k]}</option>
            ))}
          </select>
        </label>

        {(filterCols.length > 0 || filterColumnId) && (
          <div className={s.formGrid2}>
            <label className={s.formLabel}>
              <span>Filtre</span>
              <select className={s.formField} value={filterColumnId} onChange={(e) => {
                const nextCol = e.target.value
                setFilterColumnId(nextCol)
                setFilterValue(filterCols.find((c) => c.id === nextCol)?.values?.[0] || '')
              }}>
                <option value="">Tümü</option>
                {filterColumnId && !activeFilterCol && <option value={filterColumnId} disabled>Filtre alanı bulunamadı</option>}
                {filterCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            {filterColumnId && (
              <label className={s.formLabel}>
                <span>Filtre değeri</span>
                {activeFilterCol?.values && activeFilterCol.values.length > 0 ? (
                  <select className={s.formField} value={filterValue} onChange={(e) => setFilterValue(e.target.value)}>
                    {filterValue && !activeFilterCol.values.includes(filterValue) && <option value={filterValue}>{filterValue}</option>}
                    {activeFilterCol.values.map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                ) : (
                  <input type="text" className={s.formField} value={filterValue} onChange={(e) => setFilterValue(e.target.value)} />
                )}
              </label>
            )}
          </div>
        )}
        {filterColumnId && !activeFilterCol && <p className={s.formLabel} role="alert">Filtre alanı bulunamadı. Başka bir kaynak veya filtre seçin.</p>}
        {filterColumnId && activeFilterCol && !filterValue.trim() && <p className={s.formLabel} role="alert">Filtre değeri girin veya filtreyi kaldırın.</p>}

        <label className={s.formLabel}>
          <span>Uyarı koşulu</span>
          <select className={s.formField} value={alertEnabled ? 'enabled' : 'none'} onChange={(e) => {
            const enabled = e.target.value === 'enabled'
            setAlertEnabled(enabled)
            selectCompatibleChart(source, activeMeasure, dateRange, enabled)
          }}>
            <option value="none">Yok</option>
            <option value="enabled" disabled={effectiveKind !== 'time' && !alertEnabled}>Değer sınırına göre</option>
          </select>
        </label>
        {alertEnabled && (
          <>
            <div className={s.formGrid2}>
              <label className={s.formLabel}>
                <span>Uyarı sınırı</span>
                <input type="number" min="0" step={activeMeasure?.aggregation === 'count' ? '1' : 'any'}
                  className={s.formField} value={alertThreshold}
                  onChange={(e) => setAlertThreshold(e.target.value)} />
              </label>
              <label className={s.formLabel}>
                <span>Uyarı durumu</span>
                <select className={s.formField} value={alertOperator} onChange={(e) => setAlertOperator(e.target.value as AlertOperator)}>
                  {ALERT_OPERATORS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            </div>
            {effectiveKind !== 'time' ? (
              <p className={s.formLabel} role="alert">Uyarı için tek bir ölçüm seçin veya uyarıyı kaldırın.</p>
            ) : !validAlert && (
              <p className={s.formLabel} role="alert">
                {activeMeasure?.aggregation === 'count' ? 'Sıfır veya daha büyük bir tam sayı girin.' : 'Sıfır veya daha büyük bir sayı girin.'}
              </p>
            )}
          </>
        )}

        {chartSection}

        <button
          type="button"
          className={s.moreToggle}
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
        >
          {moreOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>Başlık ve renk</span>
        </button>

        {moreOpen && (
          <div className={s.moreBox}>
              <label className={s.formLabel}>
                <span>Başlık</span>
                <input
                  type="text"
                  maxLength={60}
                  className={s.formField}
                  value={title}
                  onChange={(e) => {
                    setTitleTouched(true)
                    setTitle(e.target.value)
                  }}
                />
              </label>

            <div className={s.pillRow} style={{ alignItems: 'center', gap: 7 }}>
              {(Object.keys(CHIP_COLORS) as KpiChipTone[]).map((tone) => (
                <button
                  key={tone}
                  type="button"
                  aria-label={CHIP_COLORS[tone].label}
                  className={chip === tone ? s.colorDotBtnOn : s.colorDotBtn}
                  style={{
                    width: 20,
                    height: 20,
                    background: `linear-gradient(145deg, ${CHIP_COLORS[tone].light}, ${CHIP_COLORS[tone].dark})`,
                  }}
                  onClick={() => setChip(tone)}
                />
              ))}
            </div>
          </div>
        )}
        </>}
      </div>

      {editing && <div className={s.dropdownFoot}>
        <button type="button" className={depth.btn} style={{ minHeight: 30, fontSize: 12 }} onClick={onClose}>
          Vazgeç
        </button>
        <button type="submit" className={depth.btnPrimary} disabled={!source || !activeMeasure || !validFilter || !validAlert || (effectiveKind === 'goal' && !validTarget)} style={{ minHeight: 30, padding: '0 14px', fontSize: 12 }}>
          <Check size={13} color="#ffffff" />
          <span style={{ color: '#ffffff' }}>Kaydet</span>
        </button>
      </div>}
    </form>
    <ConfirmModal
      isOpen={Boolean(pendingConfirmation)}
      title="Uyarı koşulunu kaydet"
      message={pendingConfirmation?.alert
        ? `${source?.name ?? 'Veri kaynağı'} · ${activeMeasure?.label ?? 'Ölçüm'}${activeFilterCol && filterValue ? ` · ${activeFilterCol.name}: ${filterValue}` : ''} · ${kpiAlertText(pendingConfirmation, source?.columns.find(col => col.id === pendingConfirmation.valueColumnId)?.currencySymbol)}. Uyarı kaydedilsin mi?`
        : 'Uyarı koşulu kaldırılacak. Değişikliği kaydetmek istiyor musunuz?'}
      confirmText="Kaydet"
      variant="primary"
      onConfirm={() => { if (pendingConfirmation) onSave(pendingConfirmation) }}
      onClose={() => setPendingConfirmation(null)}
    />
    </>,
    document.body
  )
}
