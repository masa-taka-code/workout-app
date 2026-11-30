import { useMemo, useState } from 'react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, XAxis, YAxis } from 'recharts'
import { FULL_REPORT_MIN_DAYS, FULL_REPORT_MIN_SESSIONS, addMonths, daysInMonth, diffText, initialMonth, monthReport, monthStartOffset, signed } from '../monthly'
import type { GrowthItem, MonthReport } from '../monthly'
import type { AppData } from '../types'
import MuscleBars from './MuscleBars'
import './MonthlyReport.css'

interface Props {
  data: AppData
  today: string
}

/** 一覧に並べる件数（これを超えた分は「ほか◯件」） */
const SHOWN = 3
const PR_SHOWN = 1

const cssVar = (name: string, fallback: string) => {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
  } catch {
    return fallback
  }
}

const monthName = (m: string) => `${Number(m.slice(5, 7))}月`
const kg = (n: number) => `${Math.round(n * 10) / 10}kg`
/** 体重は小数1桁にそろえる（68 ではなく 68.0） */
const kgFixed = (n: number) => `${n.toFixed(1)}kg`

function Tile({ label, star, value, unit, sub, onClick }: {
  label: string; star?: boolean; value: string; unit?: string; sub: string; onClick?: () => void
}) {
  const body = (
    <>
      <span className="mr-tile-label">{star && <span className="mr-star" aria-hidden="true">★ </span>}{label}</span>
      <span className="mr-tile-num">{value}{unit && <span className="mr-tile-unit">{unit}</span>}</span>
      <span className="mr-tile-sub">{sub}</span>
      {onClick && <span className="mr-tile-go" aria-hidden="true">▸</span>}
    </>
  )
  return onClick
    ? <button type="button" className="mr-tile mr-tile-btn" onClick={onClick}>{body}</button>
    : <div className="mr-tile">{body}</div>
}

function GrowthRow({ g, kind }: { g: GrowthItem; kind: 'up' | 'flat' }) {
  const from = g.basis === 'prevMonth' ? '前月の最高' : '月の最初'
  const mark = g.pct > 0 ? `↑ +${g.pct}%` : g.pct < 0 ? `↓ ${signed(g.pct)}%` : '→ ±0%'
  return (
    <li className="mr-row">
      <div className="mr-row-line">
        <span className="mr-row-name">{g.name}</span>
        <span className={`mr-row-pct ${kind === 'up' ? 'mr-up' : ''}`}>{mark}</span>
      </div>
      <div className="mr-row-sub">{from} {g.from} → この月の最高 {kg(g.to)}</div>
    </li>
  )
}

function Calendar({ r }: { r: MonthReport }) {
  const lead = monthStartOffset(r.month)
  const days = daysInMonth(r.month)
  const trained = new Set(r.trainedDays)
  const m = Number(r.month.slice(5, 7))
  return (
    <div className="card">
      <h2 className="card-title">トレーニングした日</h2>
      <div className="mr-cal" role="img" aria-label={`${m}月のトレーニングした日 ${r.trainedDays.length}日`}>
        {['月', '火', '水', '木', '金', '土', '日'].map(d => <span key={d} className="mr-cal-h" aria-hidden="true">{d}</span>)}
        {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} aria-hidden="true" />)}
        {Array.from({ length: days }, (_, i) => {
          const day = i + 1
          const cls = [trained.has(day) ? 'mr-cal-t' : 'mr-cal-f', r.todayDay === day ? 'mr-cal-today' : ''].join(' ')
          return <span key={day} className={cls} aria-hidden="true">{day}</span>
        })}
      </div>
      <p className="mr-legend">
        <span className="mr-legend-dot" aria-hidden="true">●</span> トレーニングした日　
        <span aria-hidden="true">◯</span> 今日
      </p>
    </div>
  )
}

function WeightCard({ r }: { r: MonthReport }) {
  const w = r.weight
  if (!w) return null
  const colors = { data: cssVar('--data', '#1d4ed8'), border: cssVar('--border', '#d5d9e0'), muted: cssVar('--muted', '#545c6a') }
  const axis = { stroke: colors.border, tick: { fill: colors.muted, fontSize: 14 } }
  const m = Number(r.month.slice(5, 7))
  const end = r.elapsedDays
  const ticks = [1, Math.round((1 + end) / 2), end].filter((v, i, a) => a.indexOf(v) === i)
  const chart = w.points.map(p => ({ day: Number(p.date.slice(8, 10)), weight: p.weight }))
  const diffStr = w.diff === 0 ? '±0kg' : `${signed(w.diff)}kg`
  return (
    <div className="card">
      <h2 className="card-title">体重</h2>
      {w.points.length === 1 ? (
        <>
          <p className="mr-weight-line">{m}月の記録は1回：{kgFixed(w.first)}</p>
          <p className="mr-note">2回以上記録すると推移のグラフが出ます（記録画面の「調子」の欄で入力）</p>
        </>
      ) : (
        <>
          <p className="mr-weight-line">月初 {kgFixed(w.first)} → {r.isCurrent ? '最新' : '月末'} {kgFixed(w.last)}（{diffStr}）</p>
          {w.comment && <p className="mr-weight-comment">{w.comment}</p>}
          <div className="chart-box">
            <ResponsiveContainer width="100%" height={140}>
              <LineChart data={chart} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={colors.border} strokeDasharray="3 3" />
                <XAxis dataKey="day" type="number" domain={[1, Math.max(end, 2)]} ticks={ticks} tickFormatter={(d: number) => `${m}/${d}`} {...axis} />
                <YAxis width={44} domain={['auto', 'auto']} tickFormatter={(v: number) => String(Math.round(v * 10) / 10)} {...axis} />
                <Line type="monotone" dataKey="weight" stroke={colors.data} strokeWidth={2} dot={{ r: 3, fill: colors.data, stroke: colors.data }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </div>
  )
}

/** 分析タブの「月」表示：月の切り替え、4つの数字、筋肉、伸びた種目、体重、カレンダー */
export default function MonthlyReport({ data, today }: Props) {
  const [month, setMonth] = useState(() => initialMonth(data, today))
  const [showAllMuscles, setShowAllMuscles] = useState(false)
  const r = useMemo(() => monthReport(data, month, today), [data, month, today])

  const go = (n: number) => {
    setMonth(addMonths(month, n))
    setShowAllMuscles(false)
  }

  const prevLabel = r.prevSameDays ? '前月の同じ時期' : '前月'
  const noPrev = '比べる月がありません'
  const ratePct = r.stats.rate === undefined ? undefined : Math.round(r.stats.rate * 100)
  const prevRatePct = r.prev?.rate === undefined ? undefined : Math.round(r.prev.rate * 100)
  const rateSub = ratePct === undefined
    ? '初回は目標なし'
    : !r.prev ? noPrev
      : prevRatePct === undefined ? '前月は目標なし'
        : diffText(ratePct, prevRatePct, '%', prevLabel, `${prevRatePct}%`)

  const off = r.muscles.filter(m => m.level !== 'achieved')
  const inRange = r.muscles.filter(m => m.level === 'achieved')
  const allGood = r.muscles.length > 0 && off.length === 0
  const hasGrowth = r.gainers.length + r.stalled.length > 0
  const full = r.state === 'full'

  return (
    <>
      <div className="mr-nav">
        <button type="button" className="btn mr-nav-btn" aria-label="前の月" disabled={!r.canGoPrev} onClick={() => go(-1)}>‹</button>
        <div className="mr-nav-mid">
          <div className="mr-nav-title">{r.month.slice(0, 4)}年{Number(r.month.slice(5, 7))}月</div>
          {r.state !== 'noRecords' && (
            <div className="mr-nav-sub">{r.isCurrent ? `${r.elapsedDays}日まで・途中` : `記録 ${r.stats.sessions}回`}</div>
          )}
        </div>
        <button type="button" className="btn mr-nav-btn" aria-label="次の月" disabled={!r.canGoNext} onClick={() => go(1)}>›</button>
      </div>

      {r.state === 'noRecords' && <p className="empty">記録をつけると、月ごとのまとめがここに出ます</p>}

      {r.state === 'emptyMonth' && (
        <div className="empty mr-empty">
          <p>{monthName(r.month)}の記録はまだありません</p>
          {r.prevHasRecords && (
            <button type="button" className="btn" onClick={() => go(-1)}>‹ {monthName(addMonths(r.month, -1))}を見る</button>
          )}
        </div>
      )}

      {(r.state === 'sparse' || full) && (
        <>
          <div className="card">
            <div className="mr-tiles">
              <Tile label="トレーニング" value={String(r.stats.sessions)} unit="回"
                sub={r.prev ? diffText(r.stats.sessions, r.prev.sessions, '回', prevLabel) : noPrev} />
              <Tile label="総セット" value={String(r.stats.totalSets)} unit="セット"
                sub={r.prev ? diffText(r.stats.totalSets, r.prev.totalSets, 'セット', prevLabel, String(r.prev.totalSets)) : noPrev} />
              <Tile label="目標達成率" value={ratePct === undefined ? '―' : String(ratePct)} unit={ratePct === undefined ? undefined : '%'} sub={rateSub} />
              <Tile label="自己ベスト" star value={String(r.stats.prCount)} unit="件"
                sub={r.prev ? diffText(r.stats.prCount, r.prev.prCount, '件', prevLabel) : noPrev}
                onClick={full ? () => document.getElementById('mr-growth')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) : undefined} />
            </div>
          </div>

          {r.state === 'sparse' && (
            <p className="empty">
              {r.stats.sessions < FULL_REPORT_MIN_SESSIONS && r.elapsedDays < FULL_REPORT_MIN_DAYS
                ? `記録が${FULL_REPORT_MIN_SESSIONS}回以上あり、月の${FULL_REPORT_MIN_DAYS}日目になると、筋肉ごとの量を出します。`
                : r.stats.sessions < FULL_REPORT_MIN_SESSIONS
                  ? `記録が${FULL_REPORT_MIN_SESSIONS}回以上ある月に、筋肉ごとの量を出します。`
                  : `月の${FULL_REPORT_MIN_DAYS}日目から、筋肉ごとの量を出します。`}
            </p>
          )}
        </>
      )}

      {full && (
        <>
          <div className="card">
            <h2 className="card-title">筋肉ごと（週平均）</h2>
            {r.muscles.length === 0 ? (
              <p className="mr-note">この月は筋肉ごとの記録がありません</p>
            ) : allGood ? (
              <p className="mr-allgood">{r.muscles.length}の筋肉がすべて目標の範囲内でした ◎</p>
            ) : (
              <>
                <p className="mr-lead">目標の範囲内は{r.muscles.length}のうち<b>{inRange.length}</b>。外れている筋肉は次のとおりです。</p>
                <MuscleBars items={off} weekEnded={!r.isCurrent} />
              </>
            )}
            {r.muscles.length > 0 && inRange.length > 0 && (
              <>
                <button type="button" className="btn mr-more-btn" aria-expanded={showAllMuscles} onClick={() => setShowAllMuscles(v => !v)}>
                  {allGood ? `${r.muscles.length}の筋肉をすべて見る` : `ほか${inRange.length}件（範囲内）を見る`} {showAllMuscles ? '▾' : '▸'}
                </button>
                {showAllMuscles && <MuscleBars items={inRange} weekEnded={!r.isCurrent} />}
              </>
            )}
            <p className="mr-note">{Number(r.month.slice(5, 7))}月の合計を{Math.round(r.weeks * 10) / 10}週で割った値です。目標は今の週の目標を使っています。</p>
          </div>

          <div className="card" id="mr-growth">
            <h2 className="card-title">種目の伸び</h2>
            {r.gainers.length > 0 && (
              <>
                <h3 className="mr-sub-title">よく伸びた種目（推定1RM）</h3>
                <ul className="mr-rows">{r.gainers.slice(0, SHOWN).map(g => <GrowthRow key={g.name} g={g} kind="up" />)}</ul>
                {r.gainers.length > SHOWN && <p className="mr-more">ほか{r.gainers.length - SHOWN}件</p>}
              </>
            )}
            {r.stalled.length > 0 && (
              <>
                <h3 className="mr-sub-title">伸びが止まっている種目</h3>
                <ul className="mr-rows">{r.stalled.slice(0, SHOWN).map(g => <GrowthRow key={g.name} g={g} kind="flat" />)}</ul>
                {r.stalled.length > SHOWN && <p className="mr-more">ほか{r.stalled.length - SHOWN}件</p>}
                <p className="mr-note">目標の調整は記録画面で行います。</p>
              </>
            )}
            {!hasGrowth && <p className="mr-note">同じ種目を月に2回以上記録すると、伸びがここに出ます</p>}
            {r.prs.length > 0 && (
              <p className="mr-pr">
                <span className="mr-star" aria-hidden="true">★</span> 自己ベスト更新：{r.prs[0].name} {kg(r.prs[0].e1rm)}
                {r.prs.length > PR_SHOWN && ` ほか${r.prs.length - PR_SHOWN}件`}
              </p>
            )}
          </div>
        </>
      )}

      {(r.state === 'sparse' || full) && <WeightCard r={r} />}
      {full && <Calendar r={r} />}
    </>
  )
}
