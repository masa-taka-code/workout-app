/** 記録画面でたたんだ「今日の調子」の1行の文字列（体重の入力済み・未入力で変わる） */
export function condSummary(condLabel: string, bodyWeight: number | undefined): string {
  const bw = bodyWeight !== undefined && bodyWeight > 0 ? `体重 ${bodyWeight}kg` : '体重を入力'
  return `調子：${condLabel}・${bw}`
}
