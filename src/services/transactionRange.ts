import { collection, getDocsFromServer, orderBy, query, where, type QueryConstraint } from 'firebase/firestore';
import { endOfDay, parseISO, startOfDay } from 'date-fns';
import { db } from './firebase';
import { mockDb } from './mockDatabase';
import type { Transaction } from '../types';
import { compareTransactionsDesc } from '../utils/transactionOrder';

/**
 * 直接向資料庫查一段日期的交易（頭尾兩天都包含，空字串表示不限）。
 *
 * AppContext 的 `transactions` 只有目前畫面載入的月份，批次操作與匯出不能拿它來篩。
 * 日期用 parseISO 解析成當地午夜；`new Date('yyyy-MM-dd')` 是 UTC 午夜（台灣早上 8 點），
 * 會漏掉起始日手動記的帳。
 * 只認伺服器的結果：離線時直接報錯，不拿裝置快取裡不完整的資料充數。
 *
 * 有給標籤或分類時，伺服器只篩那一個條件（標籤優先，通常筆數較少），日期與另一個條件在本地篩：
 * 下載量小很多，而且只用到 Firestore 自動建立的單欄位索引，不必另建複合索引。
 */
export const fetchTransactionsInRange = async (
    userId: string,
    startDate: string,
    endDate: string,
    { categoryId, tagId }: { categoryId?: string; tagId?: string } = {}
): Promise<Transaction[]> => {
    const start = startDate ? startOfDay(parseISO(startDate)) : null;
    const end = endDate ? endOfDay(parseISO(endDate)) : null;

    const matches = (t: Transaction) => {
        const date = new Date(t.date);
        return (!start || date >= start)
            && (!end || date <= end)
            && (!categoryId || t.categoryId === categoryId)
            && (!tagId || !!t.tags?.includes(tagId));
    };

    if (userId === 'GUEST') {
        const all = await mockDb.get('users/GUEST/transactions') as unknown as Transaction[];
        return all.filter(matches).sort(compareTransactionsDesc);
    }

    const constraints: QueryConstraint[] = [];
    if (tagId) {
        constraints.push(where('tags', 'array-contains', tagId));
    } else if (categoryId) {
        constraints.push(where('categoryId', '==', categoryId));
    } else {
        constraints.push(orderBy('date', 'desc'));
        if (start) constraints.push(where('date', '>=', start));
        if (end) constraints.push(where('date', '<=', end));
    }

    const snapshot = await getDocsFromServer(query(collection(db, `users/${userId}/transactions`), ...constraints));
    return snapshot.docs
        .map(docSnap => {
            const data = docSnap.data();
            return {
                id: docSnap.id,
                ...data,
                ...(data.createdAt?.toDate && { createdAt: data.createdAt.toDate() }),
                ...(data.updatedAt?.toDate && { updatedAt: data.updatedAt.toDate() }),
                ...(data.date?.toDate && { date: data.date.toDate() })
            } as Transaction;
        })
        .filter(matches)
        .sort(compareTransactionsDesc);
};
