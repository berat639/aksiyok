type StockCodeColumn = {
  id: string
  fieldType: string
  config: unknown
}

export function withGeneratedStockCode(columns: StockCodeColumn[], values: Record<string, unknown>) {
  const column = columns.find((item) =>
    item.fieldType === 'text' && typeof item.config === 'object' && item.config !== null
      && 'autoStockCode' in item.config && item.config.autoStockCode === true,
  )
  if (!column || String(values[column.id] ?? '').trim()) return values
  return { ...values, [column.id]: `STK-${crypto.randomUUID().toUpperCase()}` }
}
