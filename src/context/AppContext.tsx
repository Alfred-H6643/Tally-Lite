import React, { createContext, useContext, useState } from 'react';
import type { ReactNode } from 'react';
import type { Category, Subcategory, Transaction, ProjectTag, Budget, NoSpendDay } from '../types';
import { useFirebaseAuth } from '../hooks/useFirebaseAuth';
import { useFirestoreCollection } from '../hooks/useFirestore';
import { db } from '../services/firebase';
import { doc, setDoc, deleteDoc, writeBatch, orderBy, where, onSnapshot, type QueryConstraint } from 'firebase/firestore';
import { mockDb } from '../services/mockDatabase';
import { getMonthlyBudget } from '../utils/budget';

export interface UserProfile {
    displayName: string;
    avatar: string;
    role?: 'admin' | 'user'; // 預設為 'user'，用於權限控制
    showEmptyDays?: boolean; // Default to true
}


interface AppContextType {
    categories: Category[];
    subcategories: Subcategory[];
    transactions: Transaction[];
    projectTags: ProjectTag[];
    noSpendDates: Set<string>;
    setNoSpendDate: (dateStr: string, marked: boolean) => Promise<void>;
    budgets: Budget[];
    addTransaction: (transaction: Transaction) => void;
    deleteTransaction: (id: string) => void;
    updateTransaction: (transaction: Transaction) => void;
    batchDeleteTransactions: (ids: string[]) => Promise<void>;
    batchUpdateTransactions: (updates: { id: string, data: Partial<Transaction> }[]) => Promise<void>;
    addCategory: (category: Category) => void;
    updateCategory: (category: Category) => void;
    deleteCategory: (id: string) => void;
    addSubcategory: (subcategory: Subcategory) => void;
    updateSubcategory: (subcategory: Subcategory) => void;
    deleteSubcategory: (id: string) => void;
    addProjectTag: (tag: ProjectTag) => void;
    updateProjectTag: (tag: ProjectTag) => void;
    deleteProjectTag: (id: string) => void;

    // Budget Management
    addBudget: (budget: Budget) => void;
    updateBudget: (budget: Budget) => void;
    deleteBudget: (id: string) => void;
    getBudgetForCategory: (categoryId: string, year: number, monthIndex?: number) => number;
    getBudgetForSubcategory: (subcategoryId: string, year: number, monthIndex?: number) => number;
    copyBudgetsToYear: (fromYear: number, toYear: number) => void;

    // Transaction Filtering (Dynamic Loading)
    transactionFilter: { start: Date | null; end: Date | null };
    setTransactionFilter: (range: { start: Date | null; end: Date | null }) => void;

    // UI state
    isModalOpen: boolean;
    editingTransaction?: Transaction;
    initialDate?: Date;
    openModal: (transaction?: Transaction, date?: Date) => void;
    closeModal: () => void;
    lastModifiedTransactionId: string | null;
    clearLastModifiedTransactionId: () => void;

    // User Profile
    userProfile: UserProfile;
    updateUserProfile: (profile: Partial<UserProfile>) => Promise<void>;

    // Export Settings
    exportSettings: {
        scriptUrl: string;
    };
    updateExportSettings: (settings: { scriptUrl: string }) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { user } = useFirebaseAuth();
    const userId = user?.uid;

    const [userProfile, setUserProfile] = useState<UserProfile>({
        displayName: '神秘客',
        avatar: '👤',
        role: 'user', // 預設為一般用戶
        showEmptyDays: true
    });

    // Fetch user profile from Firestore
    React.useEffect(() => {
        if (!userId) return;

        // Guest Profile handling
        if (userId === 'GUEST') {
            setUserProfile({
                displayName: '訪客',
                avatar: '👤',
                role: 'user',
                showEmptyDays: true
            });
            return;
        }

        const docRef = doc(db, 'users', userId, 'config', 'profile');
        const unsubscribe = onSnapshot(docRef, async (docSnap) => {
            if (docSnap.exists()) {
                const data = docSnap.data() as UserProfile;
                // 確保有 role 欄位，沒有的話預設為 'user'
                setUserProfile({
                    ...data,
                    role: data.role || 'user',
                    showEmptyDays: data.showEmptyDays ?? true
                });
            } else if (!docSnap.metadata.fromCache) {
                // 伺服器確認 profile 不存在才自動創建預設值；快取沒有不代表不存在，寫入會蓋掉真實資料
                console.log('Creating default profile for new user');
                const defaultProfile: UserProfile = {
                    displayName: user?.email?.split('@')[0] || '使用者',
                    avatar: '👤',
                    role: 'user'
                };

                try {
                    await setDoc(docRef, defaultProfile);
                    setUserProfile(defaultProfile);
                } catch (error) {
                    console.error('Error creating default profile:', error);
                    // 即使創建失敗，也設定預設值避免白畫面
                    setUserProfile(defaultProfile);
                }
            }
        });

        return () => unsubscribe();
    }, [userId, user?.email]);


    const updateUserProfile = async (profile: Partial<UserProfile>) => {
        if (!userId) return;
        if (userId === 'GUEST') {
            setUserProfile(prev => ({ ...prev, ...profile }));
            return;
        }
        const docRef = doc(db, 'users', userId, 'config', 'profile');
        const newProfile = { ...userProfile, ...profile };
        await setDoc(docRef, newProfile, { merge: true });
    };

    // Firestore Collections
    // Only fetch if we have a userId
    const orderByOrder = React.useMemo(() => [orderBy('order', 'asc')], []);
    const orderByCreatedAtDesc = React.useMemo(() => [orderBy('createdAt', 'desc')], []);

    const {
        data: categories,
        add: addCategoryFn,
        update: updateCategoryFn,
        remove: deleteCategoryFn
    } = useFirestoreCollection<Category>(
        userId ? `users/${userId}/categories` : '',
        orderByOrder
    );

    const {
        data: subcategories,
        add: addSubcategoryFn,
        update: updateSubcategoryFn,
        remove: deleteSubcategoryFn
    } = useFirestoreCollection<Subcategory>(
        userId ? `users/${userId}/subcategories` : '',
        orderByOrder
    );

    // ⚠️ 自動初始化功能已移除
    // 原因：產品定位改為「個人使用 + Demo」，不需要自動為新用戶建立預設分類
    // 新用戶需要由管理員在「管理設定」頁面手動執行「初始化預設分類」功能
    // 如需恢復自動初始化，請參考 git 歷史中的實作

    // Dynamic Transaction Filtering State
    // subscribedFilter determines what we FETCH from Firestore
    // We only update this if the requested range is NOT covered by the current range
    const [subscribedFilter, setSubscribedFilter] = useState<{ start: Date | null; end: Date | null }>({
        start: new Date(new Date().getFullYear(), new Date().getMonth(), 1), // Start of current month
        end: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0) // End of current month
    });

    // Also keep track of the "Requested" filter for debugging or other uses, though consumers actively manage their own filters.
    // Actually we don't need to expose "active" filter if consumers filter locally.

    // We expose setTransactionFilter to consumers
    const setTransactionFilter = React.useCallback((range: { start: Date | null; end: Date | null }) => {
        setSubscribedFilter(prev => {
            const prevStart = prev.start?.getTime();
            const prevEnd = prev.end?.getTime();
            const newStart = range.start?.getTime();
            const newEnd = range.end?.getTime();

            // 1. Exact match check (Optimization 1)
            if (prevStart === newStart && prevEnd === newEnd) {
                return prev;
            }

            // 2. Superset check (Optimization 2)
            // If the new requested range is COMPLETELY INSIDE the existing subscribed range,
            // we DO NOT need to fetch. We can just keep the larger dataset loaded.
            // Consumers (Dashboard/Report) must filter the data locally anyway.
            if (prev.start && prev.end && range.start && range.end) {
                if (range.start >= prev.start && range.end <= prev.end) {
                    // console.log("Cache Hit: Requested range is subset of loaded range. Skipping fetch.");
                    return prev;
                }
            }

            return range;
        });
    }, []);

    const transactionConstraints = React.useMemo(() => {
        const constraints: QueryConstraint[] = [orderBy('date', 'desc')];
        if (subscribedFilter.start) {
            constraints.push(where('date', '>=', subscribedFilter.start));
        }
        if (subscribedFilter.end) {
            constraints.push(where('date', '<=', subscribedFilter.end));
        }
        return constraints;
    }, [subscribedFilter.start, subscribedFilter.end]);

    const { data: transactions, add: addTransactionFn, update: updateTransactionFn } = useFirestoreCollection<Transaction>(
        userId ? `users/${userId}/transactions` : '',
        transactionConstraints
    );

    const {
        data: projectTags,
        add: addProjectTagFn,
        update: updateProjectTagFn,
        remove: deleteProjectTagFn
    } = useFirestoreCollection<ProjectTag>(
        userId ? `users/${userId}/projectTags` : '',
        orderByCreatedAtDesc
    );

    const {
        data: budgets,
        add: addBudgetFn,
        update: updateBudgetFn,
        remove: deleteBudgetFn
    } = useFirestoreCollection<Budget>(
        userId ? `users/${userId}/budgets` : ''
    );

    const {
        data: noSpendDays,
        set: setNoSpendDayFn,
        remove: removeNoSpendDayFn
    } = useFirestoreCollection<NoSpendDay>(
        userId ? `users/${userId}/noSpendDays` : ''
    );

    const noSpendDates = React.useMemo(() => new Set(noSpendDays.map(d => d.id)), [noSpendDays]);

    const setNoSpendDate = async (dateStr: string, marked: boolean) => {
        if (marked) {
            await setNoSpendDayFn(dateStr, {});
        } else {
            await removeNoSpendDayFn(dateStr);
        }
    };

    // Wrappers to match Context Interface
    const addTransaction = React.useCallback(async (transaction: Transaction) => {
        const { id, ...data } = transaction;
        const result = await addTransactionFn(data);
        const newId = result.id;
        setLastModifiedTransactionId(newId);
        return newId;
    }, [addTransactionFn]);

    const updateTransaction = React.useCallback(async (transaction: Transaction) => {
        await updateTransactionFn(transaction.id, transaction);
        setLastModifiedTransactionId(transaction.id);
    }, [updateTransactionFn]);

    const deleteTransaction = React.useCallback(async (id: string) => {
        if (!user) return;
        try {
            if (user.uid === 'GUEST') {
                await mockDb.delete(`users/GUEST/transactions`, id);
                // Trigger context update or rely on hook listener
            } else {
                await deleteDoc(doc(db, 'users', user.uid, 'transactions', id));
            }
        } catch (error) {
            console.error('Error deleting transaction:', error);
        }
    }, [user]);

    const batchDeleteTransactions = async (ids: string[]) => {
        if (!user || ids.length === 0) return;

        if (user.uid === 'GUEST') {
            for (const id of ids) {
                await mockDb.delete(`users/GUEST/transactions`, id);
            }
            return;
        }

        // Firestore batch limit is 500. Let's process in chunks.
        const CHUNK_SIZE = 400;
        for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
            const chunk = ids.slice(i, i + CHUNK_SIZE);
            const batch = writeBatch(db);
            chunk.forEach(id => {
                const docRef = doc(db, 'users', user.uid, 'transactions', id);
                batch.delete(docRef);
            });
            try {
                await batch.commit();
            } catch (error) {
                console.error('Error committing batch delete:', error);
                throw error; // 交給畫面顯示失敗，不能當成功
            }
        }
    };

    const batchUpdateTransactions = async (updates: { id: string, data: Partial<Transaction> }[]) => {
        if (!user || updates.length === 0) return;

        if (user.uid === 'GUEST') {
            for (const update of updates) {
                await mockDb.update(`users/GUEST/transactions`, update.id, update.data);
            }
            return;
        }

        const CHUNK_SIZE = 400;
        for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
            const chunk = updates.slice(i, i + CHUNK_SIZE);
            const batch = writeBatch(db);
            chunk.forEach(update => {
                const docRef = doc(db, 'users', user.uid, 'transactions', update.id);
                batch.update(docRef, update.data);
            });
            try {
                await batch.commit();
            } catch (error) {
                console.error('Error committing batch update:', error);
                throw error; // 交給畫面顯示失敗，不能當成功
            }
        }
    };

    const addCategory = (category: Category) => {
        const { id, ...data } = category;
        addCategoryFn(data);
    };
    const updateCategory = (category: Category) => updateCategoryFn(category.id, category);
    const deleteCategory = async (id: string) => {
        // Cascading delete: Remove associated budgets
        const relatedBudgets = budgets.filter(b => b.categoryId === id);
        for (const budget of relatedBudgets) {
            await deleteBudgetFn(budget.id);
        }
        deleteCategoryFn(id);
    };

    const addSubcategory = (subcategory: Subcategory) => {
        const { id, ...data } = subcategory;
        addSubcategoryFn(data);
    };
    const updateSubcategory = (subcategory: Subcategory) => updateSubcategoryFn(subcategory.id, subcategory);
    const deleteSubcategory = async (id: string) => {
        // Cascading delete: Remove associated budgets
        const relatedBudgets = budgets.filter(b => b.subcategoryId === id);
        for (const budget of relatedBudgets) {
            await deleteBudgetFn(budget.id);
        }
        deleteSubcategoryFn(id);
    };

    const addProjectTag = (tag: ProjectTag) => {
        const { id, ...data } = tag;
        addProjectTagFn(data);
    };
    const updateProjectTag = (tag: ProjectTag) => updateProjectTagFn(tag.id, tag);
    const deleteProjectTag = (id: string) => deleteProjectTagFn(id);

    const addBudget = (budget: Budget) => {
        const { id, ...data } = budget;
        addBudgetFn(data);
    };
    const updateBudget = (budget: Budget) => updateBudgetFn(budget.id, budget);
    const deleteBudget = (id: string) => deleteBudgetFn(id);

    // Helper functions
    const getBudgetForCategory = React.useCallback((categoryId: string, year: number, monthIndex?: number): number => {
        // New Logic: Category Budget is the SUM of all its Subcategory Budgets.
        // We ignore explicit parent-level budgets (where subcategoryId is null/undefined).
        const subBudgets = budgets.filter(
            b => b.categoryId === categoryId &&
                b.subcategoryId && // Must be a subcategory budget
                b.year === year
        );

        return subBudgets.reduce((sum, b) => {
            if (monthIndex !== undefined) {
                return sum + getMonthlyBudget(b, monthIndex);
            }
            return sum + b.amount;
        }, 0);
    }, [budgets]);

    const getBudgetForSubcategory = React.useCallback((subcategoryId: string, year: number, monthIndex?: number): number => {
        const budget = budgets.find(
            b => b.subcategoryId === subcategoryId &&
                b.year === year
        );
        if (!budget) return 0;
        if (monthIndex !== undefined) {
            return getMonthlyBudget(budget, monthIndex);
        }
        return budget.amount;
    }, [budgets]);

    const copyBudgetsToYear = (fromYear: number, toYear: number) => {
        const budgetsToCopy = budgets.filter(b => b.year === fromYear);
        budgetsToCopy.forEach(b => {
            // Clone budget to new year
            const { id, createdAt, updatedAt, ...budgetData } = b;
            addBudgetFn({
                ...budgetData,
                year: toYear
            });
        });
    };

    // Modal Global State
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingTransaction, setEditingTransaction] = useState<Transaction | undefined>(undefined);
    const [initialDate, setInitialDate] = useState<Date | undefined>(undefined);
    const [lastModifiedTransactionId, setLastModifiedTransactionId] = useState<string | null>(null);

    // Export Settings State (Persisted to LocalStorage)
    const [exportSettings, setExportSettings] = useState(() => {
        const envUrl = import.meta.env.VITE_GAS_SCRIPT_URL || '';
        const saved = localStorage.getItem('tally_lite_export_settings');
        // LocalStorage override takes priority if set, otherwise use env var
        const parsed = saved ? JSON.parse(saved) : {};
        return { scriptUrl: parsed.scriptUrl || envUrl };
    });

    const updateExportSettings = (settings: { scriptUrl: string }) => {
        setExportSettings(settings);
        localStorage.setItem('tally_lite_export_settings', JSON.stringify(settings));
    };

    const openModal = React.useCallback((transaction?: Transaction, date?: Date) => {
        // Ensure we don't accidentally treat a click event as a transaction object
        const isTransaction = transaction && 'amount' in transaction && 'categoryId' in transaction;
        setEditingTransaction(isTransaction ? transaction : undefined);
        setInitialDate(date);
        setIsModalOpen(true);
    }, []);

    const closeModal = () => {
        setEditingTransaction(undefined);
        setIsModalOpen(false);
    };

    return (
        <AppContext.Provider
            value={{
                categories,
                subcategories,
                transactions,
                projectTags,
                noSpendDates,
                setNoSpendDate,
                budgets,

                isModalOpen,
                editingTransaction,
                initialDate,
                openModal,
                closeModal,
                lastModifiedTransactionId,

                addTransaction,
                deleteTransaction,
                updateTransaction,
                batchDeleteTransactions,
                batchUpdateTransactions,
                addCategory,
                updateCategory,
                deleteCategory,
                addSubcategory,
                updateSubcategory,
                deleteSubcategory,
                addProjectTag,
                updateProjectTag,
                deleteProjectTag,

                addBudget,
                updateBudget,
                deleteBudget,
                getBudgetForCategory,
                getBudgetForSubcategory,
                copyBudgetsToYear,

                transactionFilter: subscribedFilter,
                setTransactionFilter,

                exportSettings,
                updateExportSettings,

                userProfile,
                updateUserProfile,

                clearLastModifiedTransactionId: () => setLastModifiedTransactionId(null),
            }}
        >
            {children}
        </AppContext.Provider>
    );
};

export const useAppContext = () => {
    const context = useContext(AppContext);
    if (context === undefined) {
        throw new Error('useAppContext must be used within an AppProvider');
    }
    return context;
};
