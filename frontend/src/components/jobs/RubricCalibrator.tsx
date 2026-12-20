'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Sparkles,
  Plus,
  Minus,
  CheckCircle2,
  RotateCcw,
  Eye,
  ShieldAlert,
  History,
  X,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  JobDescription,
  KnockoutRules,
  RubricRevision,
  RubricWeights,
} from '@/context/RecruitmentContext';
import { fetchWithAuth } from '@/lib/apiClient';

interface RubricPreset {
  id: string;
  name: string;
  description: string;
  weights: RubricWeights;
}

interface RubricSummary {
  total_candidates: number;
  passed_count: number;
  flagged_count: number;
  avg_score: number;
}

interface PreviewCandidateDelta {
  candidate_id: string;
  name: string;
  old_score: number;
  new_score: number;
  delta: number;
  old_rank: number;
  new_rank: number;
  rank_delta: number;
  knockout_status: 'passed' | 'flagged';
  newly_flagged: boolean;
  failed_reasons: string[];
}

interface PreviewResult {
  summary: {
    total_candidates: number;
    passed_count: number;
    flagged_count: number;
    newly_flagged_count: number;
    avg_score_before: number;
    avg_score_after: number;
    avg_delta: number;
  };
  candidates: PreviewCandidateDelta[];
}

interface RubricApiResponse {
  rubric_version: number;
  rubric_updated_at: string | null;
  weights: RubricWeights;
  knockout_rules: KnockoutRules;
  presets?: RubricPreset[];
  history?: RubricRevision[];
  summary?: RubricSummary;
}

interface RubricCalibratorProps {
  activeSessionId: string | null;
  jd: JobDescription;
  onApplied: () => Promise<void>;
}

const DEFAULT_WEIGHTS: RubricWeights = {
  technical: 35,
  experience: 25,
  architecture: 15,
  leadership: 15,
  education: 10,
};

const DEFAULT_KNOCKOUT: KnockoutRules = {
  min_experience_years: null,
  must_have_skills: [],
  location_keywords: [],
  min_match_score: null,
};

const DEFAULT_PRESETS: RubricPreset[] = [
  { id: 'balanced', name: 'Balanced', description: 'Default 5-pillar balance.', weights: DEFAULT_WEIGHTS },
  {
    id: 'technical_heavy',
    name: 'Technical Heavy',
    description: 'Prioritizes hands-on stack match.',
    weights: { technical: 50, experience: 20, architecture: 15, leadership: 10, education: 5 },
  },
  {
    id: 'leadership_staff',
    name: 'Leadership / Staff',
    description: 'Emphasizes architecture and leadership.',
    weights: { technical: 25, experience: 25, architecture: 20, leadership: 25, education: 5 },
  },
  {
    id: 'early_career',
    name: 'Early Career',
    description: 'Weights skills and credentials higher.',
    weights: { technical: 35, experience: 10, architecture: 15, leadership: 15, education: 25 },
  },
];

const PILLARS: ReadonlyArray<{
  key: keyof RubricWeights;
  title: string;
  desc: (jd: JobDescription) => string;
  barClass: string;
}> = [
  {
    key: 'technical',
    title: 'Technical Stack Proficiency',
    desc: () => 'Match coverage across required skills plus bonus for preferred technologies.',
    barClass: 'bg-indigo-600',
  },
  {
    key: 'experience',
    title: 'Experience & Seniority Alignment',
    desc: (jd) => `Target threshold: ${jd.experience_years || 0}+ years relevant domain history.`,
    barClass: 'bg-purple-600',
  },
  {
    key: 'architecture',
    title: 'System Architecture & Problem Solving',
    desc: () => 'Demonstrated capacity for scalable design, infrastructure, and engineering depth.',
    barClass: 'bg-cyan-600',
  },
  {
    key: 'leadership',
    title: 'Communication & Leadership Signals',
    desc: () => 'Cross-functional collaboration, mentorship, ownership, and team delivery.',
    barClass: 'bg-emerald-600',
  },
  {
    key: 'education',
    title: 'Domain Credentials & Education',
    desc: () => 'Degrees, professional certifications, and relevant credentials.',
    barClass: 'bg-amber-500',
  },
];

function extractErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'detail' in data) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === 'string') return detail;
    if (detail && typeof detail === 'object' && 'message' in detail) {
      const msg = (detail as { message?: unknown }).message;
      if (typeof msg === 'string') return msg;
    }
  }
  return fallback;
}

export default function RubricCalibrator({ activeSessionId, jd, onApplied }: RubricCalibratorProps) {
  const [weights, setWeights] = useState<RubricWeights>(jd.rubric_weights ?? DEFAULT_WEIGHTS);
  const [knockout, setKnockout] = useState<KnockoutRules>(jd.knockout_rules ?? DEFAULT_KNOCKOUT);
  const [presets, setPresets] = useState<RubricPreset[]>(DEFAULT_PRESETS);
  const [version, setVersion] = useState<number>(jd.rubric_version ?? 1);
  const [updatedAt, setUpdatedAt] = useState<string | null>(jd.rubric_updated_at ?? null);
  const [history, setHistory] = useState<RubricRevision[]>(jd.rubric_history ?? []);
  const [summary, setSummary] = useState<RubricSummary | null>(null);
  const [note, setNote] = useState('');
  const [mustHaveInput, setMustHaveInput] = useState('');
  const [locationInput, setLocationInput] = useState('');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [loading] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const hydrateFromResponse = useCallback((data: RubricApiResponse) => {
    if (data.weights) setWeights(data.weights);
    if (data.knockout_rules) setKnockout(data.knockout_rules);
    if (Array.isArray(data.presets) && data.presets.length > 0) setPresets(data.presets);
    if (typeof data.rubric_version === 'number') setVersion(data.rubric_version);
    setUpdatedAt(data.rubric_updated_at ?? null);
    if (Array.isArray(data.history)) setHistory(data.history);
    if (data.summary) setSummary(data.summary);
    setPreview(null);
  }, []);

  useEffect(() => {
    if (!activeSessionId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/rubric`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as RubricApiResponse;
        if (!cancelled) hydrateFromResponse(data);
      } catch {
        // Keep local defaults if rubric fetch is temporarily unavailable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, jd.role, hydrateFromResponse]);

  const totalWeight =
    weights.technical +
    weights.experience +
    weights.architecture +
    weights.leadership +
    weights.education;

  const adjustWeight = (key: keyof RubricWeights, delta: number) => {
    setPreview(null);
    setWeights((prev) => ({
      ...prev,
      [key]: Math.max(0, Math.min(100, prev[key] + delta)),
    }));
  };

  const addTag = (field: 'must_have_skills' | 'location_keywords', raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setPreview(null);
    setKnockout((prev) => {
      if (prev[field].some((v) => v.toLowerCase() === trimmed.toLowerCase())) return prev;
      return { ...prev, [field]: [...prev[field], trimmed] };
    });
    if (field === 'must_have_skills') setMustHaveInput('');
    else setLocationInput('');
  };

  const removeTag = (field: 'must_have_skills' | 'location_keywords', value: string) => {
    setPreview(null);
    setKnockout((prev) => ({
      ...prev,
      [field]: prev[field].filter((v) => v !== value),
    }));
  };

  const handlePreview = async () => {
    if (!activeSessionId || totalWeight !== 100) return;
    setPreviewing(true);
    setStatusMsg(null);
    try {
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/rubric/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ weights, knockout_rules: knockout }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractErrorMessage(data, `Preview failed (HTTP ${res.status})`));
      }
      setPreview(data as PreviewResult);
    } catch (err: unknown) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Preview failed.',
      });
    } finally {
      setPreviewing(false);
    }
  };

  const handleApply = async () => {
    if (!activeSessionId) {
      setStatusMsg({ type: 'error', text: 'No active campaign — create a session first.' });
      return;
    }
    if (totalWeight !== 100) {
      setStatusMsg({ type: 'error', text: `Total must be 100% (currently ${totalWeight}%).` });
      return;
    }
    setApplying(true);
    setStatusMsg(null);
    try {
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/rubric`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          weights,
          knockout_rules: knockout,
          note: note.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractErrorMessage(data, `Calibration failed (HTTP ${res.status})`));
      }
      hydrateFromResponse(data as RubricApiResponse);
      setPreview(null);
      setNote('');
      await onApplied();
      const count = (data as RubricApiResponse).summary?.total_candidates ?? 0;
      setStatusMsg({
        type: 'success',
        text: `Saved rubric v${(data as RubricApiResponse).rubric_version} and deterministically re-scored ${count} candidate(s) — 0 credits used.`,
      });
    } catch (err: unknown) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Calibration failed.',
      });
    } finally {
      setApplying(false);
    }
  };

  const handleReset = async () => {
    if (!activeSessionId) return;
    setApplying(true);
    setStatusMsg(null);
    try {
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/rubric/reset`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractErrorMessage(data, `Reset failed (HTTP ${res.status})`));
      }
      hydrateFromResponse(data as RubricApiResponse);
      setPreview(null);
      await onApplied();
      setStatusMsg({
        type: 'success',
        text: `Rubric reset to balanced default (v${(data as RubricApiResponse).rubric_version}).`,
      });
    } catch (err: unknown) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Reset failed.',
      });
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="p-5 rounded-2xl bg-indigo-50/40 border border-indigo-100 space-y-5">
      {/* Header & Version Summary */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-extrabold text-xs uppercase tracking-wider text-indigo-950 flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-indigo-600" />
            5-Pillar Scoring Rubric & Knockout Engine
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Deterministic, versioned scoring · 0 credits per calibration
            {updatedAt ? ` · Updated ${new Date(updatedAt).toLocaleString()}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border bg-white text-indigo-700 border-indigo-200">
            v{version}
          </span>
          <span
            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
              totalWeight === 100
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-rose-50 text-rose-700 border-rose-200'
            }`}
          >
            Total: {totalWeight}%
          </span>
        </div>
      </div>

      {/* Live Pool Summary */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
          <div className="bg-white rounded-xl border border-indigo-100 p-2">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Scored</span>
            <span className="text-sm font-black text-slate-800">{summary.total_candidates}</span>
          </div>
          <div className="bg-white rounded-xl border border-emerald-100 p-2">
            <span className="text-[10px] uppercase font-bold text-emerald-600 block">Gates Passed</span>
            <span className="text-sm font-black text-emerald-700">{summary.passed_count}</span>
          </div>
          <div className="bg-white rounded-xl border border-amber-100 p-2">
            <span className="text-[10px] uppercase font-bold text-amber-600 block">Flagged</span>
            <span className="text-sm font-black text-amber-700">{summary.flagged_count}</span>
          </div>
          <div className="bg-white rounded-xl border border-indigo-100 p-2">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Avg Score</span>
            <span className="text-sm font-black text-indigo-700">{summary.avg_score}%</span>
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {statusMsg && (
        <div
          className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            statusMsg.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{statusMsg.text}</span>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="font-bold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Presets */}
      <div className="space-y-1.5">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
          Calibration Presets
        </span>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((preset) => {
            const isActive =
              preset.weights.technical === weights.technical &&
              preset.weights.experience === weights.experience &&
              preset.weights.architecture === weights.architecture &&
              preset.weights.leadership === weights.leadership &&
              preset.weights.education === weights.education;
            return (
              <button
                key={preset.id}
                type="button"
                title={preset.description}
                onClick={() => {
                  setPreview(null);
                  setWeights({ ...preset.weights });
                }}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                  isActive
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300 hover:text-indigo-700'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* 5-Pillar Weight Editors */}
      <div className={`space-y-2.5 ${loading ? 'opacity-70' : ''}`}>
        {PILLARS.map((pillar) => {
          const val = weights[pillar.key];
          return (
            <div
              key={pillar.key}
              className="p-3 bg-white rounded-xl border border-indigo-100/80 flex items-start justify-between gap-3"
            >
              <div className="flex-1 min-w-0">
                <span className="text-xs font-bold text-slate-900 block">{pillar.title}</span>
                <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">{pillar.desc(jd)}</p>
                <div className="h-1.5 bg-slate-100 rounded-full mt-2 overflow-hidden">
                  <div
                    style={{ width: `${Math.min(100, val)}%` }}
                    className={`h-full ${pillar.barClass} rounded-full transition-all duration-200`}
                  />
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0 ml-2">
                <button
                  type="button"
                  onClick={() => adjustWeight(pillar.key, -5)}
                  aria-label={`Decrease ${pillar.title}`}
                  className="w-6 h-6 rounded bg-white border border-slate-200 flex items-center justify-center hover:bg-slate-50 cursor-pointer"
                >
                  <Minus className="w-3 h-3 text-indigo-600" />
                </button>
                <span className="text-xs font-black text-indigo-600 bg-indigo-50 px-2 py-1 rounded-lg w-11 text-center">
                  {val}%
                </span>
                <button
                  type="button"
                  onClick={() => adjustWeight(pillar.key, 5)}
                  aria-label={`Increase ${pillar.title}`}
                  className="w-6 h-6 rounded bg-white border border-slate-200 flex items-center justify-center hover:bg-slate-50 cursor-pointer"
                >
                  <Plus className="w-3 h-3 text-indigo-600" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Hard Knockout Gates Editor */}
      <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h4 className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-amber-600" />
              Hard Knockout Filters
            </h4>
            <p className="text-[11px] text-amber-700 mt-0.5">
              GDPR Art. 22 safe: failed gates flag candidates for human review and never auto-reject.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="text-[11px] font-bold text-slate-600 block">Min Experience (Years)</span>
            <input
              type="number"
              min={0}
              max={50}
              placeholder="No minimum"
              value={knockout.min_experience_years ?? ''}
              onChange={(e) => {
                setPreview(null);
                const raw = e.target.value;
                setKnockout((prev) => ({
                  ...prev,
                  min_experience_years: raw === '' ? null : Math.max(0, Math.min(50, Number(raw))),
                }));
              }}
              className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[11px] font-bold text-slate-600 block">Min Match Score (%)</span>
            <input
              type="number"
              min={0}
              max={100}
              placeholder="No threshold"
              value={knockout.min_match_score ?? ''}
              onChange={(e) => {
                setPreview(null);
                const raw = e.target.value;
                setKnockout((prev) => ({
                  ...prev,
                  min_match_score: raw === '' ? null : Math.max(0, Math.min(100, Number(raw))),
                }));
              }}
              className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-500"
            />
          </label>
        </div>

        {/* Must-Have Skills */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-bold text-slate-600 block">
            Must-Have Skills (synonym-aware)
          </span>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="e.g. Kubernetes, TypeScript"
              value={mustHaveInput}
              onChange={(e) => setMustHaveInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag('must_have_skills', mustHaveInput);
                }
              }}
              className="flex-1 px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={() => addTag('must_have_skills', mustHaveInput)}
              className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
            >
              Add
            </button>
          </div>
          {knockout.must_have_skills.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {knockout.must_have_skills.map((skill) => (
                <span
                  key={skill}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-semibold"
                >
                  {skill}
                  <button
                    type="button"
                    onClick={() => removeTag('must_have_skills', skill)}
                    aria-label={`Remove ${skill}`}
                    className="hover:text-rose-600 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Location Keywords */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-bold text-slate-600 block">
            Location / Work-Mode Keywords
          </span>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="e.g. Remote, Bengaluru, Hybrid"
              value={locationInput}
              onChange={(e) => setLocationInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag('location_keywords', locationInput);
                }
              }}
              className="flex-1 px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={() => addTag('location_keywords', locationInput)}
              className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
            >
              Add
            </button>
          </div>
          {knockout.location_keywords.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {knockout.location_keywords.map((kw) => (
                <span
                  key={kw}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold"
                >
                  {kw}
                  <button
                    type="button"
                    onClick={() => removeTag('location_keywords', kw)}
                    aria-label={`Remove ${kw}`}
                    className="hover:text-rose-600 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Audit Note */}
      <input
        type="text"
        maxLength={300}
        placeholder="Optional revision note (e.g. Increased architecture weight after HM sync)..."
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="w-full px-3 py-2 text-xs bg-white border border-indigo-100 rounded-xl placeholder-slate-400 focus:outline-none focus:border-indigo-400"
      />

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handlePreview()}
          disabled={previewing || totalWeight !== 100 || !activeSessionId}
          className="px-3.5 py-2.5 rounded-xl bg-white border border-indigo-200 hover:bg-indigo-50 text-indigo-700 text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          {previewing ? 'Simulating...' : 'Preview Impact'}
        </button>

        <button
          type="button"
          onClick={() => void handleApply()}
          disabled={applying || totalWeight !== 100 || !activeSessionId}
          className={`flex-1 min-w-[180px] py-2.5 px-4 rounded-xl text-xs font-bold flex items-center justify-center gap-2 shadow-sm transition cursor-pointer ${
            totalWeight === 100
              ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
              : 'bg-slate-300 text-slate-500 cursor-not-allowed'
          }`}
        >
          {applying ? (
            <>
              <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
              Applying...
            </>
          ) : (
            <>
              <CheckCircle2 className="w-4 h-4" />
              Apply & Re-Score Candidates
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => void handleReset()}
          disabled={applying || !activeSessionId}
          title="Reset weights and knockout rules to balanced default"
          className="px-3 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset
        </button>
      </div>

      {/* Dry-Run Preview Impact Table */}
      {preview && (
        <div className="p-4 bg-white rounded-xl border border-indigo-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-extrabold text-indigo-950">
              What-If Simulation (Not Yet Saved)
            </h4>
            <div className="flex items-center gap-2 text-[11px] font-bold">
              <span className="text-slate-600">
                Avg: {preview.summary.avg_score_before}% → {preview.summary.avg_score_after}% (
                <span className={preview.summary.avg_delta >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                  {preview.summary.avg_delta >= 0 ? '+' : ''}
                  {preview.summary.avg_delta}%
                </span>
                )
              </span>
              {preview.summary.newly_flagged_count > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800">
                  +{preview.summary.newly_flagged_count} newly flagged
                </span>
              )}
            </div>
          </div>

          {preview.candidates.length === 0 ? (
            <p className="text-xs text-slate-400 italic">No candidates in this campaign yet.</p>
          ) : (
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 custom-scrollbar">
              {preview.candidates.slice(0, 20).map((cand) => (
                <div key={cand.candidate_id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="text-[10px] font-black text-slate-400 w-5">#{cand.new_rank}</span>
                    <div className="min-w-0">
                      <span className="font-bold text-slate-800 truncate block">{cand.name}</span>
                      {cand.failed_reasons.length > 0 && (
                        <span className="text-[10px] text-amber-700 truncate block">
                          {cand.failed_reasons[0]}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {cand.newly_flagged && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                        Flagged
                      </span>
                    )}
                    {cand.rank_delta !== 0 && (
                      <span
                        className={`inline-flex items-center text-[10px] font-bold ${
                          cand.rank_delta > 0 ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {cand.rank_delta > 0 ? (
                          <ArrowUp className="w-3 h-3" />
                        ) : (
                          <ArrowDown className="w-3 h-3" />
                        )}
                        {Math.abs(cand.rank_delta)}
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-slate-600">
                      {cand.old_score}% → <strong className="text-slate-900">{cand.new_score}%</strong>
                    </span>
                    <span
                      className={`text-[10px] font-bold w-11 text-right ${
                        cand.delta > 0
                          ? 'text-emerald-600'
                          : cand.delta < 0
                          ? 'text-rose-600'
                          : 'text-slate-400'
                      }`}
                    >
                      {cand.delta > 0 ? '+' : ''}
                      {cand.delta}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Revision History */}
      {history.length > 0 && (
        <div className="border-t border-indigo-100 pt-3">
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            className="w-full flex items-center justify-between text-xs font-bold text-slate-600 hover:text-indigo-700 cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" />
              Calibration History ({history.length})
            </span>
            {showHistory ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {showHistory && (
            <div className="mt-2.5 space-y-2 max-h-48 overflow-y-auto custom-scrollbar">
              {history.map((rev) => (
                <div
                  key={`${rev.version}-${rev.at}`}
                  className="p-2.5 bg-white rounded-xl border border-slate-200 text-[11px] space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-indigo-700">v{rev.version}</span>
                    <span className="text-slate-400">{new Date(rev.at).toLocaleString()}</span>
                  </div>
                  <p className="text-slate-600 font-medium">
                    Tech {rev.weights.technical}% · Exp {rev.weights.experience}% · Arch{' '}
                    {rev.weights.architecture}% · Lead {rev.weights.leadership}% · Edu{' '}
                    {rev.weights.education}%
                  </p>
                  {rev.note && <p className="text-slate-500 italic">&ldquo;{rev.note}&rdquo;</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
