# ah-track-money（TallyLite）

Alfred 的記帳 web app，產品名 TallyLite；GitHub `Alfred-H6643/Tally-Lite`（public，不放任何金鑰），Vercel 專案 `tally-lite`，推上 main 會自動部署。目前沒有待處理的需求；他提到要接續前面的工作時才翻下面的紀錄，無關的對話不主動提。

## 給 Claude 讀帳的 API

`api/agent/transactions.ts`、`api/agent/budgets.ts`，用 Vercel 環境變數 `AI_AGENT_API_KEY` 驗證、`AGENT_TARGET_USER_UID` 指定帳號。呼叫方式寫在 `../AH-GoodBuy/CLAUDE.md`。

## 已知的資料問題（他知情，沒有要求處理）

- **CSV 匯入的交易時間差 8 小時**：`Settings.tsx` 匯入時把日期存成 UTC 午夜，`AddTransaction.tsx` 手動新增存的是當地午夜。排序已在 `src/utils/transactionOrder.ts` 用「同一天」比較繞過，月份歸屬不受影響；資料庫裡的時間戳仍不一致，要清乾淨得做一次資料修正
- **預算的月份明細殘值**：舊版編輯器會留下跟年度金額對不上的 `monthlyAmounts`。`src/utils/budget.ts` 讀取時以 `amount` 為準、忽略對不上的明細，所以畫面正確；髒資料要等他下次打開那筆預算並儲存才會清掉。這是刻意的設計
