import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { differenceInDays } from 'date-fns';
import { useAppContext } from '../context/AppContext';
import { useFirebaseAuth } from '../hooks/useFirebaseAuth';
import { fetchTransactionsInRange } from '../services/transactionRange';
import { getErrorMessage } from '../utils/errors';

interface BatchDeleteModalProps {
    isOpen: boolean;
    onClose: () => void;
}

const BatchDeleteModal: React.FC<BatchDeleteModalProps> = ({ isOpen, onClose }) => {
    const { user } = useFirebaseAuth();
    const { batchDeleteTransactions } = useAppContext();
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [status, setStatus] = useState<'idle' | 'checking' | 'deleting' | 'success'>('idle');
    const [errorMessage, setErrorMessage] = useState('');
    // 第一次點擊查到、等待確認的交易；第二次點擊只刪這一批，和畫面顯示的筆數一致
    const [pendingIds, setPendingIds] = useState<string[]>([]);
    const isConfirming = pendingIds.length > 0;
    const isBusy = status === 'checking' || status === 'deleting';

    const handleDelete = async () => {
        if (!startDate || !endDate) {
            setErrorMessage('請選擇日期範圍');
            return;
        }

        const start = new Date(startDate);
        const end = new Date(endDate);
        const days = differenceInDays(end, start);

        if (days < 0) {
            setErrorMessage('結束日期不能早於開始日期');
            return;
        }

        if (days > 365) {
            setErrorMessage('單次刪除範圍不能超過 365 天');
            return;
        }

        if (!user) return;

        if (!isConfirming) {
            try {
                setStatus('checking');
                setErrorMessage('');
                const found = await fetchTransactionsInRange(user.uid, startDate, endDate);
                if (found.length === 0) {
                    setErrorMessage('選定範圍內沒有交易記錄');
                } else {
                    setPendingIds(found.map(t => t.id));
                    setErrorMessage(`此動作無法復原。確定要刪除範圍內的 ${found.length} 筆交易嗎？點擊第二次以確認。`);
                }
            } catch (error) {
                setErrorMessage(`查詢失敗，請確認網路連線: ${getErrorMessage(error)}`);
            } finally {
                setStatus('idle');
            }
            return;
        }

        try {
            setStatus('deleting');
            await batchDeleteTransactions(pendingIds);
            setStatus('success');
        } catch (error) {
            setErrorMessage(`刪除失敗: ${getErrorMessage(error)}`);
            setStatus('idle');
            setPendingIds([]);
        }
    };

    const handleClose = () => {
        setStartDate('');
        setEndDate('');
        setStatus('idle');
        setErrorMessage('');
        setPendingIds([]);
        onClose();
    };

    return (
        <AnimatePresence>
            {isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                    <motion.div
                        initial={{ scale: 0.95, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.95, opacity: 0 }}
                        className="bg-white w-full max-w-md rounded-2xl shadow-xl overflow-hidden"
                    >
                        <div className="p-4 border-b border-gray-100 flex justify-between items-center">
                            <h3 className="font-bold text-lg text-red-600">批次刪除交易</h3>
                            <button onClick={handleClose} disabled={isBusy} className="text-gray-400 hover:text-gray-600">
                                ✕
                            </button>
                        </div>

                        <div className="p-6 space-y-4">
                            {status === 'success' ? (
                                <div className="text-center py-6">
                                    <div className="text-5xl mb-4">🗑️</div>
                                    <h4 className="text-xl font-bold text-gray-800 mb-2">刪除成功！</h4>
                                    <p className="text-gray-500 mb-6 font-medium">資料已永久移除。</p>
                                    <button
                                        onClick={handleClose}
                                        className="w-full bg-gray-100 text-gray-800 font-bold py-3 rounded-xl hover:bg-gray-200"
                                    >
                                        關閉
                                    </button>
                                </div>
                            ) : (
                                <>
                                    <div className="p-3 bg-red-50 text-red-700 text-xs rounded-lg font-medium leading-relaxed">
                                        💡 小技巧：此功能可用於清除錯誤匯入的資料。刪除後無法復原，請務必先匯出備份。
                                    </div>

                                    <div className="flex gap-4">
                                        <div className="flex-1">
                                            <label className="block text-xs font-bold text-gray-500 mb-1">開始日期</label>
                                            <input
                                                type="date"
                                                value={startDate}
                                                onChange={(e) => { setStartDate(e.target.value); setPendingIds([]); setErrorMessage(''); }}
                                                disabled={isBusy}
                                                className="w-full bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                                            />
                                        </div>
                                        <div className="flex-1">
                                            <label className="block text-xs font-bold text-gray-500 mb-1">結束日期</label>
                                            <input
                                                type="date"
                                                value={endDate}
                                                onChange={(e) => { setEndDate(e.target.value); setPendingIds([]); setErrorMessage(''); }}
                                                disabled={isBusy}
                                                className="w-full bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                                            />
                                        </div>
                                    </div>

                                    {errorMessage && (
                                        <div className={`p-3 text-sm rounded-lg flex items-center gap-2 ${isConfirming ? 'bg-orange-50 text-orange-700' : 'bg-red-50 text-red-600'}`}>
                                            <span>{isConfirming ? '⚠️' : '❌'}</span>
                                            {errorMessage}
                                        </div>
                                    )}

                                    <div className="flex gap-3 pt-2">
                                        <button
                                            onClick={handleClose}
                                            disabled={isBusy}
                                            className="flex-1 py-3 rounded-xl bg-gray-100 text-gray-600 font-bold hover:bg-gray-200"
                                        >
                                            取消
                                        </button>
                                        <button
                                            onClick={handleDelete}
                                            disabled={isBusy}
                                            className={`flex-1 py-3 rounded-xl text-white font-bold transition-all shadow-sm ${isConfirming ? 'bg-red-600 scale-105' : 'bg-red-500 hover:bg-red-600'}`}
                                        >
                                            {status === 'checking' ? '查詢中...' : status === 'deleting' ? '刪除中...' : isConfirming ? '確定刪除！' : '刪除資料'}
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>
    );
};

export default BatchDeleteModal;
