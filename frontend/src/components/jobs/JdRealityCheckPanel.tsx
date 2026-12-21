'use client';

import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import type { JobDescription } from '@/context/RecruitmentContext';
import { fetchWithAuth } from '@/lib/apiClient';

interface SkillSupplyMetric {
  skill: string;
  matched_count: number;
  total_candidates: number;
  match_rate_pct: number;
  exclusive_drop_count: number;
  severity: 'ok' | 'tight' | 'bottleneck';
}

interface ExperienceCurvePoint {
  years: number;
  qualified_count: number;
  qualified_pct: number;
  unlock_gain_vs_current: number;
}

interface KnockoutAttritionMetric {
  rule: string;
  label: string;
  passed_count: number;
  flagged_count: number;
  flagged_pct: number;
}

interface JdCompletenessField {
  field: string;
  label: string;
  present: boolean;
}

interface JdRecommendation {
  id: string;
  type: 'move_skill_to_preferred' | 'lower_experience' | 'add_jd_field';
  priority: 'high' | 'medium' | 'low';
  message: string;
  skill?: string;
  suggested_experience_years?: number;
  unlock_count?: number;
}

interface RealityCheckReport {
  feasibility_score: number;
  verdict: 'healthy' | 'tight' | 'unrealistic';
  total_candidates: number;
  required_skills: SkillSupplyMetric[];
  experience: {
    target_years: number;
    pool_avg_years: number;
    pool_median_years: number;
    qualified_count: number;
    underqualified_pct: number;
    curve: ExperienceCurvePoint[];
  };
  knockout_attrition: KnockoutAttritionMetric[];
  completeness: {
    present_count: number;
    total_count: number;
    fields: JdCompletenessField[];
  };
  recommendations: JdRecommendation[];
}

interface JdRealityCheckPanelProps {
  activeSessionId: string | null;
  jd: JobDescription;
  onUpdated: () => Promise<void>;
}

function extractDetail(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'detail' in data) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === 'string') return detail;
  }
  return fallback;
}

export default function JdRealityCheckPanel({
  activeSessionId,
  jd,
  onUpdated,
}: JdRealityCheckPanelProps) {
  const [report, setReport] = useState<RealityCheckReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!activeSessionId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/jd/reality-check`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as RealityCheckReport;
        if (!cancelled) setReport(data);
      } catch {
        // non-fatal
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, jd.role, jd.experience_years, jd.required_skills?.length, reloadTick]);

  const applyAdjustment = async (
    key: string,
    payload:
      | { action: 'move_skill_to_preferred'; skill: string }
      | { action: 'move_skill_to_required'; skill: string }
      | { action: 'set_experience_years'; experience_years: number },
    successText: string,
  ) => {
    if (!activeSessionId) return;
    setBusyKey(key);
    setNotice(null);
    try {
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/jd/apply-adjustment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractDetail(data, `Adjustment failed (HTTP ${res.status})`));
      }
      if (data.reality_check) {
        setReport(data.reality_check as RealityCheckReport);
      }
      await onUpdated();
      setNotice({ type: 'success', text: `${successText} (0 credits used)` });
    } catch (err: unknown) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to apply adjustment.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  if (!report && !loading) {
    return null;
  }

  const verdictStyle =
    report?.verdict === 'healthy'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : report?.verdict === 'tight'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : 'bg-rose-50 text-rose-700 border-rose-200';

  return (
    <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-extrabold text-xs uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-indigo-600" />
            JD Reality Check & Bottleneck Analyzer
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Live supply check against your {report?.total_candidates ?? 0} candidate(s) · 0 credits
          </p>
        </div>

        <div className="flex items-center gap-2">
          {report && (
            <>
              <span className={`text-[11px] font-black px-2.5 py-0.5 rounded-full border uppercase ${verdictStyle}`}>
                {report.verdict} · {report.feasibility_score}/100
              </span>
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  setReloadTick((t) => t + 1);
                }}
                title="Refresh analysis"
                className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`p-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="underline font-bold cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {report && (
        <>
          {/* Actionable Recommendations */}
          {report.recommendations.length > 0 && (
            <div className="space-y-2">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                Recommended Adjustments
              </span>
              {report.recommendations.map((rec) => (
                <div
                  key={rec.id}
                  className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
                    rec.priority === 'high'
                      ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                      : rec.priority === 'medium'
                      ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  <span className="flex items-start gap-1.5 flex-1 min-w-[200px]">
                    {rec.priority === 'low' ? (
                      <TrendingUp className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-500" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    )}
                    <span>{rec.message}</span>
                  </span>
                  {rec.type === 'move_skill_to_preferred' && rec.skill && (
                    <button
                      type="button"
                      disabled={busyKey === rec.id}
                      onClick={() =>
                        void applyAdjustment(
                          rec.id,
                          { action: 'move_skill_to_preferred', skill: rec.skill! },
                          `Moved "${rec.skill}" to Preferred Skills and re-scored`,
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      Move to Preferred <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                  {rec.type === 'lower_experience' &&
                    typeof rec.suggested_experience_years === 'number' && (
                      <button
                        type="button"
                        disabled={busyKey === rec.id}
                        onClick={() =>
                          void applyAdjustment(
                            rec.id,
                            {
                              action: 'set_experience_years',
                              experience_years: rec.suggested_experience_years!,
                            },
                            `Updated target experience to ${rec.suggested_experience_years} yrs and re-scored`,
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        Set to {rec.suggested_experience_years} yrs
                      </button>
                    )}
                </div>
              ))}
            </div>
          )}

          {/* Skill Bottleneck Supply Bars */}
          {report.required_skills.length > 0 && (
            <div className="space-y-2">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                Required Skill Supply ({report.required_skills.length})
              </span>
              <div className="space-y-2">
                {report.required_skills.map((metric) => {
                  const barColor =
                    metric.severity === 'ok'
                      ? 'bg-emerald-500'
                      : metric.severity === 'tight'
                      ? 'bg-amber-500'
                      : 'bg-rose-500';
                  return (
                    <div key={metric.skill} className="space-y-1 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-slate-800">{metric.skill}</span>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono text-slate-600">
                            {metric.matched_count}/{metric.total_candidates} ({metric.match_rate_pct}%)
                          </span>
                          {metric.exclusive_drop_count > 0 && metric.total_candidates > 0 && (
                            <span
                              title="Candidates matching every other required skill except this one"
                              className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700"
                            >
                              -{metric.exclusive_drop_count} sole drop
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={busyKey === `skill-${metric.skill}`}
                            onClick={() =>
                              void applyAdjustment(
                                `skill-${metric.skill}`,
                                { action: 'move_skill_to_preferred', skill: metric.skill },
                                `Moved "${metric.skill}" to Preferred Skills and re-scored`,
                              )
                            }
                            className="text-[10px] font-bold text-indigo-600 hover:underline cursor-pointer disabled:opacity-50"
                          >
                            → Preferred
                          </button>
                        </div>
                      </div>
                      <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          style={{ width: `${metric.match_rate_pct}%` }}
                          className={`h-full ${barColor} rounded-full transition-all`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Experience Supply Curve */}
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                Experience Supply Curve
              </span>
              <span className="text-slate-600 font-medium">
                Target: <strong>{report.experience.target_years}y</strong> · Pool Avg:{' '}
                <strong>{report.experience.pool_avg_years}y</strong> · Median:{' '}
                <strong>{report.experience.pool_median_years}y</strong>
              </span>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-9 gap-1.5">
              {report.experience.curve.map((pt) => {
                const isTarget = pt.years === report.experience.target_years;
                return (
                  <button
                    key={pt.years}
                    type="button"
                    disabled={isTarget || busyKey === `exp-${pt.years}`}
                    onClick={() =>
                      void applyAdjustment(
                        `exp-${pt.years}`,
                        { action: 'set_experience_years', experience_years: pt.years },
                        `Set target experience to ${pt.years} yrs and re-scored`,
                      )
                    }
                    title={`Click to set target to ${pt.years} years`}
                    className={`p-2 rounded-xl border text-center transition cursor-pointer ${
                      isTarget
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 hover:bg-indigo-50 border-slate-200 text-slate-700'
                    }`}
                  >
                    <span className="text-[10px] font-black block">{pt.years}y+</span>
                    <span className="text-xs font-mono font-bold block">{pt.qualified_count}</span>
                    {!isTarget && pt.unlock_gain_vs_current > 0 && (
                      <span className="text-[9px] font-bold text-emerald-600 block">
                        +{pt.unlock_gain_vs_current}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Knockout Gate Attrition */}
          {report.knockout_attrition.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-100">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                Active Knockout Gate Attrition
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {report.knockout_attrition.map((item) => (
                  <div
                    key={item.rule}
                    className="p-2.5 rounded-xl bg-amber-50/50 border border-amber-200/80 flex items-center justify-between text-xs"
                  >
                    <span className="font-bold text-slate-800 truncate">{item.label}</span>
                    <span className="font-mono text-[11px] font-bold text-amber-800 shrink-0 ml-2">
                      {item.flagged_count} flagged ({item.flagged_pct}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* JD Completeness */}
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
              JD Completeness ({report.completeness.present_count}/{report.completeness.total_count})
            </span>
            <div className="flex flex-wrap gap-1.5">
              {report.completeness.fields.map((field) => (
                <span
                  key={field.field}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                    field.present
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-slate-50 border-slate-200 text-slate-500'
                  }`}
                >
                  {field.present && <CheckCircle2 className="w-2.5 h-2.5" />}
                  {field.label}
                </span>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
