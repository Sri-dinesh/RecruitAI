'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Globe,
  Copy,
  Check,
  RefreshCw,
  ExternalLink,
  Plus,
  Trash2,
  Save,
  Users,
} from 'lucide-react';
import { fetchWithAuth } from '@/lib/apiClient';

interface ScreeningQuestion {
  id: string;
  prompt: string;
  type: 'text' | 'yes_no' | 'number';
  required: boolean;
}

interface PortalApiResponse {
  session_id: string;
  job_id: string;
  role: string;
  enabled: boolean;
  token: string | null;
  apply_path: string | null;
  headline: string | null;
  send_confirmation_email: boolean;
  custom_questions: ScreeningQuestion[];
  portal_applicant_count: number;
  updated_at: string | null;
}

interface PublicPortalPanelProps {
  activeSessionId: string | null;
  role: string;
}

function makeQuestionId(): string {
  return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function extractDetail(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'detail' in data) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === 'string') return detail;
  }
  return fallback;
}

export default function PublicPortalPanel({ activeSessionId, role }: PublicPortalPanelProps) {
  const [enabled, setEnabled] = useState(false);
  const [applyPath, setApplyPath] = useState<string | null>(null);
  const [headline, setHeadline] = useState('');
  const [sendEmail, setSendEmail] = useState(true);
  const [questions, setQuestions] = useState<ScreeningQuestion[]>([]);
  const [applicantCount, setApplicantCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const hydrate = useCallback((data: PortalApiResponse) => {
    setEnabled(Boolean(data.enabled));
    setApplyPath(data.apply_path ?? null);
    setHeadline(data.headline ?? '');
    setSendEmail(data.send_confirmation_email !== false);
    setQuestions(Array.isArray(data.custom_questions) ? data.custom_questions : []);
    setApplicantCount(typeof data.portal_applicant_count === 'number' ? data.portal_applicant_count : 0);
  }, []);

  useEffect(() => {
    if (!activeSessionId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/portal`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as PortalApiResponse;
        if (!cancelled) hydrate(data);
      } catch {
        // Non-fatal if session has no job yet
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, role, hydrate]);

  const fullUrl =
    applyPath && typeof window !== 'undefined'
      ? `${window.location.origin}${applyPath}`
      : applyPath;

  const handleSave = async (overrideEnabled?: boolean) => {
    if (!activeSessionId) return;
    setSaving(true);
    setFeedback(null);
    try {
      const nextEnabled = overrideEnabled !== undefined ? overrideEnabled : enabled;
      const cleanedQuestions = questions.filter((q) => q.prompt.trim().length > 0);
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/portal`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: nextEnabled,
          headline: headline.trim() || undefined,
          send_confirmation_email: sendEmail,
          custom_questions: cleanedQuestions.map((q) => ({
            ...q,
            prompt: q.prompt.trim(),
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractDetail(data, `Could not save portal settings (HTTP ${res.status})`));
      }
      hydrate(data as PortalApiResponse);
      setFeedback({
        type: 'success',
        text: nextEnabled
          ? 'Public application portal is live and ready to share.'
          : 'Public application portal paused.',
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save portal settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRotate = async () => {
    if (!activeSessionId) return;
    setRotating(true);
    setFeedback(null);
    try {
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/portal/rotate-token`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractDetail(data, `Could not rotate link (HTTP ${res.status})`));
      }
      hydrate(data as PortalApiResponse);
      setFeedback({
        type: 'success',
        text: 'Share link rotated — previous links are now invalid.',
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to rotate link.',
      });
    } finally {
      setRotating(false);
    }
  };

  const handleCopy = async () => {
    if (!fullUrl) return;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setFeedback({ type: 'error', text: 'Could not copy automatically — please select and copy.' });
    }
  };

  const addQuestion = () => {
    if (questions.length >= 10) return;
    setQuestions((prev) => [
      ...prev,
      { id: makeQuestionId(), prompt: '', type: 'text', required: false },
    ]);
  };

  return (
    <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-extrabold text-xs uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
            <Globe className="w-4 h-4 text-emerald-600" />
            Public Application Portal
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Collect resumes & screening answers directly into this campaign&apos;s Kanban board (auto-scored with your active rubric).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600">
            <Users className="w-3 h-3 text-slate-400" />
            {applicantCount} via portal
          </span>
          <button
            type="button"
            disabled={saving || !activeSessionId}
            onClick={() => void handleSave(!enabled)}
            className={`px-3 py-1 rounded-full text-[11px] font-bold border transition cursor-pointer ${
              enabled
                ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                : 'bg-white text-slate-600 border-slate-300 hover:border-indigo-400'
            }`}
          >
            {enabled ? 'Live · Turn Off' : 'Enable Portal'}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="underline font-bold shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Shareable URL Box */}
      {enabled && fullUrl && (
        <div className="p-3 bg-white rounded-xl border border-emerald-200 space-y-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 block">
            Shareable Candidate Link
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              readOnly
              value={fullUrl}
              className="flex-1 min-w-[200px] px-2.5 py-1.5 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
            />
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <a
              href={applyPath ?? '#'}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1"
            >
              <ExternalLink className="w-3 h-3" /> Preview
            </a>
            <button
              type="button"
              disabled={rotating}
              onClick={() => void handleRotate()}
              title="Invalidate current link and generate a new token"
              className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-200 hover:bg-amber-50 text-amber-800 text-[11px] font-bold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${rotating ? 'animate-spin' : ''}`} />
              Rotate Link
            </button>
          </div>
        </div>
      )}

      {/* Portal Headline & Confirmation Email */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="space-y-1">
          <span className="text-[11px] font-bold text-slate-600 block">
            Public Role Title (Optional)
          </span>
          <input
            type="text"
            placeholder={role}
            value={headline}
            onChange={(e) => setHeadline(e.target.value)}
            className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500"
          />
        </label>

        <label className="flex items-center gap-2 pt-4 cursor-pointer">
          <input
            type="checkbox"
            checked={sendEmail}
            onChange={(e) => setSendEmail(e.target.checked)}
            className="w-4 h-4 rounded border-slate-300 text-indigo-600"
          />
          <span className="text-xs font-semibold text-slate-700">
            Send confirmation email (0 extra credits)
          </span>
        </label>
      </div>

      {/* Custom Screening Questions */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-slate-600">
            Custom Screening Questions ({questions.length}/10)
          </span>
          <button
            type="button"
            disabled={questions.length >= 10}
            onClick={addQuestion}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 text-[11px] font-bold text-indigo-700 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Add Question
          </button>
        </div>

        {questions.length > 0 && (
          <div className="space-y-2">
            {questions.map((q) => (
              <div
                key={q.id}
                className="p-2.5 bg-white rounded-xl border border-slate-200 flex flex-wrap items-center gap-2"
              >
                <input
                  type="text"
                  placeholder="e.g. Are you authorized to work in India?"
                  value={q.prompt}
                  onChange={(e) =>
                    setQuestions((prev) =>
                      prev.map((item) =>
                        item.id === q.id ? { ...item, prompt: e.target.value } : item,
                      ),
                    )
                  }
                  className="flex-1 min-w-[180px] px-2.5 py-1 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500"
                />
                <select
                  value={q.type}
                  onChange={(e) =>
                    setQuestions((prev) =>
                      prev.map((item) =>
                        item.id === q.id
                          ? { ...item, type: e.target.value as ScreeningQuestion['type'] }
                          : item,
                      ),
                    )
                  }
                  className="text-[11px] font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2 py-1"
                >
                  <option value="text">Text</option>
                  <option value="yes_no">Yes / No</option>
                  <option value="number">Number</option>
                </select>
                <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={q.required}
                    onChange={(e) =>
                      setQuestions((prev) =>
                        prev.map((item) =>
                          item.id === q.id ? { ...item, required: e.target.checked } : item,
                        ),
                      )
                    }
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  Req
                </label>
                <button
                  type="button"
                  onClick={() => setQuestions((prev) => prev.filter((item) => item.id !== q.id))}
                  aria-label="Remove question"
                  className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        disabled={saving || !activeSessionId}
        onClick={() => void handleSave()}
        className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
      >
        <Save className="w-3.5 h-3.5" />
        {saving ? 'Saving Portal Settings...' : 'Save Portal Settings'}
      </button>
    </div>
  );
}
