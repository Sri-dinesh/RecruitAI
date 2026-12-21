'use client';

import React, { useEffect, useState } from 'react';
import {
  X,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Trash2,
  Plus,
} from 'lucide-react';
import type {
  InterviewScorecard,
  ScorecardCalibrationSummary,
  ScorecardDecision,
  ScorecardRatings,
} from '@/context/RecruitmentContext';
import { fetchWithAuth } from '@/lib/apiClient';

interface ScorecardModalProps {
  isOpen: boolean;
  onClose: () => void;
  interviewId: string | null;
  candidateName: string;
  roundTitle: string;
  onUpdated: () => Promise<void>;
}

const DECISIONS: ReadonlyArray<{
  value: ScorecardDecision;
  label: string;
  activeClass: string;
  idleClass: string;
}> = [
  {
    value: 'strong_hire',
    label: 'Strong Hire',
    activeClass: 'bg-emerald-600 text-white border-emerald-600',
    idleClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  {
    value: 'hire',
    label: 'Hire',
    activeClass: 'bg-sky-600 text-white border-sky-600',
    idleClass: 'bg-sky-50 text-sky-700 border-sky-200',
  },
  {
    value: 'no_hire',
    label: 'No Hire',
    activeClass: 'bg-amber-600 text-white border-amber-600',
    idleClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  {
    value: 'strong_no_hire',
    label: 'Strong No Hire',
    activeClass: 'bg-rose-600 text-white border-rose-600',
    idleClass: 'bg-rose-50 text-rose-700 border-rose-200',
  },
];

const COMPETENCIES: ReadonlyArray<{ key: keyof ScorecardRatings; label: string }> = [
  { key: 'technical_depth', label: 'Technical Depth' },
  { key: 'problem_solving', label: 'Problem Solving' },
  { key: 'architecture', label: 'System Architecture' },
  { key: 'communication', label: 'Communication' },
  { key: 'culture_collaboration', label: 'Culture & Collaboration' },
];

const DEFAULT_RATINGS: ScorecardRatings = {
  technical_depth: 3,
  problem_solving: 3,
  architecture: 3,
  communication: 3,
  culture_collaboration: 3,
};

function decisionBadge(decision: ScorecardDecision) {
  return DECISIONS.find((d) => d.value === decision) ?? DECISIONS[1]!;
}

function extractDetail(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'detail' in data) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === 'string') return detail;
  }
  return fallback;
}

export default function ScorecardModal({
  isOpen,
  onClose,
  interviewId,
  candidateName,
  roundTitle,
  onUpdated,
}: ScorecardModalProps) {
  const [scorecards, setScorecards] = useState<InterviewScorecard[]>([]);
  const [calibration, setCalibration] = useState<ScorecardCalibrationSummary | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [decision, setDecision] = useState<ScorecardDecision>('hire');
  const [ratings, setRatings] = useState<ScorecardRatings>(DEFAULT_RATINGS);
  const [strengthInput, setStrengthInput] = useState('');
  const [concernInput, setConcernInput] = useState('');
  const [strengths, setStrengths] = useState<string[]>([]);
  const [concerns, setConcerns] = useState<string[]>([]);
  const [summary, setSummary] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !interviewId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/interviews/${encodeURIComponent(interviewId)}/scorecards`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;
        setScorecards(Array.isArray(data.scorecards) ? (data.scorecards as InterviewScorecard[]) : []);
        setCalibration((data.calibration ?? null) as ScorecardCalibrationSummary | null);
      } catch {
        // non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, interviewId]);

  if (!isOpen || !interviewId) return null;

  const addChip = (kind: 'strength' | 'concern') => {
    const val = (kind === 'strength' ? strengthInput : concernInput).trim();
    if (!val) return;
    if (kind === 'strength') {
      if (strengths.length < 8 && !strengths.includes(val)) setStrengths((p) => [...p, val]);
      setStrengthInput('');
    } else {
      if (concerns.length < 8 && !concerns.includes(val)) setConcerns((p) => [...p, val]);
      setConcernInput('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetchWithAuth(
        `/api/interviews/${encodeURIComponent(interviewId)}/scorecards`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            interviewer_name: name.trim(),
            interviewer_email: email.trim(),
            decision,
            ratings,
            strengths,
            concerns,
            summary: summary.trim(),
          }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractDetail(data, `Could not save scorecard (HTTP ${res.status})`));
      }
      setScorecards(Array.isArray(data.scorecards) ? (data.scorecards as InterviewScorecard[]) : []);
      setCalibration((data.calibration ?? null) as ScorecardCalibrationSummary | null);
      setSummary('');
      setStrengths([]);
      setConcerns([]);
      setNotice('Scorecard saved (0 credits used).');
      await onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save scorecard.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (scorecardId: string) => {
    setError(null);
    try {
      const res = await fetchWithAuth(
        `/api/interviews/${encodeURIComponent(interviewId)}/scorecards/${encodeURIComponent(scorecardId)}`,
        { method: 'DELETE' },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractDetail(data, `Could not delete scorecard (HTTP ${res.status})`));
      }
      setScorecards(Array.isArray(data.scorecards) ? (data.scorecards as InterviewScorecard[]) : []);
      setCalibration((data.calibration ?? null) as ScorecardCalibrationSummary | null);
      await onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-3xl bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <ClipboardCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-black text-slate-900 truncate">
                Interview Scorecard — {candidateName}
              </h2>
              <p className="text-[11px] text-slate-500 truncate">
                {roundTitle} · Structured panel calibration · 0 credits
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-xl hover:bg-slate-200/60 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 custom-scrollbar">
          {/* Panel Summary & Disagreement Alert */}
          {calibration && calibration.count > 0 && (
            <div className="space-y-3">
              <div
                className={`p-4 rounded-2xl border space-y-2 ${
                  calibration.disagreement_detected
                    ? 'bg-amber-50 border-amber-300'
                    : 'bg-emerald-50/60 border-emerald-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-extrabold flex items-center gap-1.5 text-slate-900">
                    {calibration.disagreement_detected ? (
                      <AlertTriangle className="w-4 h-4 text-amber-600" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    )}
                    Consensus: {calibration.consensus_label} ({calibration.count} scorecard
                    {calibration.count === 1 ? '' : 's'})
                  </span>
                  <span className="text-xs font-mono font-black text-indigo-700">
                    Avg {calibration.avg_overall} / 5.0
                  </span>
                </div>
                {calibration.disagreement_detected && (
                  <ul className="text-xs text-amber-900 space-y-0.5 list-disc pl-5">
                    {calibration.disagreement_reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center text-[11px]">
                {COMPETENCIES.map((c) => (
                  <div key={c.key} className="p-2 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="font-bold text-slate-500 block truncate">{c.label}</span>
                    <span className="font-mono font-black text-slate-900">
                      {calibration.avg_by_competency[c.key]} / 5
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
              {error}
            </div>
          )}
          {notice && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium">
              ✓ {notice}
            </div>
          )}

          {/* Submit / Update Form */}
          <form onSubmit={handleSubmit} className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-4">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
              Submit / Update Your Scorecard
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                required
                placeholder="Interviewer full name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-500"
              />
              <input
                type="email"
                required
                placeholder="interviewer@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              {DECISIONS.map((d) => (
                <button
                  key={d.value}
                  type="button"
                  onClick={() => setDecision(d.value)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                    decision === d.value ? d.activeClass : `${d.idleClass} hover:opacity-90`
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>

            <div className="space-y-2">
              {COMPETENCIES.map((comp) => (
                <div
                  key={comp.key}
                  className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3 py-2"
                >
                  <span className="text-xs font-bold text-slate-700">{comp.label}</span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((score) => (
                      <button
                        key={score}
                        type="button"
                        onClick={() => setRatings((prev) => ({ ...prev, [comp.key]: score }))}
                        className={`w-7 h-7 rounded-lg text-xs font-black border transition cursor-pointer ${
                          ratings[comp.key] === score
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-indigo-300'
                        }`}
                      >
                        {score}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    placeholder="Add strength..."
                    value={strengthInput}
                    onChange={(e) => setStrengthInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addChip('strength');
                      }
                    }}
                    className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg"
                  />
                  <button
                    type="button"
                    onClick={() => addChip('strength')}
                    className="px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {strengths.map((s) => (
                    <span
                      key={s}
                      className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700"
                    >
                      + {s}
                    </span>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    placeholder="Add concern..."
                    value={concernInput}
                    onChange={(e) => setConcernInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addChip('concern');
                      }
                    }}
                    className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg"
                  />
                  <button
                    type="button"
                    onClick={() => addChip('concern')}
                    className="px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {concerns.map((c) => (
                    <span
                      key={c}
                      className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800"
                    >
                      ! {c}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <textarea
              rows={3}
              required
              placeholder="Evidence-backed justification for your recommendation..."
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-500"
            />

            <button
              type="submit"
              disabled={saving}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
            >
              {saving ? 'Saving Scorecard...' : 'Save Structured Scorecard'}
            </button>
          </form>

          {/* Submitted Scorecards List */}
          {scorecards.length > 0 && (
            <div className="space-y-2.5">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                Submitted Scorecards ({scorecards.length})
              </h3>
              {scorecards.map((card) => {
                const badge = decisionBadge(card.decision);
                return (
                  <div
                    key={card.id}
                    className="p-3.5 rounded-2xl bg-white border border-slate-200 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-extrabold text-slate-900">{card.interviewer_name}</span>
                        <span className="text-slate-400 ml-1.5 text-[11px]">
                          {card.interviewer_email}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${badge.idleClass}`}>
                          {badge.label}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleDelete(card.id)}
                          aria-label="Delete scorecard"
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="text-slate-700 leading-relaxed">{card.summary}</p>
                    <p className="text-[11px] font-mono text-slate-500">
                      Tech {card.ratings.technical_depth} · PS {card.ratings.problem_solving} · Arch{' '}
                      {card.ratings.architecture} · Comm {card.ratings.communication} · Culture{' '}
                      {card.ratings.culture_collaboration}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
