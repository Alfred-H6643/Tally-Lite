// 讀帳邏輯：給 /api/agent/* 與 /api/mcp 共用，只讀不寫
import { Timestamp } from 'firebase-admin/firestore';
import { adminDb } from './firebaseAdmin';

export class LedgerInputError extends Error {}

export function formatTaipeiDate(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
}

async function loadNameMaps(userId: string) {
  const [catSnap, subSnap] = await Promise.all([
    adminDb.collection(`users/${userId}/categories`).get(),
    adminDb.collection(`users/${userId}/subcategories`).get(),
  ]);
  const categoryMap: Record<string, string> = {};
  catSnap.forEach(doc => {
    categoryMap[doc.id] = doc.data().name ?? doc.id;
  });
  const subcategoryMap: Record<string, string> = {};
  subSnap.forEach(doc => {
    subcategoryMap[doc.id] = doc.data().name ?? doc.id;
  });
  return { categoryMap, subcategoryMap };
}

async function loadTagMap(userId: string) {
  const snap = await adminDb.collection(`users/${userId}/projectTags`).get();
  const tagMap: Record<string, string> = {};
  snap.forEach(doc => {
    tagMap[doc.id] = doc.data().name ?? doc.id;
  });
  return tagMap;
}

export interface TransactionQuery {
  startDate?: string; // YYYY-MM-DD，預設當月 1 號（台北）
  endDate?: string; // YYYY-MM-DD，預設今天（台北）
  limit?: number;
}

export async function getTransactions(userId: string, q: TransactionQuery) {
  const todayTaipei = formatTaipeiDate(new Date());
  const startDateStr = q.startDate ?? `${todayTaipei.slice(0, 8)}01`;
  const endDateStr = q.endDate ?? todayTaipei;

  const start = new Date(`${startDateStr}T00:00:00+08:00`);
  const end = new Date(`${endDateStr}T23:59:59+08:00`);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    throw new LedgerInputError('Invalid date format. Expected YYYY-MM-DD.');
  }

  let txQuery = adminDb
    .collection(`users/${userId}/transactions`)
    .where('date', '>=', Timestamp.fromDate(start))
    .where('date', '<=', Timestamp.fromDate(end))
    .orderBy('date', 'desc');

  if (q.limit !== undefined && Number.isInteger(q.limit) && q.limit > 0) {
    txQuery = txQuery.limit(q.limit);
  }

  const [txSnap, { categoryMap, subcategoryMap }, tagMap] = await Promise.all([
    txQuery.get(),
    loadNameMaps(userId),
    loadTagMap(userId),
  ]);

  const totalExpense: Record<string, number> = {};
  const totalIncome: Record<string, number> = {};

  const data = txSnap.docs.map(doc => {
    const d = doc.data();
    const amount = d.amount ?? 0;
    const currency = d.currency ?? 'TWD';

    if (d.type === 'expense') totalExpense[currency] = (totalExpense[currency] ?? 0) + amount;
    if (d.type === 'income') totalIncome[currency] = (totalIncome[currency] ?? 0) + amount;

    return {
      date: d.date instanceof Timestamp ? formatTaipeiDate(d.date.toDate()) : d.date,
      type: d.type,
      amount,
      currency,
      category: categoryMap[d.categoryId] ?? d.categoryId ?? '',
      subcategory: subcategoryMap[d.subcategoryId] ?? d.subcategoryId ?? '',
      note: d.note ?? '',
      // 專案標籤名稱；已刪除的標籤查不到名稱，略過
      tags: (Array.isArray(d.tags) ? d.tags : []).map((id: string) => tagMap[id]).filter(Boolean),
    };
  });

  return {
    summary: {
      period: `${startDateStr} to ${endDateStr}`,
      totalExpense,
      totalIncome,
      transactionCount: data.length,
    },
    data,
  };
}

export interface BudgetQuery {
  month?: string; // YYYY-MM，優先於 year
  year?: number;
}

export async function getBudgets(userId: string, q: BudgetQuery) {
  const [taipeiYear, taipeiMonth] = formatTaipeiDate(new Date()).split('-').map(Number);

  let year: number;
  let monthIndex: number; // 0-11

  if (q.month) {
    const [y, m] = q.month.split('-').map(Number);
    if (isNaN(y) || isNaN(m) || m < 1 || m > 12) {
      throw new LedgerInputError('Invalid month format. Expected YYYY-MM (e.g. 2026-03).');
    }
    year = y;
    monthIndex = m - 1;
  } else {
    year = q.year !== undefined && Number.isInteger(q.year) ? q.year : taipeiYear;
    monthIndex = taipeiMonth - 1;
  }

  const monthLabel = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;

  const [budgetSnap, { categoryMap, subcategoryMap }] = await Promise.all([
    adminDb.collection(`users/${userId}/budgets`).where('year', '==', year).get(),
    loadNameMaps(userId),
  ]);

  let totalYearlyBudget = 0;
  let totalMonthlyBudget = 0;
  const byCategory: Record<string, number> = {};

  const data = budgetSnap.docs.map(doc => {
    const d = doc.data();
    const amount = d.amount ?? 0;
    totalYearlyBudget += amount;

    // monthlyAmounts 只是 amount 的細分，加總對不上就是舊版編輯器留下的殘值，
    // 一律忽略並退回平均分攤（與前端 src/utils/budget.ts 的判斷一致）。
    const monthlyAmounts: number[] | null =
      Array.isArray(d.monthlyAmounts) && d.monthlyAmounts.length === 12
        ? d.monthlyAmounts
        : null;
    const monthlySum = monthlyAmounts
      ? monthlyAmounts.reduce((sum, val) => sum + (val || 0), 0)
      : 0;
    const hasMonthlyAmounts = monthlyAmounts !== null && Math.round(monthlySum) === Math.round(amount);
    const rawMonthly = hasMonthlyAmounts ? d.monthlyAmounts[monthIndex] : null;
    const monthlyBudget = typeof rawMonthly === 'number' && !isNaN(rawMonthly)
      ? rawMonthly
      : Math.round(amount / 12);

    totalMonthlyBudget += monthlyBudget;

    const category = categoryMap[d.categoryId] ?? d.categoryId ?? '';
    const subcategory = subcategoryMap[d.subcategoryId] ?? d.subcategoryId ?? '';

    byCategory[category] = (byCategory[category] ?? 0) + monthlyBudget;

    const item: Record<string, unknown> = {
      year: d.year,
      amount,
      monthlyBudget,
      category,
      subcategory,
    };
    if (hasMonthlyAmounts) {
      item.monthlyAmounts = d.monthlyAmounts;
    }
    return item;
  });

  return {
    summary: {
      year,
      month: monthLabel,
      totalYearlyBudget,
      monthlyBudget: totalMonthlyBudget,
      budgetCount: data.length,
      byCategory,
    },
    data,
  };
}
