import React, { useState } from 'react';
import { Bot, Send } from 'lucide-react';
import { apiFetch, ApiError } from '../services/api';
import { SupportResponse } from '../types';

interface SupportChatProps {
  orderId: string;
  token: string;
}

const QUICK_QUESTIONS = [
  'Where is my order?',
  'Why is my order late?',
  'What is my order status?',
  'When will my order arrive?',
];

export const SupportChat: React.FC<SupportChatProps> = ({ orderId, token }) => {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<{ q: string; res: SupportResponse }>>([]);

  const ask = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<SupportResponse>('/api/support/ask', {
        method: 'POST',
        token,
        body: JSON.stringify({ orderId, question: trimmed }),
      });
      setHistory((prev) => [...prev, { q: trimmed, res }]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reach support');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
        <Bot className="h-5 w-5 text-tomato-600" />
        <div>
          <h3 className="text-sm font-semibold text-slate-900">AI Order Support</h3>
          <p className="text-xs text-slate-500">
            Grounded strictly in real PostgreSQL &amp; Redis tracking tools
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading}
            onClick={() => void ask(q)}
            className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 transition hover:border-tomato-300 hover:bg-tomato-50 hover:text-tomato-700 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      {history.length > 0 && (
        <div className="mt-4 max-h-64 space-y-3 overflow-y-auto pr-1">
          {history.map((item, idx) => (
            <div key={idx} className="space-y-1.5">
              <div className="ml-auto w-fit max-w-[85%] rounded-lg bg-tomato-600 px-3 py-1.5 text-xs text-white">
                {item.q}
              </div>
              <div className="w-fit max-w-[95%] rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800">
                <p className="leading-relaxed">{item.res.answer}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono">
                    {item.res.mode}
                  </span>
                  <span>Tools: {item.res.tools_used.join(', ')}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
        className="mt-4 flex gap-2"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about status, rider location, or delays..."
          className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none focus:ring-2 focus:ring-tomato-200"
        />
        <button
          type="submit"
          disabled={loading || !question.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-tomato-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-tomato-700 disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
          {loading ? 'Checking...' : 'Ask'}
        </button>
      </form>
    </div>
  );
};
