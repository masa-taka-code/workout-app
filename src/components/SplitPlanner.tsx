import { useMemo, useState } from 'react'
import type { Muscle, ScreenProps, SplitDayKind, SplitType } from '../types'
import { MUSCLES } from '../types'
import { CATALOG, catalogToExercise } from '../catalog'
import type { CatalogItem } from '../catalog'
import { weeklyTarget } from '../logic'
import { uid } from '../storage'
import {
  DEFAULT_WEEKDAYS, MAX_SETS_PER_EX, SPLIT_DAY_LABELS, buildSplitPlan, defaultMinutesFor, estimateMinutes, projectedVolume, splitOptions, suggestLongerMinutes,
} from '../split'
import { applyEdits, confirmPlan, dayLabel, editKey, planVerdict, shortfallsOf, suggestForMuscle } from '../splitUi'
import type { PlanEdits, PlanSnapshot } from '../splitUi'
import MuscleBars from './MuscleBars'
import './SplitPlanner.css'

export interface ConfirmedInfo {
  message: string
  snapshot: PlanSnapshot
}

interface Props extends Pick<ScreenProps, 'data' | 'setData'> {
  today: string
  /** 'view'：今のメニューを見る・変える。'new'：条件を選び直して組む（初期値は今のメニュー） */
  mode: 'view' | 'new'
  onClose: () => void
  onConfirmed: (info: ConfirmedInfo) => void
}

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]
const DAY_NAMES = ['日', '月', '火', '水', '木', '金', '土']
const COUNTS = [2, 3, 4, 5, 6]
const MINUTES = [45, 60, 75, 90]
const MAX_FOCUS = 3

const TYPE_NAMES: Record<SplitType, string> = {
  full: '全身', upper_lower: '上半身・下半身', full_upper_lower: '全身＋上下', ppl: '押す・引く・脚', upper_lower_ppl: '上下＋押す引く脚',
}
const describeKinds = (kinds: SplitDayKind[]) => kinds.map(k => SPLIT_DAY_LABELS[k]).join(' → ')
const num = (n: number) => String(Math.round(n * 10) / 10)

/** 週のメニュー作り（全画面の1枚）。上から設定、下に下見。既定のまま「このメニューで始める」で確定できる */
export default function SplitPlanner({ data, setData, today, mode, onClose, onConfirmed }: Props) {
  const current = data.splitPlan
  const scheduleDays = data.schedule?.days ?? []
  const initialN = current ? current.days.length : scheduleDays.length >= 2 && scheduleDays.length <= 6 ? scheduleDays.length : 3

  const defaultWeekdays = (n: number): number[] => {
    if (current && current.days.length === n && current.days.every(d => d.weekday !== undefined)) return current.days.map(d => d.weekday as number)
    return scheduleDays.length === n ? scheduleDays : (DEFAULT_WEEKDAYS[n] ?? [])
  }

  const [n, setN] = useState(initialN)
  const [optKey, setOptKey] = useState<'auto' | SplitType>(() => {
    const first = splitOptions(initialN)[0]
    return current && first && current.type !== first.type ? current.type : 'auto'
  })
  const [weekdays, setWeekdays] = useState<number[]>(() => defaultWeekdays(initialN))
  const [touched, setTouched] = useState(false)
  // 1回の時間：選ぶまでは週の回数に合わせた既定（週2〜3回は75分、4回以上は60分）。選んだら以後はそれを使う
  const [minutes, setMinutes] = useState(current?.minutes ?? defaultMinutesFor(initialN))
  const [minutesTouched, setMinutesTouched] = useState(current?.minutes !== undefined)
  const [focus, setFocus] = useState<Muscle[]>(current?.focus ?? [])
  // 今のメニューをそのまま見ている間は true（条件を変えたら組み直す）
  const [useCurrent, setUseCurrent] = useState(mode === 'view' && !!current)
  // 「種目に追加」で足した種目の id（組み直しても必ずメニューに入れる）
  const [pinned, setPinned] = useState<string[]>([])
  const [edits, setEdits] = useState<PlanEdits>({})
  const [openRow, setOpenRow] = useState<string | null>(null)

  const options = splitOptions(n)

  const built = useMemo(() => {
    const opts = splitOptions(n)
    const pick = optKey === 'auto' ? opts[0] : (opts.find(o => o.type === optKey) ?? opts[0])
    return pick
      ? buildSplitPlan(data, CATALOG, today, {
          type: pick.type, kinds: pick.kinds, minutes, focus, pinned, weekdays: weekdays.length === n ? weekdays : undefined,
        })
      : undefined
  }, [data, today, optKey, minutes, focus, weekdays, pinned, n])

  // 時間を延ばすと不足が減るときの案内（次の段以降の時間で組んでみて判定）
  const longer = useMemo(() => {
    if (!built || built.shortfalls.length === 0) return undefined
    const opts = splitOptions(n)
    const pick = optKey === 'auto' ? opts[0] : (opts.find(o => o.type === optKey) ?? opts[0])
    return pick ? suggestLongerMinutes(data, CATALOG, today, { type: pick.type, kinds: pick.kinds, minutes, focus, pinned }) : undefined
  }, [data, today, built, optKey, minutes, focus, pinned, n])

  const basePlan = useCurrent && current ? current : built?.plan
  const plan = useMemo(() => (basePlan ? applyEdits(basePlan, edits) : undefined), [basePlan, edits])
  const volume = useMemo(() => (plan ? projectedVolume(plan, data.exercises) : {}), [plan, data.exercises])
  const verdict = planVerdict(volume, data.weeklyTargets)
  const shortfalls = shortfallsOf(volume, data.weeklyTargets)
  const missing = useCurrent ? [] : (built?.missing ?? [])
  const byId = new Map(data.exercises.map(e => [e.id, e]))

  const candidateFor = (muscle: Muscle) =>
    missing.find(m => m.muscle === muscle && m.candidates.length > 0)?.candidates[0] ?? suggestForMuscle(muscle, data.exercises, CATALOG)

  const changed = () => {
    setUseCurrent(false)
    setEdits({})
    setOpenRow(null)
  }
  const changeCount = (c: number) => {
    setN(c)
    setOptKey('auto')
    if (!touched) setWeekdays(defaultWeekdays(c))
    if (!minutesTouched) setMinutes(defaultMinutesFor(c))
    changed()
  }
  const toggleDay = (d: number) => {
    setTouched(true)
    setWeekdays(w => (w.includes(d) ? w.filter(x => x !== d) : [...w, d]))
    changed()
  }
  const toggleFocus = (m: Muscle) => {
    setFocus(f => (f.includes(m) ? f.filter(x => x !== m) : f.length >= MAX_FOCUS ? f : [...f, m]))
    changed()
  }
  const setSets = (dayId: string, exId: string, sets: number | null) => setEdits(e => ({ ...e, [editKey(dayId, exId)]: sets }))

  const addFromCatalog = (item: CatalogItem) => {
    const existing = data.exercises.find(e => e.name === item.name)
    const id = existing?.id ?? uid()
    setData(prev => (prev.exercises.some(e => e.name === item.name)
      ? prev
      : { ...prev, exercises: [...prev.exercises, { ...catalogToExercise(item), id }] }))
    setPinned(p => (p.includes(id) ? p : [...p, id]))
    changed()
  }

  const unchanged = useCurrent && Object.keys(edits).length === 0
  const confirm = () => {
    if (!plan) return
    if (unchanged) {
      onClose()
      return
    }
    const wd = weekdays.length === n ? weekdays : undefined
    const r = confirmPlan(data, plan, today, wd)
    setData(prev => confirmPlan(prev, plan, today, wd).data)
    const message =
      r.mode === 'kept' ? 'メニューを保存しました。今日の記録はそのまま残り、次回から使います'
      : r.mode === 'replaced' ? 'メニューを保存しました。今日の予定も入れ替えました'
      : 'メニューを保存しました'
    onConfirmed({ message, snapshot: r.snapshot })
    onClose()
  }

  // 種目が1つもない日（確定はできるが、その日は順番で飛ばされる）
  const emptyDays = plan
    ? plan.days.flatMap((d, i) => (d.items.some(it => byId.has(it.exerciseId)) ? [] : [`${i + 1}日目（${SPLIT_DAY_LABELS[d.kind]}）`]))
    : []
  const limitMinutes = plan?.minutes ?? minutes

  const dayCountMsg =
    weekdays.length === n ? `${n}日を選びました ✓` : weekdays.length < n ? `あと${n - weekdays.length}日選ぶと曜日も割り当てます（選んだ ${weekdays.length}日）` : `${n}日までです。あと${weekdays.length - n}日外すと曜日も割り当てます`

  return (
    <div className="sp" role="dialog" aria-modal="true" aria-label="週のメニュー">
      <header className="sp-bar">
        <button type="button" className="sp-close" aria-label="閉じる" onClick={onClose}>×</button>
        <h1 className="sp-title">{current ? 'メニューを見る・変える' : 'メニューを組む'}</h1>
      </header>

      <div className="sp-body">
        <section className="sp-sec">
          <h2 className="sp-q">週に何回？</h2>
          <div className="sp-counts" role="group" aria-label="週の回数">
            {COUNTS.map(c => (
              <button key={c} type="button" className="btn sp-count" aria-pressed={n === c} onClick={() => changeCount(c)}>
                {c}<span className="sp-unit">回</span>
              </button>
            ))}
          </div>
        </section>

        <section className="sp-sec">
          <h2 className="sp-q">分け方</h2>
          <div className="sp-opts" role="radiogroup" aria-label="分け方">
            <Option
              checked={optKey === 'auto'}
              name="おまかせ" badge="おすすめ"
              desc={options[0] ? `${TYPE_NAMES[options[0].type]}：${describeKinds(options[0].kinds)}` : ''}
              onSelect={() => { setOptKey('auto'); changed() }}
            />
            {options.slice(1).map(o => (
              <Option
                key={o.type} checked={optKey === o.type} name={TYPE_NAMES[o.type]}
                desc={describeKinds(o.kinds)}
                onSelect={() => { setOptKey(o.type); changed() }}
              />
            ))}
          </div>
        </section>

        <section className="sp-sec">
          <h2 className="sp-q">曜日</h2>
          <div className="sp-days" role="group" aria-label="トレーニングする曜日">
            {WEEK_ORDER.map(d => (
              <button key={d} type="button" className="btn" aria-pressed={weekdays.includes(d)} onClick={() => toggleDay(d)}>{DAY_NAMES[d]}</button>
            ))}
          </div>
          <p className={`sp-note${weekdays.length === n ? ' sp-ok' : ''}`}>{dayCountMsg}</p>
        </section>

        <section className="sp-sec">
          <h2 className="sp-q">1回の時間</h2>
          <div className="seg" role="group" aria-label="1回の時間">
            {MINUTES.map(m => (
              <button key={m} type="button" className="btn sp-min" aria-pressed={minutes === m} onClick={() => { setMinutes(m); setMinutesTouched(true); changed() }}>{m}分</button>
            ))}
          </div>
        </section>

        <section className="sp-sec">
          <h2 className="sp-q">重点の筋肉 <span className="sp-opt-tag">任意・最大{MAX_FOCUS}つ</span></h2>
          <div className="sp-focus" role="group" aria-label="重点の筋肉">
            {MUSCLES.map(m => (
              <button
                key={m} type="button" className="btn" aria-pressed={focus.includes(m)}
                disabled={!focus.includes(m) && focus.length >= MAX_FOCUS} onClick={() => toggleFocus(m)}
              >
                {m}
              </button>
            ))}
          </div>
        </section>

        {plan && (
          <>
            <h2 className="sp-head">できあがりの下見</h2>
            <div className="card sp-verdict" aria-live="polite">
              <span className={`sp-dot${verdict.inRange === verdict.total ? ' sp-dot-good' : ' sp-dot-warn'}`} aria-hidden="true">
                {verdict.inRange === verdict.total ? '✓' : '!'}
              </span>
              <div>
                <p className="sp-vtext">
                  <span className="sp-tier"><span aria-hidden="true">◎ </span>範囲内 {verdict.inRange}</span>
                  <span aria-hidden="true">・</span>
                  <span className="sp-tier"><span aria-hidden="true">○ </span>あと少し {verdict.near.length}</span>
                  <span aria-hidden="true">・</span>
                  <span className="sp-tier"><span aria-hidden="true">△ </span>不足 {verdict.low.length}</span>
                  {verdict.over.length > 0 && (
                    <>
                      <span aria-hidden="true">・</span>
                      <span className="sp-tier"><span aria-hidden="true">▲ </span>上限超え {verdict.over.length}</span>
                    </>
                  )}
                  <span className="sp-vtotal sp-tier">（{verdict.total}の筋肉）</span>
                </p>
                {verdict.low.length > 0 && <p className="muted">不足：{verdict.low.join('・')}</p>}
                {verdict.near.length > 0 && <p className="muted">あと少し：{verdict.near.join('・')}</p>}
                {verdict.over.length > 0 && <p className="muted">多い：{verdict.over.join('・')}</p>}
              </div>
            </div>
            {built?.backToBack && !useCurrent && (
              <p className="sp-note">同じ筋肉が連日になる日があります。連日の日は限界まで追い込まないでください。</p>
            )}

            {plan.days.map(day => {
              const sets = day.items.reduce((a, i) => a + i.sets, 0)
              return (
                <section key={day.id} className="card sp-day">
                  <div className="sp-dayhead">
                    <h3 className="sp-dayname">
                      {day.weekday !== undefined && <span className="sp-wd">{DAY_NAMES[day.weekday]}　</span>}
                      {dayLabel(plan, day)}
                    </h3>
                    <span className="muted sp-daysum">{day.items.length}種目・{sets}セット・約{estimateMinutes(day.items, data.restSeconds)}分</span>
                  </div>
                  {estimateMinutes(day.items, data.restSeconds) > limitMinutes && (
                    <p className="sp-note sp-warn-line">見込み {estimateMinutes(day.items, data.restSeconds)}分（上限 {limitMinutes}分を超えます）</p>
                  )}
                  {day.items.map(it => {
                    const ex = byId.get(it.exerciseId)
                    if (!ex) return null
                    const k = editKey(day.id, it.exerciseId)
                    const open = openRow === k
                    return (
                      <div key={k} className={`sp-item${open ? ' sp-item-open' : ''}`}>
                        <button type="button" className="sp-row" aria-expanded={open} onClick={() => setOpenRow(open ? null : k)}>
                          <span className="sp-exname">{ex.name}</span>
                          <span className="sp-sets">{it.sets}セット</span>
                          <span className="sp-caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
                        </button>
                        {open && (
                          <div className="sp-panel">
                            <div className="sp-stepper">
                              <button type="button" className="btn" aria-label={`${ex.name}のセットを減らす`} disabled={it.sets <= 1} onClick={() => setSets(day.id, it.exerciseId, it.sets - 1)}>−</button>
                              <span className="sp-stepval">{it.sets}<span className="sp-unit"> セット</span></span>
                              <button type="button" className="btn" aria-label={`${ex.name}のセットを増やす`} disabled={it.sets >= MAX_SETS_PER_EX} onClick={() => setSets(day.id, it.exerciseId, it.sets + 1)}>＋</button>
                            </div>
                            <p className="muted">手で変えたセット数は毎週そのまま使います</p>
                            <p className="muted">
                              {ex.primary.slice(0, 2).map(m => `${m} 週${num(volume[m] ?? 0)}セット（目標${weeklyTarget(data.weeklyTargets, m)}）`).join('／')}
                            </p>
                            <button type="button" className="btn" onClick={() => { setSets(day.id, it.exerciseId, null); setOpenRow(null) }}>この日から外す</button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                  {day.items.length === 0 && <p className="muted">この日の種目がありません</p>}
                </section>
              )
            })}

            <section className="card" id="sp-bars">
              <h3 className="card-title">筋肉ごとの週のセット数</h3>
              <p className="sp-note">目標は筋肉ごとに10〜20セット。主に使う筋肉を1、補助で使う筋肉を0.5と数えます。</p>
              <MuscleBars
                items={MUSCLES.map(m => ({ muscle: m, volume: volume[m] ?? 0, target: weeklyTarget(data.weeklyTargets, m) }))}
                weekEnded
              />
            </section>

            {shortfalls.length > 0 && (
              <section className="card">
                <h3 className="card-title">足りない筋肉</h3>
                <ul className="sp-short">
                  {shortfalls.map(s => {
                    const cand = candidateFor(s.muscle)
                    return (
                      <li key={s.muscle}>
                        <p><span aria-hidden="true">△ </span>{s.muscle}：週{num(s.projected)}セット（目標{s.target}）</p>
                        {cand && (
                          <button type="button" className="btn" onClick={() => addFromCatalog(cand)}>{cand.name}を種目に追加</button>
                        )}
                      </li>
                    )
                  })}
                </ul>
                {shortfalls.some(s => candidateFor(s.muscle)) && (
                  <p className="sp-note">時間の上限があるため、他の種目のセットが減ることがあります。</p>
                )}
                {!useCurrent && longer && (
                  <button type="button" className="btn" onClick={() => { setMinutes(longer.minutes); setMinutesTouched(true); changed() }}>
                    1回の時間を{longer.minutes}分にすると、{longer.fixed.join('・')}が入ります
                  </button>
                )}
                <p className="sp-note">1回の時間や、1回あたりの量の上限に収めた結果です。重点の筋肉や時間を変えると増やせます。</p>
              </section>
            )}
          </>
        )}
      </div>

      <footer className="sp-foot">
        {emptyDays.length > 0 && (
          <p className="sp-empty-warn" role="status">
            {emptyDays.map(d => `${d}に種目がありません。`).join('')}種目を追加するか、回数・分け方を変えてください。このまま確定すると、種目のない日は順番で飛ばされます。
          </p>
        )}
        <button type="button" className="btn btn-primary sp-go" disabled={!plan} onClick={confirm}>
          {unchanged ? '閉じる' : current ? 'このメニューに変える' : 'このメニューで始める'}
        </button>
      </footer>
    </div>
  )
}

function Option({ checked, name, badge, desc, onSelect }: { checked: boolean; name: string; badge?: string; desc: string; onSelect: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={checked} className="sp-choice" onClick={onSelect}>
      <span className="sp-radio" aria-hidden="true">{checked ? '✓' : ''}</span>
      <span className="sp-choicetext">
        <span className="sp-choicename">{name}{badge && <span className="sp-badge">{badge}</span>}</span>
        <span className="sp-choicedesc">{desc}</span>
      </span>
    </button>
  )
}
