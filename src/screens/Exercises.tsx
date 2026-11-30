import { useState } from 'react'
import type { Exercise, ScreenProps } from '../types'
import { BODY_PARTS, EQUIPMENTS } from '../types'
import { doneSets, localToday } from '../logic'
import { uid } from '../storage'
import { CATALOG, catalogToExercise } from '../catalog'
import { dayLetter, planHasExercise, planVerdict, removeExerciseFromPlans, swapWithPrevious } from '../splitUi'
import { projectedVolume, SPLIT_DAY_LABELS } from '../split'
import ExerciseForm from '../components/ExerciseForm'
import { newDraft } from '../components/exerciseValidation'
import type { ExerciseDraft } from '../components/exerciseValidation'
import './Exercises.css'

/** 編集中の対象：'new' は新規追加、それ以外は種目の id */
type Editing = 'new' | string | null

export default function Exercises({ data, setData, onOpenSplit }: ScreenProps) {
  const [editing, setEditing] = useState<Editing>(null)
  const [browsing, setBrowsing] = useState(false)

  /** その種目の完了セットがある entry の数 */
  const recordCount = (id: string) =>
    data.sessions.reduce((n, s) => n + s.entries.filter(e => e.exerciseId === id && doneSets(e).length > 0).length, 0)

  const save = (draft: ExerciseDraft) => {
    const id = editing
    setData(prev => ({
      ...prev,
      exercises:
        id === 'new'
          ? [...prev.exercises, { id: uid(), ...draft }]
          : prev.exercises.map(e => (e.id === id ? { ...draft, id: e.id } : e)),
    }))
    setEditing(null)
  }

  const addFromCatalog = (item: (typeof CATALOG)[number]) => {
    setData(prev => prev.exercises.some(e => e.name === item.name)
      ? prev
      : { ...prev, exercises: [...prev.exercises, { ...catalogToExercise(item), id: uid() }] })
  }

  const remove = (ex: Exercise) => {
    const n = recordCount(ex.id)
    const msg = n > 0
      ? `この種目の記録が${n}回あります。種目を削除しても過去の記録は残りますが、分析と目標算出には使われなくなります。削除しますか？`
      : '削除しますか？'
    const inPlan = planHasExercise(data.splitPlan, ex.id)
    if (!window.confirm(inPlan ? `${msg}\n週のメニューからも外れます。` : msg)) return
    setData(prev => removeExerciseFromPlans({ ...prev, exercises: prev.exercises.filter(e => e.id !== ex.id) }, ex.id))
    setEditing(null)
  }

  const editingEx = editing && editing !== 'new' ? data.exercises.find(e => e.id === editing) : undefined

  if (editing === 'new' || editingEx) {
    return (
      <section className="screen">
        <h1 className="screen-title">{editingEx ? '種目を編集' : '種目を追加'}</h1>
        <ExerciseForm
          key={editing}
          initial={editingEx ? { ...editingEx } : newDraft()}
          others={data.exercises.filter(e => e.id !== editingEx?.id)}
          onSave={save}
          onCancel={() => setEditing(null)}
          onDelete={editingEx ? () => remove(editingEx) : undefined}
        />
      </section>
    )
  }

  return (
    <section className="screen">
      <h1 className="screen-title">種目</h1>
      <PlanCard data={data} setData={setData} onOpenSplit={onOpenSplit} />
      <div className="ex-actions">
        <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>＋ 追加</button>
        <button type="button" className="btn" aria-expanded={browsing} onClick={() => setBrowsing(b => !b)}>カタログから選ぶ</button>
      </div>

      {browsing && (
        <div className="stack ex-catalog">
          {BODY_PARTS.map(part => {
            const list = CATALOG.filter(c => c.part === part && !data.exercises.some(e => e.name === c.name))
            if (list.length === 0) return null
            return (
              <div key={part} className="stack">
                <h2 className="ex-part">{part}</h2>
                {list.map(item => (
                  <div key={item.name} className="ex-cat-row">
                    <div className="ex-cat-text">
                      <span className="ex-name">
                        {item.name}
                        {item.lengthened && <span className="badge badge-info ex-cat-badge">伸張位</span>}
                      </span>
                      <span className="ex-meta">主：{item.primary.join('・')}</span>
                    </div>
                    <button type="button" className="btn" aria-label={`${item.name}を追加`} onClick={() => addFromCatalog(item)}>追加</button>
                  </div>
                ))}
              </div>
            )
          })}
          <button type="button" className="btn" onClick={() => setBrowsing(false)}>閉じる</button>
        </div>
      )}

      {data.exercises.length === 0 && <p className="empty">種目がありません。「＋ 追加」から登録してください。</p>}

      {BODY_PARTS.map(part => {
        const list = data.exercises.filter(e => e.part === part)
        if (list.length === 0) return null
        return (
          <div key={part} className="stack">
            <h2 className="ex-part">{part}</h2>
            {list.map(ex => (
              <button key={ex.id} type="button" className="ex-item" onClick={() => setEditing(ex.id)}>
                <span className="ex-item-head">
                  <span className="ex-name">{ex.name}</span>
                  <span className="ex-count">記録 {recordCount(ex.id)}回</span>
                </span>
                <span className="ex-meta">{EQUIPMENTS.find(q => q.value === (ex.equipment ?? 'other'))?.label}・{ex.repMin}〜{ex.repMax}回・+{ex.increment}kg・{ex.sets}セット・RIR {ex.targetRir}</span>
                <span className="ex-meta">
                  主：{ex.primary.join('・') || 'なし'}
                  {ex.secondary.length > 0 && `／補助：${ex.secondary.join('・')}`}
                </span>
              </button>
            ))}
          </div>
        )
      })}
    </section>
  )
}

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]
const DAY_NAMES = ['日', '月', '火', '水', '木', '金', '土']

/** 種目タブの先頭：週のメニューのカード（日ごとの並び、見る・変える、組み直す、1つ前に戻す） */
function PlanCard({ data, setData, onOpenSplit }: ScreenProps) {
  const plan = data.splitPlan
  if (!plan) {
    return (
      <div className="card">
        <h2 className="card-title">週のメニュー</h2>
        <p className="muted">週のメニューはまだありません</p>
        {onOpenSplit && <button type="button" className="btn ex-plan-btn" onClick={() => onOpenSplit('new')}>メニューを組む</button>}
      </div>
    )
  }
  const verdict = planVerdict(projectedVolume(plan, data.exercises), data.weeklyTargets)
  const todayW = new Date(`${localToday()}T00:00:00`).getDay()
  const hasWeekdays = plan.days.every(d => d.weekday !== undefined)
  const cells = hasWeekdays
    ? WEEK_ORDER.map(w => ({ key: String(w), head: DAY_NAMES[w], day: plan.days.find(d => d.weekday === w), today: w === todayW }))
    : plan.days.map((d, i) => ({ key: d.id, head: `${i + 1}日目`, day: d, today: false }))
  return (
    <div className="card">
      <div className="card-head">
        <h2 className="card-title">週のメニュー</h2>
        <span className="muted">週{plan.days.length}回</span>
      </div>
      <ul className={`ex-week${hasWeekdays ? '' : ' ex-week-seq'}`}>
        {cells.map(c => (
          <li key={c.key} className={`ex-weekcell${c.day ? ' ex-weekcell-on' : ''}${c.today ? ' ex-weekcell-today' : ''}`}>
            <span className="ex-weekhead">{c.head}</span>
            <span className="ex-weekmark">{c.day ? dayLetter(plan, c.day) : '休み'}</span>
            {c.day && !hasWeekdays && <span className="ex-weekkind">{SPLIT_DAY_LABELS[c.day.kind]}</span>}
            {c.today && <span className="ex-weektoday">今日</span>}
          </li>
        ))}
      </ul>
      <p className="ex-plan-verdict">
        {verdict.inRange === verdict.total
          ? `${verdict.total}の筋肉がすべて目標の範囲内`
          : `◎ 範囲内 ${verdict.inRange}・○ あと少し ${verdict.near.length}・△ 不足 ${verdict.low.length}（${verdict.total}の筋肉）`}
      </p>
      {onOpenSplit && (
        <div className="ex-plan-btns">
          <button type="button" className="btn ex-plan-btn" onClick={() => onOpenSplit('view')}>見る・変える</button>
          <button type="button" className="btn ex-plan-btn" onClick={() => onOpenSplit('new')}>組み直す</button>
        </div>
      )}
      {data.previousSplitPlan && (
        <button type="button" className="btn btn-ghost ex-plan-btn" onClick={() => setData(prev => swapWithPrevious(prev))}>1つ前のメニューに戻す</button>
      )}
    </div>
  )
}
