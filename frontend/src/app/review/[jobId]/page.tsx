'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import {
  Sparkles,
  ShieldCheck,
  EyeOff,
  Clock,
  CheckCircle2,
  PauseCircle,
  XCircle,
  AlertCircle,
  MapPin,
  Briefcase,
  Mail,
  Phone,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  MessageSquare,
} from 'lucide-react';
import { extractApiError } from '@/lib/apiClient';
import { safeExternalHref } from '@/lib/url';

const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL || '';

type HmDecision = 'approve' | 'hold' | 'reject';

interface PublicFeedbackItem {
  id: string;
  reviewer_name: string;
  decision: HmDecision;
  comment: string;
  updated_at: string;
}

interface ConsensusCounts {
  approve: number;
  hold: number;
  reject: number;
  total: number;
}

interface ScoreBreakdown {
  technical_score: number;
  experience_score: number;
  architecture_score: number;
  leadership_score: number;
  education_score: number;
  weights?: {
    technical: number;
    experience: number;
    architecture: number;
    leadership: number;
    education: number;
  };
}

interface PublicCandidate {
  candidate_id: string;
  name: string;
  headline: string | null;
  summary: string;
  email: string | null;
  phone: string | null;
  location: string | null;
  linkedin_url: string | null;
  experience_years: number;
  skills: string[];
  matched_skills: string[];
  gaps: string[];
  education: string[];
  certifications: string[];
  work_experience: string[];
  skill_evidence: Array<{ skill: string; matched_term: string; excerpt: string }>;
  screening_answers: Array<{ question_id: string; prompt: string; answer: string }>;
  match_score: number | null;
  score_breakdown: ScoreBreakdown | null;
  feedback: PublicFeedbackItem[];
  consensus: ConsensusCounts;
}

interface PublicReviewPayload {
  job_id: string;
  label: string;
  role: string;
  company_name: string;
  department: string | null;
  blind_mode: boolean;
  show_scores: boolean;
  expires_at: string;
  candidates: PublicCandidate[];
}

function decisionMeta(decision: HmDecision) {
  switch (decision) {
    case 'approve':
      return {
        label: 'Approve',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        activeClass: 'bg-emerald-600 text-white border-emerald-600',
      };
    case 'hold':
      return {
        label: 'Hold',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
        activeClass: 'bg-amber-500 text-white border-amber-500',
      };
    case 'reject':
      return {
        label: 'Reject',
        className: 'bg-rose-50 text-rose-700 border-rose-200',
        activeClass: 'bg-rose-600 text-white border-rose-600',
      };
  }
}

function ReviewContent() {
  const params = useParams<{ jobId: string }>();
  const searchParams = useSearchParams();
  const jobId = typeof params?.jobId === 'string' ? params.jobId : '';
  const token = searchParams.get('k') || '';

  const [review, setReview] = useState<PublicReviewPayload | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');

  const [reviewerName, setReviewerName] = useState('');
  const [reviewerEmail, setReviewerEmail] = useState('');
  const [draftDecisions, setDraftDecisions] = useState<Record<string, HmDecision>>({});
  const [draftComments, setDraftComments] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<Record<string, string>>({});
  const [errorNotice, setErrorNotice] = useState<Record<string, string>>({});
  const [expandedEvidence, setExpandedEvidence] = useState<Record<string, boolean>>({});

  useEffect(() => {
    try {
      const savedName = sessionStorage.getItem('recruitai_hm_name') || '';
      const savedEmail = sessionStorage.getItem('recruitai_hm_email') || '';
      if (savedName || savedEmail) {
        queueMicrotask(() => {
          if (savedName) setReviewerName(savedName);
          if (savedEmail) setReviewerEmail(savedEmail);
        });
      }
    } catch {
      // sessionStorage unavailable
    }
  }, []);

  useEffect(() => {
    if (!jobId || !token) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `${BACKEND_URL}/api/public/review/${encodeURIComponent(jobId)}?k=${encodeURIComponent(token)}`,
        );
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(extractApiError(data, 'This review link is unavailable or has expired.'));
          setLoadState('error');
          return;
        }
        setReview(data as PublicReviewPayload);
        setLoadState('ready');
      } catch {
        if (!cancelled) {
          setLoadError('Unable to reach the review server. Please try again shortly.');
          setLoadState('error');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [jobId, token]);

  const handleSaveFeedback = async (candidateId: string, overrideDecision?: HmDecision) => {
    const decision = overrideDecision ?? draftDecisions[candidateId];
    if (!decision) {
      setErrorNotice((prev) => ({ ...prev, [candidateId]: 'Please choose Approve, Hold, or Reject.' }));
      return;
    }
    if (!reviewerName.trim() || !reviewerEmail.trim()) {
      setErrorNotice((prev) => ({
        ...prev,
        [candidateId]: 'Enter your name and work email in the top bar before submitting feedback.',
      }));
      return;
    }

    try {
      sessionStorage.setItem('recruitai_hm_name', reviewerName.trim());
      sessionStorage.setItem('recruitai_hm_email', reviewerEmail.trim());
    } catch {
      // ignore storage errors
    }

    setSavingId(candidateId);
    setErrorNotice((prev) => ({ ...prev, [candidateId]: '' }));
    setSavedNotice((prev) => ({ ...prev, [candidateId]: '' }));

    try {
      const res = await fetch(`${BACKEND_URL}/api/public/review/${encodeURIComponent(jobId)}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          candidate_id: candidateId,
          reviewer_name: reviewerName.trim(),
          reviewer_email: reviewerEmail.trim(),
          decision,
          comment: (draftComments[candidateId] || '').trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorNotice((prev) => ({
          ...prev,
          [candidateId]: extractApiError(data, `Could not save feedback (HTTP ${res.status}).`),
        }));
        return;
      }

      setDraftDecisions((prev) => ({ ...prev, [candidateId]: decision }));
      setReview((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          candidates: prev.candidates.map((cand) =>
            cand.candidate_id === candidateId
              ? {
                  ...cand,
                  feedback: Array.isArray(data.feedback_list) ? data.feedback_list : cand.feedback,
                  consensus: data.consensus ?? cand.consensus,
                }
              : cand,
          ),
        };
      });
      setSavedNotice((prev) => ({
        ...prev,
        [candidateId]: `Saved "${decisionMeta(decision).label}" recommendation.`,
      }));
    } catch {
      setErrorNotice((prev) => ({
        ...prev,
        [candidateId]: 'Network error saving feedback. Please retry.',
      }));
    } finally {
      setSavingId(null);
    }
  };

  if (!jobId || !token) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-sm space-y-3">
          <AlertCircle className="w-10 h-10 text-amber-500 mx-auto" />
          <h1 className="text-lg font-black text-slate-900">Invalid Review Link</h1>
          <p className="text-sm text-slate-500">
            This shortlist link is missing its access token. Request the full URL from your recruiter.
          </p>
        </div>
      </div>
    );
  }

  if (loadState === 'loading') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-xs font-semibold text-slate-500">Loading shortlist for review...</p>
        </div>
      </div>
    );
  }

  if (loadState === 'error' || !review) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-sm space-y-3">
          <AlertCircle className="w-10 h-10 text-rose-500 mx-auto" />
          <h1 className="text-lg font-black text-slate-900">Review Unavailable</h1>
          <p className="text-sm text-slate-500">{loadError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-16">
      {/* Header */}
      <header className="bg-white border-b border-slate-200/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base sm:text-lg font-black text-slate-900 truncate">
                  {review.label}
                </h1>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                  {review.role}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                {review.company_name}
                {review.department ? ` · ${review.department}` : ''} · {review.candidates.length} candidate(s)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap text-[11px] font-bold">
            {review.blind_mode && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800">
                <ShieldCheck className="w-3.5 h-3.5" /> Blind Review (PII Masked)
              </span>
            )}
            {!review.show_scores && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-slate-700">
                <EyeOff className="w-3.5 h-3.5" /> AI Scores Hidden
              </span>
            )}
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-slate-200 text-slate-600">
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              Expires {new Date(review.expires_at).toLocaleDateString()}
            </span>
          </div>
        </div>
      </header>

      {/* Sticky Reviewer Identity Bar */}
      <div className="sticky top-0 z-20 bg-white/95 backdrop-blur-sm border-b border-slate-200 shadow-xs">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center gap-3">
          <span className="text-xs font-extrabold text-slate-700 shrink-0">Reviewer:</span>
          <input
            type="text"
            placeholder="Your full name"
            value={reviewerName}
            onChange={(e) => setReviewerName(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500 min-w-[160px]"
          />
          <input
            type="email"
            placeholder="you@company.com"
            value={reviewerEmail}
            onChange={(e) => setReviewerEmail(e.target.value)}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500 min-w-[200px]"
          />
          <span className="text-[11px] text-slate-400 ml-auto">
            Advisory recommendations only — your recruiter finalizes pipeline decisions.
          </span>
        </div>
      </div>

      {/* Candidate Cards */}
      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {review.candidates.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center text-sm text-slate-500">
            No candidates are currently available in this shortlist.
          </div>
        ) : (
          review.candidates.map((cand) => {
            const selectedDecision = draftDecisions[cand.candidate_id];
            const showEv = expandedEvidence[cand.candidate_id] ?? false;

            return (
              <article
                key={cand.candidate_id}
                className="bg-white rounded-3xl border border-slate-200/90 p-6 shadow-xs space-y-5"
              >
                {/* Top Row */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div className="min-w-0 space-y-1">
                    <h2 className="text-lg font-black text-slate-900">{cand.name}</h2>
                    {cand.headline && (
                      <p className="text-xs font-semibold text-slate-500">{cand.headline}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1">
                        <Briefcase className="w-3.5 h-3.5 text-slate-400" />
                        {cand.experience_years} yrs exp
                      </span>
                      {cand.location && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 text-slate-400" />
                          {cand.location}
                        </span>
                      )}
                      {cand.email && (
                        <span className="inline-flex items-center gap-1">
                          <Mail className="w-3.5 h-3.5 text-slate-400" />
                          {cand.email}
                        </span>
                      )}
                      {cand.phone && (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="w-3.5 h-3.5 text-slate-400" />
                          {cand.phone}
                        </span>
                      )}
                      {(() => {
                        const safeLinkedin = safeExternalHref(cand.linkedin_url);
                        if (!safeLinkedin) return null;
                        return (
                          <a
                            href={safeLinkedin}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-indigo-600 font-semibold hover:underline"
                          >
                            Profile <ExternalLink className="w-3 h-3" />
                          </a>
                        );
                      })()}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {review.show_scores && cand.match_score !== null && (
                      <div className="text-right">
                        <span className="text-2xl font-black text-indigo-600">
                          {Math.round(cand.match_score)}%
                        </span>
                        <span className="block text-[10px] uppercase font-bold text-slate-400">
                          Rubric Fit
                        </span>
                      </div>
                    )}
                    <div className="flex flex-col items-end gap-1 text-[10px] font-bold">
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700">
                        {cand.consensus.approve} Approve
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800">
                        {cand.consensus.hold} Hold · {cand.consensus.reject} Reject
                      </span>
                    </div>
                  </div>
                </div>

                {cand.summary && (
                  <p className="text-xs text-slate-700 leading-relaxed">{cand.summary}</p>
                )}

                {/* Skills & Gaps */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 block">
                      Matched Skills
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {(cand.matched_skills.length > 0 ? cand.matched_skills : cand.skills).map(
                        (skill, idx) => (
                          <span
                            key={`${skill}-${idx}`}
                            className="px-2 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-medium"
                          >
                            ✓ {skill}
                          </span>
                        ),
                      )}
                    </div>
                  </div>

                  {cand.gaps.length > 0 && (
                    <div className="space-y-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-rose-600 block">
                        Gaps to Probe
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {cand.gaps.map((gap, idx) => (
                          <span
                            key={`${gap}-${idx}`}
                            className="px-2 py-0.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium"
                          >
                            ⚠ {gap}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Optional 5-Pillar Score Bars */}
                {review.show_scores && cand.score_breakdown && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 grid grid-cols-2 sm:grid-cols-5 gap-3 text-center text-[11px]">
                    {[
                      { label: 'Tech', val: cand.score_breakdown.technical_score, max: cand.score_breakdown.weights?.technical ?? 35 },
                      { label: 'Exp', val: cand.score_breakdown.experience_score, max: cand.score_breakdown.weights?.experience ?? 25 },
                      { label: 'Arch', val: cand.score_breakdown.architecture_score, max: cand.score_breakdown.weights?.architecture ?? 15 },
                      { label: 'Lead', val: cand.score_breakdown.leadership_score, max: cand.score_breakdown.weights?.leadership ?? 15 },
                      { label: 'Edu', val: cand.score_breakdown.education_score, max: cand.score_breakdown.weights?.education ?? 10 },
                    ].map((p) => (
                      <div key={p.label} className="bg-white rounded-xl border border-slate-200/80 p-2">
                        <span className="font-bold text-slate-500 block">{p.label}</span>
                        <span className="font-mono font-black text-slate-900">
                          {p.val}/{p.max}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Screening Answers */}
                {cand.screening_answers.length > 0 && (
                  <div className="p-3.5 rounded-2xl bg-indigo-50/40 border border-indigo-100 space-y-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-900 block">
                      Applicant Screening Answers
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {cand.screening_answers.map((ans) => (
                        <div key={ans.question_id} className="bg-white rounded-xl border border-indigo-100 p-2.5 text-xs">
                          <p className="font-bold text-slate-700">{ans.prompt}</p>
                          <p className="text-slate-600 mt-0.5">{ans.answer}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Expandable Resume Evidence */}
                {cand.skill_evidence.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEvidence((prev) => ({
                          ...prev,
                          [cand.candidate_id]: !showEv,
                        }))
                      }
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-700 hover:text-indigo-900 cursor-pointer"
                    >
                      {showEv ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      {showEv ? 'Hide' : 'View'} Resume Evidence ({cand.skill_evidence.length})
                    </button>
                    {showEv && (
                      <div className="mt-2 space-y-2">
                        {cand.skill_evidence.slice(0, 6).map((sn, idx) => (
                          <div
                            key={`${sn.skill}-${idx}`}
                            className="p-2.5 rounded-xl bg-amber-50/60 border border-amber-200/80 text-xs"
                          >
                            <span className="font-bold text-amber-900">{sn.skill}: </span>
                            <span className="italic text-slate-700">&ldquo;{sn.excerpt}&rdquo;</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Feedback Composer */}
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-extrabold text-slate-700 mr-1">Your Decision:</span>
                    {(['approve', 'hold', 'reject'] as const).map((dec) => {
                      const meta = decisionMeta(dec);
                      const isSelected = selectedDecision === dec;
                      const Icon =
                        dec === 'approve'
                          ? CheckCircle2
                          : dec === 'hold'
                          ? PauseCircle
                          : XCircle;
                      return (
                        <button
                          key={dec}
                          type="button"
                          onClick={() =>
                            setDraftDecisions((prev) => ({ ...prev, [cand.candidate_id]: dec }))
                          }
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 transition cursor-pointer ${
                            isSelected ? meta.activeClass : `${meta.className} hover:opacity-90`
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          {meta.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      placeholder="Optional feedback note for the recruiter..."
                      value={draftComments[cand.candidate_id] || ''}
                      onChange={(e) =>
                        setDraftComments((prev) => ({
                          ...prev,
                          [cand.candidate_id]: e.target.value,
                        }))
                      }
                      className="flex-1 px-3.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      disabled={savingId === cand.candidate_id}
                      onClick={() => void handleSaveFeedback(cand.candidate_id)}
                      className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold cursor-pointer shrink-0"
                    >
                      {savingId === cand.candidate_id ? 'Saving...' : 'Submit Feedback'}
                    </button>
                  </div>

                  {errorNotice[cand.candidate_id] && (
                    <p className="text-xs font-medium text-rose-600">{errorNotice[cand.candidate_id]}</p>
                  )}
                  {savedNotice[cand.candidate_id] && (
                    <p className="text-xs font-semibold text-emerald-700">
                      ✓ {savedNotice[cand.candidate_id]}
                    </p>
                  )}

                  {cand.feedback.length > 0 && (
                    <div className="pt-2 space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                        <MessageSquare className="w-3 h-3" /> Panel Feedback ({cand.feedback.length})
                      </span>
                      {cand.feedback.map((item) => {
                        const meta = decisionMeta(item.decision);
                        return (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-xl px-3 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-bold text-slate-800">{item.reviewer_name}</span>
                              {item.comment && (
                                <span className="text-slate-600"> — {item.comment}</span>
                              )}
                            </div>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${meta.className}`}
                            >
                              {meta.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </article>
            );
          })
        )}
      </main>
    </div>
  );
}

export default function PublicReviewPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <ReviewContent />
    </Suspense>
  );
}
