'use client'

import React from 'react'
import InfoTooltip from '../ui/InfoTooltip'
import type { NodeSummary } from '../../../../lib/flow-path-summary'

export interface NodeInfoBadgeProps {
  nodeId: string
  summary?: NodeSummary
}

const sectionTitle: React.CSSProperties = { fontWeight: 700, color: 'var(--foreground)', marginTop: 6, fontSize: 11 }
const lineStyle: React.CSSProperties = { fontSize: 11.5, lineHeight: 1.45 }

/**
 * Her adımın sağ üst iç köşesindeki 18px ⓘ.
 * İçerik: Ne yapar · Hangi durumda gelinir · Sonra nereye gider · Uyarı (tamamen yerel, ağ isteği atmaz).
 */
export default function NodeInfoBadge({ summary }: NodeInfoBadgeProps) {
  if (!summary) return null

  return (
    <span
      className="nodrag nopan"
      onMouseDown={e => e.stopPropagation()}
      style={{ position: 'absolute', top: 6, right: 8, zIndex: 5, display: 'inline-flex' }}
    >
      <InfoTooltip title="Bu adım ne yapar?" size={18} maxWidth={320}>
        <div style={lineStyle}>{summary.does}</div>
        <div style={sectionTitle}>Hangi durumda gelinir?</div>
        {summary.when.map((w, i) => <div key={i} style={lineStyle}>• {w}</div>)}
        {summary.next.length > 0 && (
          <>
            <div style={sectionTitle}>Sonra nereye gider?</div>
            {summary.next.map((n, i) => <div key={i} style={lineStyle}>• {n}</div>)}
          </>
        )}
        {summary.warnings.length > 0 && (
          <>
            <div style={{ ...sectionTitle, color: 'var(--danger)' }}>Uyarı</div>
            {summary.warnings.map((w, i) => <div key={i} style={{ ...lineStyle, color: 'var(--danger)' }}>• {w}</div>)}
          </>
        )}
      </InfoTooltip>
    </span>
  )
}
