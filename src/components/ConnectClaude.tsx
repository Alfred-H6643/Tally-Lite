import React, { useState } from 'react';
import { useFirebaseAuth } from '../hooks/useFirebaseAuth';

// claude.ai 新增 TallyLite 連接器時導到這頁（/connect）：
// 確認登入的是本人後按「允許」，把一次性授權碼交回 Claude。只給唯讀權限。
const ConnectClaude: React.FC = () => {
    const { user, logout, isGuest } = useFirebaseAuth();
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);

    const params = new URLSearchParams(window.location.search);
    const missingParams = !params.get('client_id') || !params.get('redirect_uri');

    const handleAllow = async () => {
        if (!user || isGuest) {
            setError('訪客模式不能授權，請改用你的帳號登入');
            return;
        }
        setLoading(true);
        setError('');
        try {
            const idToken = await user.getIdToken();
            const res = await fetch('/api/oauth/authorize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...Object.fromEntries(params.entries()), idToken }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.redirectTo) {
                setError(data.error ?? '授權失敗，請回 Claude 重新連線');
                setLoading(false);
                return;
            }
            window.location.href = data.redirectTo;
        } catch (err) {
            console.error('Connect error:', err);
            setError('授權失敗，請回 Claude 重新連線');
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
            <div className="max-w-md w-full bg-white p-8 rounded-3xl shadow-xl space-y-6">
                <h1 className="text-2xl font-bold text-gray-900">讓 Claude 讀取記帳資料</h1>

                {missingParams ? (
                    <p className="text-gray-600">這個頁面要從 Claude 新增連接器時開啟，請回 Claude 重新連線。</p>
                ) : (
                    <>
                        <div className="text-gray-600 space-y-2 text-sm leading-relaxed">
                            <p>Claude 可以查詢你的交易明細和預算設定。</p>
                            <p>Claude 不能新增、修改或刪除任何資料。</p>
                            <p>目前登入：{isGuest ? '訪客' : (user?.email ?? '未知帳號')}</p>
                        </div>

                        {error && <p className="text-red-600 text-sm">{error}</p>}

                        <button
                            type="button"
                            onClick={handleAllow}
                            disabled={loading}
                            className="w-full py-4 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 disabled:opacity-50"
                        >
                            {loading ? '授權中…' : '允許 Claude 讀取'}
                        </button>
                        <button
                            type="button"
                            onClick={logout}
                            className="w-full py-3 text-gray-500 text-sm"
                        >
                            換一個帳號登入
                        </button>
                    </>
                )}
            </div>
        </div>
    );
};

export default ConnectClaude;
