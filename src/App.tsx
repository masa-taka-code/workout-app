import { useEffect, useState } from 'react'
import type { ComponentType } from 'react'
import { useAppData } from './storage'
import { localToday, weekStart } from './logic'
import { restoreSession } from './components/todayLogic'
import { nextWeeklyTargets } from './weekly'
import { withReallocatedPlan } from './split'
import type { ScreenProps, Session } from './types'
import Today from './screens/Today'
import History from './screens/History'
import Analysis from './screens/Analysis'
import Exercises from './screens/Exercises'
import Settings from './screens/Settings'
import ErrorBoundary from './components/ErrorBoundary'
import TabIcon from './components/TabIcon'
import UndoToast from './components/UndoToast'
import SplitPlanner from './components/SplitPlanner'
import type { ConfirmedInfo } from './components/SplitPlanner'
import { canRestoreToday, undoConfirm } from './splitUi'

const TABS = [
  { id: 'today', label: '記録', Screen: Today },
  { id: 'history', label: '履歴', Screen: History },
  { id: 'analysis', label: '分析', Screen: Analysis },
  { id: 'exercises', label: '種目', Screen: Exercises },
  { id: 'settings', label: '設定', Screen: Settings },
] as const satisfies readonly { id: string; label: string; Screen: ComponentType<ScreenProps> }[]

type Tab = (typeof TABS)[number]['id']
const TAB_KEY = 'workout-app:tab'

function loadTab(): Tab {
  try {
    const saved = localStorage.getItem(TAB_KEY)
    return TABS.find(t => t.id === saved)?.id ?? 'today'
  } catch {
    return 'today'
  }
}

/** 取り消しのない短い知らせ（4秒で消える。UndoToast と同じ位置・見た目） */
function Notice({ message, onExpire }: { message: string; onExpire: () => void }) {
  useEffect(() => {
    const t = setTimeout(onExpire, 4000)
    return () => clearTimeout(t)
    // onExpire は毎回作り直されるので、message が変わったときだけ数え直す
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message])
  return (
    <div className="undo-toast undo-toast-above" role="status" style={{ padding: '12px 16px' }}>
      <span className="undo-text">{message}</span>
    </div>
  )
}

export default function App() {
  const [data, setData] = useAppData()
  const [tab, setTab] = useState<Tab>(loadTab)

  // 週が変わっていたら、週目標を1回だけ見直す（起動時と、アプリを開いたまま週をまたいで表示に戻ったとき）
  useEffect(() => {
    const review = () => {
      const today = localToday()
      setData(prev =>
        weekStart(today) === prev.lastRampWeek
          ? prev
          : withReallocatedPlan({ ...prev, weeklyTargets: nextWeeklyTargets(prev, today), lastRampWeek: weekStart(today) }, today),
      )
    }
    review()
    const onVisible = () => {
      if (document.visibilityState === 'visible') review()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [setData])

  const select = (t: Tab) => {
    setTab(t)
    try {
      localStorage.setItem(TAB_KEY, t)
    } catch {
      /* 保存できない環境では無視 */
    }
  }

  // 履歴で削除した記録を5秒間だけ取り消せるように覚えておく（タブを移っても残す。続けて消したぶんはまとめて戻す）
  const [deleted, setDeleted] = useState<{ sessions: Session[]; message: string } | null>(null)
  const onDeleted = (session: Session, message: string) =>
    setDeleted(prev => {
      const sessions = [...(prev?.sessions ?? []), session]
      return { sessions, message: sessions.length === 1 ? message : `${sessions.length}件の記録を削除しました` }
    })

  // 週のメニュー作りの画面と、確定したあと5秒だけ出す取り消し
  const [splitSheet, setSplitSheet] = useState<'view' | 'new' | null>(null)
  const [splitUndo, setSplitUndo] = useState<ConfirmedInfo | null>(null)
  // 取り消したとき、今日の記録は戻さずメニューだけ戻した場合の短い知らせ
  const [splitNotice, setSplitNotice] = useState<string | null>(null)
  // 今日の完了セット数。増減したら、メニュー確定のトーストは閉じる（セット完了のトーストと重ねない。完了のほうを優先）
  const todayDone = (data.sessions.find(s => s.date === localToday())?.entries ?? []).reduce((a, e) => a + e.sets.filter(x => x.done).length, 0)
  const [seenDone, setSeenDone] = useState(todayDone)
  if (seenDone !== todayDone) {
    setSeenDone(todayDone)
    if (splitUndo) setSplitUndo(null)
  }

  // 同じタブで落ちた場合も作り直せるように、戻すたびに番号を変えて ErrorBoundary を新しくする
  const [resetCount, setResetCount] = useState(0)
  const resetToToday = () => {
    select('today')
    setResetCount(n => n + 1)
  }

  const { Screen } = TABS.find(t => t.id === tab) ?? TABS[0]

  return (
    <>
      <ErrorBoundary key={`${tab}-${resetCount}`} onReset={resetToToday}>
        {tab === 'history' ? <History data={data} setData={setData} onDeleted={onDeleted} /> : <Screen data={data} setData={setData} onOpenSplit={setSplitSheet} />}
      </ErrorBoundary>
      {deleted && (
        <UndoToast
          above
          message={deleted.message}
          onUndo={() => {
            const snaps = deleted.sessions
            setData(prev => snaps.reduce(restoreSession, prev))
            setDeleted(null)
          }}
          onExpire={() => setDeleted(null)}
        />
      )}
      {splitSheet && (
        <SplitPlanner
          data={data}
          setData={setData}
          today={localToday()}
          mode={splitSheet}
          onClose={() => setSplitSheet(null)}
          onConfirmed={setSplitUndo}
        />
      )}
      {splitUndo && (
        <UndoToast
          above
          message={splitUndo.message}
          onUndo={() => {
            const snap = splitUndo.snapshot
            // 完了セットができていたら今日の記録は戻らない。その場合だけ知らせる
            if (snap.restoreToday && !canRestoreToday(data, snap)) setSplitNotice('メニューだけ元に戻しました')
            setData(prev => undoConfirm(prev, snap))
            setSplitUndo(null)
          }}
          onExpire={() => setSplitUndo(null)}
        />
      )}
      {splitNotice && !splitUndo && <Notice message={splitNotice} onExpire={() => setSplitNotice(null)} />}
      <nav className="tabbar" aria-label="メニュー">
        {TABS.map(t => (
          <button key={t.id} aria-current={tab === t.id ? 'page' : undefined} onClick={() => select(t.id)}>
            <TabIcon name={t.id} />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </>
  )
}
