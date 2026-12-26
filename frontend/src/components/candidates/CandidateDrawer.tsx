'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { 
  X, Sparkles, Star, Briefcase, GraduationCap, MapPin, 
  Mail, Phone, ExternalLink, Award, CheckCircle2, XCircle, 
  Send, Calendar, AlertTriangle, FileText, MessageSquare, History, ShieldAlert, ShieldCheck,
  ChevronLeft, ChevronRight, Copy, Check
} from 'lucide-react';
import { useRecruitment, Candidate, type InterviewPrepKit, type RubricWeights } from '@/context/RecruitmentContext';
import { useToast } from '@/context/ToastContext';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import Link from 'next/link';
import { getStageMeta, PIPELINE_STAGE_LIST } from './stageMeta';
import RejectionReasonModal from './RejectionReasonModal';
import PrepKitModal from '@/components/interviews/PrepKitModal';
import { fetchWithAuth } from '@/lib/apiClient';

interface CandidateDrawerProps {
  candidate?: Candidate | null;
  onClose?: () => void;
}

export default function CandidateDrawer({ candidate: propCandidate, onClose: propOnClose }: CandidateDrawerProps) {
  const { 
    candidates,
    inspectedCandidate, 
    setInspectedCandidate, 
    activeSessionId,
    evalNotes, 
    saveEvalNotes, 
    candidateStatuses, 
    handleSetStatus,
    handleAddNote,
    refreshCredits,
    maskName, 
    maskEmail, 
    maskPhone,
    isBlindHiring 
  } = useRecruitment();
  const toast = useToast();

  const [newNoteText, setNewNoteText] = useState('');
  const [copiedBrief, setCopiedBrief] = useState(false);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [selectedEvidenceSkill, setSelectedEvidenceSkill] = useState<string | null>(null);
  const [prepKitState, setPrepKitState] = useState<{
    isOpen: boolean;
    kit: InterviewPrepKit | null;
    isLoading: boolean;
  }>({ isOpen: false, kit: null, isLoading: false });

  const activeCandidate = propCandidate !== undefined ? propCandidate : inspectedCandidate;
  const handleClose = propOnClose || (() => setInspectedCandidate(null));
  const drawerRef = useRef<HTMLDivElement>(null);

  useFocusTrap(drawerRef, {
    isActive: !!activeCandidate,
    onEscape: handleClose,
    autoFocus: true,
  });

  // Only show the stepper when using global context inspection (not a fixed prop preview).
  const canStep = propCandidate === undefined && candidates.length > 1 && !!activeCandidate;
  const currentIndex = canStep
    ? candidates.findIndex((c) => c.candidate_id === activeCandidate.candidate_id)
    : -1;

  const stepCandidate = useCallback(
    (delta: -1 | 1) => {
      if (currentIndex === -1 || candidates.length < 2) return;
      const nextIndex = (currentIndex + delta + candidates.length) % candidates.length;
      const next = candidates[nextIndex];
      if (!next) return;
      setSelectedEvidenceSkill(null);
      setNoteError(null);
      setShowRejectModal(false);
      setInspectedCandidate(next);
    },
    [candidates, currentIndex, setInspectedCandidate],
  );

  useEffect(() => {
    if (!canStep || currentIndex === -1 || showRejectModal || prepKitState.isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'ArrowRight' || event.key === 'j') {
        event.preventDefault();
        stepCandidate(1);
      } else if (event.key === 'ArrowLeft' || event.key === 'k') {
        event.preventDefault();
        stepCandidate(-1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canStep, currentIndex, prepKitState.isOpen, showRejectModal, stepCandidate]);

  if (!activeCandidate) return null;

  const candidateId = activeCandidate.candidate_id;
  const displayName = maskName(activeCandidate.name, candidateId);
  const displayEmail = maskEmail(activeCandidate.email, candidateId);
  const displayPhone = maskPhone(activeCandidate.phone);
  const currentStatus = candidateStatuses[candidateId] ?? activeCandidate.status ?? 'new';
  const stageMeta = getStageMeta(currentStatus);
  const notesData = evalNotes[candidateId] || { tech: 0, comm: 0, notes: '' };
  const recruiterNotes = activeCandidate.recruiter_notes ?? [];
  const stageHistory = activeCandidate.stage_history ?? [];
  const breakdown = activeCandidate.score_breakdown ?? null;
  const knockoutEval = activeCandidate.knockout_evaluation ?? null;
  const skillEvidence = activeCandidate.skill_evidence ?? [];
  const evidenceWeights: RubricWeights = breakdown?.weights ?? {
    technical: 35,
    experience: 25,
    architecture: 15,
    leadership: 15,
    education: 10,
  };
  const evidenceBySkill = new Map<string, typeof skillEvidence>();
  for (const snippet of skillEvidence) {
    const key = snippet.skill.toLowerCase();
    const list = evidenceBySkill.get(key) ?? [];
    list.push(snippet);
    evidenceBySkill.set(key, list);
  }
  const activeEvidence = selectedEvidenceSkill
    ? (evidenceBySkill.get(selectedEvidenceSkill.toLowerCase()) ?? [])
    : [];

  const renderHighlightedExcerpt = (excerpt: string, term: string) => {
    if (!term) return excerpt;
    const idx = excerpt.toLowerCase().indexOf(term.toLowerCase());
    if (idx === -1) return excerpt;
    return (
      <>
        {excerpt.slice(0, idx)}
        <mark className="bg-amber-200/80 text-slate-900 rounded px-0.5 font-semibold">
          {excerpt.slice(idx, idx + term.length)}
        </mark>
        {excerpt.slice(idx + term.length)}
      </>
    );
  };

  const handleSubmitRecruiterNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNoteText.trim() || isSavingNote) return;
    setIsSavingNote(true);
    setNoteError(null);
    try {
      await handleAddNote(candidateId, newNoteText);
      setNewNoteText('');
    } catch (err: any) {
      setNoteError(err?.message || 'Could not save note.');
    } finally {
      setIsSavingNote(false);
    }
  };

  const handleRatingChange = (field: 'tech' | 'comm', rating: number) => {
    saveEvalNotes(candidateId, {
      ...notesData,
      [field]: rating
    });
  };

  const handleNotesChange = (text: string) => {
    saveEvalNotes(candidateId, {
      ...notesData,
      notes: text
    });
  };

  const handleGenerateDrawerPrepKit = async () => {
    setPrepKitState({ isOpen: true, kit: null, isLoading: true });
    try {
      const res = await fetchWithAuth('/api/interviews/prep-kit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidate_id: candidateId,
          session_id: activeSessionId || undefined,
          round_title: 'Technical Interview',
          duration_minutes: 45,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg =
          typeof data.detail === 'string'
            ? data.detail
            : data.detail?.message || `HTTP ${res.status}`;
        throw new Error(msg);
      }
      setPrepKitState({ isOpen: true, kit: data.prep_kit, isLoading: false });
      void refreshCredits();
    } catch (err) {
      setPrepKitState({ isOpen: false, kit: null, isLoading: false });
      toast.error(err instanceof Error ? err.message : 'Could not generate interview prep kit.');
    }
  };

  const handleCopyBrief = async () => {
    const score = typeof activeCandidate.match_score === 'number' ? `${Math.round(activeCandidate.match_score)}%` : 'N/A';
    const matched = (activeCandidate.matched_skills ?? []).join(', ') || 'None';
    const gaps = (activeCandidate.gaps ?? []).join(', ') || 'None';
    const gate = knockoutEval ? (knockoutEval.status === 'passed' ? 'Passed' : `Flagged (${knockoutEval.failed_reasons.join('; ')})`) : 'Not evaluated';
    const latestNote = recruiterNotes.length > 0 ? recruiterNotes[recruiterNotes.length - 1]?.content : null;

    const lines = [
      `${displayName} — ${activeCandidate.headline || 'Candidate Profile'}`,
      `Stage: ${stageMeta.label} | Match Score: ${score} | Experience: ${activeCandidate.experience_years ?? 0} yrs`,
      ...(isBlindHiring ? [] : [`Contact: ${displayEmail || 'N/A'}${displayPhone ? ` • ${displayPhone}` : ''}`]),
      `Knockout Gate: ${gate}`,
      `Matched Skills: ${matched}`,
      `Gaps: ${gaps}`,
      ...(latestNote ? [`Latest Note: ${latestNote}`] : []),
    ];

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedBrief(true);
      toast.success(isBlindHiring ? 'Redacted candidate brief copied.' : 'Candidate brief copied to clipboard.');
      setTimeout(() => setCopiedBrief(false), 2000);
    } catch {
      toast.error('Clipboard is unavailable in this browser.');
    }
  };

  return (
    <div 
      className="fixed inset-0 z-50 overflow-hidden bg-slate-900/60 backdrop-blur-sm flex justify-end animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="candidate-drawer-title"
      aria-describedby="candidate-drawer-headline"
      onClick={handleClose}
    >
      <div 
        ref={drawerRef}
        tabIndex={-1}
        className="w-full max-w-2xl bg-white h-full shadow-2xl flex flex-col border-l border-slate-200 animate-in slide-in-from-right duration-300 outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="px-6 py-5 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 to-indigo-700 text-white font-black text-base flex items-center justify-center shadow-sm shrink-0">
              {displayName.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 id="candidate-drawer-title" className="font-extrabold text-lg text-slate-900 truncate">{displayName}</h3>
                <span className={`text-[10px] uppercase font-black px-2 py-0.5 rounded-full border shrink-0 ${stageMeta.badgeClass}`}>
                  {stageMeta.label}
                </span>
              </div>
              <p id="candidate-drawer-headline" className="text-xs text-slate-500 font-medium truncate">
                {activeCandidate.headline || 'Candidate Profile Evaluation'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {canStep && currentIndex !== -1 && (
              <div className="hidden sm:flex items-center gap-1 mr-1 bg-white border border-slate-200 rounded-xl px-1 py-0.5">
                <button
                  type="button"
                  onClick={() => stepCandidate(-1)}
                  className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition cursor-pointer"
                  title="Previous candidate (← or K)"
                  aria-label="Previous candidate"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-[11px] font-mono font-bold text-slate-500 tabular-nums px-1">
                  {currentIndex + 1} / {candidates.length}
                </span>
                <button
                  type="button"
                  onClick={() => stepCandidate(1)}
                  className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition cursor-pointer"
                  title="Next candidate (→ or J)"
                  aria-label="Next candidate"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => void handleCopyBrief()}
              className="p-2 text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 border border-slate-200 bg-white rounded-xl transition shrink-0 cursor-pointer"
              title={isBlindHiring ? 'Copy redacted candidate brief' : 'Copy candidate brief for Slack/email'}
              aria-label="Copy candidate brief"
            >
              {copiedBrief ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            </button>
            <button 
              onClick={handleClose}
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-xl transition shrink-0 cursor-pointer"
              aria-label="Close candidate drawer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 text-slate-700 custom-scrollbar">
          {/* Quick Metrics Bar */}
          <div className="grid grid-cols-3 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-2xl text-center">
            <div>
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">Fit Score</span>
              <span className="text-lg font-black text-indigo-600">
                {(activeCandidate.match_score || 0).toFixed(0)}%
              </span>
            </div>
            <div>
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">Experience</span>
              <span className="text-lg font-black text-slate-800">
                {activeCandidate.experience_years ? `${activeCandidate.experience_years.toFixed(1)} yrs` : 'N/A'}
              </span>
            </div>
            <div>
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">Location</span>
              <span className="text-xs font-bold text-slate-800 flex items-center justify-center gap-1 mt-1 truncate">
                <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                {activeCandidate.location || 'Remote / Unspecified'}
              </span>
            </div>
          </div>

          {/* 5-Pillar Score Breakdown & Knockout Gate Status */}
          {(breakdown || knockoutEval) && (
            <div className="space-y-3">
              {knockoutEval && knockoutEval.checks.length > 0 && (
                <div
                  className={`p-4 rounded-2xl border space-y-2.5 ${
                    knockoutEval.passed
                      ? 'bg-emerald-50/60 border-emerald-200'
                      : 'bg-amber-50/80 border-amber-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5 ${
                        knockoutEval.passed ? 'text-emerald-800' : 'text-amber-800'
                      }`}
                    >
                      {knockoutEval.passed ? (
                        <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                      )}
                      {knockoutEval.passed
                        ? 'All Knockout Gates Passed'
                        : 'Flagged for Human Review'}
                    </span>
                    {!knockoutEval.passed && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/80 text-amber-800 border border-amber-300">
                        Not Auto-Rejected
                      </span>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {knockoutEval.checks.map((check, idx) => (
                      <div
                        key={`${check.rule}-${idx}`}
                        className="flex items-start gap-2 text-xs bg-white/80 px-3 py-1.5 rounded-xl border border-slate-200/70"
                      >
                        <span
                          className={`font-black shrink-0 ${
                            check.passed ? 'text-emerald-600' : 'text-amber-600'
                          }`}
                        >
                          {check.passed ? '✓' : '⚠'}
                        </span>
                        <div className="min-w-0">
                          <span className="font-bold text-slate-800">{check.label}: </span>
                          <span className="text-slate-600">{check.detail}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {breakdown && (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                      Weighted 5-Pillar Breakdown
                    </h4>
                    {activeCandidate.rubric_version && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-indigo-200 text-indigo-700">
                        Rubric v{activeCandidate.rubric_version}
                      </span>
                    )}
                  </div>
                  <div className="space-y-2">
                    {[
                      { label: 'Technical Stack', score: breakdown.technical_score, max: evidenceWeights.technical, color: 'bg-indigo-600' },
                      { label: 'Experience Fit', score: breakdown.experience_score, max: evidenceWeights.experience, color: 'bg-purple-600' },
                      { label: 'Architecture', score: breakdown.architecture_score, max: evidenceWeights.architecture, color: 'bg-cyan-600' },
                      { label: 'Leadership & Comms', score: breakdown.leadership_score, max: evidenceWeights.leadership, color: 'bg-emerald-600' },
                      { label: 'Education & Creds', score: breakdown.education_score, max: evidenceWeights.education, color: 'bg-amber-500' },
                    ].map((row) => {
                      const pct = row.max > 0 ? Math.min(100, Math.round((row.score / row.max) * 100)) : 0;
                      return (
                        <div key={row.label} className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-semibold text-slate-700">{row.label}</span>
                            <span className="font-mono font-bold text-slate-900">
                              {row.score} / {row.max} pts
                            </span>
                          </div>
                          <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              style={{ width: `${pct}%` }}
                              className={`h-full ${row.color} rounded-full transition-all`}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Contact Details (With PII Masking) */}
          <div className="p-4 bg-white border border-slate-200 rounded-2xl space-y-2">
            <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider">Candidate Contact Information</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
              <div className="flex items-center gap-2 text-slate-700">
                <Mail className="w-4 h-4 text-indigo-500 shrink-0" />
                <span className="truncate">{displayEmail}</span>
              </div>
              <div className="flex items-center gap-2 text-slate-700">
                <Phone className="w-4 h-4 text-indigo-500 shrink-0" />
                <span className="truncate">{displayPhone}</span>
              </div>
            </div>
            {isBlindHiring && (
              <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-2 font-medium flex items-center gap-1.5 mt-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                Blind Hiring is active: Personally identifiable information (PII) is securely masked.
              </p>
            )}
          </div>

          {/* Recruiter Evaluation Rubric & Feedback */}
          <div className="p-4 bg-indigo-50/40 border border-indigo-100 rounded-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-extrabold text-xs uppercase tracking-wider text-indigo-900 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-indigo-600" /> Recruiter Evaluation Rubric & Rating
              </h4>
              <span className="text-[10px] text-indigo-500 font-medium">Auto-saved</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Technical Architecture Fit */}
              <div className="bg-white p-3 rounded-xl border border-indigo-100 space-y-1.5">
                <label className="text-xs font-bold text-slate-700 block">
                  Technical Architecture Fit (1-5 ⭐):
                </label>
                <div className="flex gap-1" role="group" aria-label="Technical Architecture Fit rating">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => handleRatingChange('tech', star)}
                      className={`text-xl p-0.5 transition hover:scale-110 cursor-pointer ${
                        star <= (notesData.tech || 0) ? 'text-amber-400' : 'text-slate-200 hover:text-amber-200'
                      }`}
                      aria-label={`Rate technical architecture fit ${star} of 5 stars`}
                    >
                      ★
                    </button>
                  ))}
                </div>
              </div>

              {/* Communication & Cultural Fit */}
              <div className="bg-white p-3 rounded-xl border border-indigo-100 space-y-1.5">
                <label className="text-xs font-bold text-slate-700 block">
                  Communication & Team Fit (1-5 ⭐):
                </label>
                <div className="flex gap-1" role="group" aria-label="Communication and team fit rating">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => handleRatingChange('comm', star)}
                      className={`text-xl p-0.5 transition hover:scale-110 cursor-pointer ${
                        star <= (notesData.comm || 0) ? 'text-amber-400' : 'text-slate-200 hover:text-amber-200'
                      }`}
                      aria-label={`Rate communication fit ${star} of 5 stars`}
                    >
                      ★
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Recruiter Evaluation Notes */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 block">
                Interview Feedback & Evaluation Notes:
              </label>
              <textarea
                rows={3}
                placeholder="Log technical interview impressions, salary requirements, leadership signals, or next steps..."
                value={notesData.notes || ''}
                onChange={(e) => handleNotesChange(e.target.value)}
                className="w-full bg-white border border-indigo-200 rounded-xl p-3 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition"
              />
            </div>
          </div>

          {/* Competencies vs Identified Gaps */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Matched Skills */}
            <div className="p-4 border border-slate-200 rounded-2xl bg-white space-y-2.5">
              <span className="text-xs font-bold text-emerald-700 uppercase tracking-wider flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                Matched Competencies
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(activeCandidate.matched_skills || activeCandidate.skills || []).length > 0 ? (
                  (activeCandidate.matched_skills || activeCandidate.skills || []).map((skill, idx) => {
                    const hasEvidence = evidenceBySkill.has(skill.toLowerCase());
                    const isSelected = selectedEvidenceSkill?.toLowerCase() === skill.toLowerCase();
                    if (hasEvidence) {
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            setSelectedEvidenceSkill(isSelected ? null : skill)
                          }
                          title="Click to inspect verbatim resume evidence"
                          className={`text-xs px-2.5 py-1 rounded-lg border font-medium transition cursor-pointer ${
                            isSelected
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                              : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:border-emerald-400'
                          }`}
                        >
                          ✓ {skill} · cite
                        </button>
                      );
                    }
                    return (
                      <span
                        key={idx}
                        className="bg-emerald-50 text-emerald-700 text-xs px-2.5 py-1 rounded-lg border border-emerald-200 font-medium"
                      >
                        ✓ {skill}
                      </span>
                    );
                  })
                ) : (
                  <span className="text-xs text-slate-400 italic">No direct competency matches parsed</span>
                )}
              </div>
              {activeEvidence.length > 0 && (
                <div className="mt-2 p-3 rounded-xl bg-amber-50/60 border border-amber-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-800">
                      Resume Evidence for {selectedEvidenceSkill}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedEvidenceSkill(null)}
                      className="text-[10px] font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Hide
                    </button>
                  </div>
                  {activeEvidence.map((snippet, idx) => (
                    <blockquote
                      key={`${snippet.char_start}-${idx}`}
                      className="text-[11px] text-slate-700 leading-relaxed bg-white border border-amber-200/80 rounded-lg px-2.5 py-2 italic"
                    >
                      &ldquo;{renderHighlightedExcerpt(snippet.excerpt, snippet.matched_term)}&rdquo;
                    </blockquote>
                  ))}
                </div>
              )}
            </div>

            {/* Skill Gaps */}
            <div className="p-4 border border-slate-200 rounded-2xl bg-white space-y-2.5">
              <span className="text-xs font-bold text-rose-600 uppercase tracking-wider flex items-center gap-1.5">
                <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                Identified Skill Gaps
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(activeCandidate.gaps && activeCandidate.gaps.length > 0) ? (
                  activeCandidate.gaps.map((gap, idx) => (
                    <span 
                      key={idx} 
                      className="bg-rose-50 text-rose-700 text-xs px-2.5 py-1 rounded-lg border border-rose-200 font-medium"
                    >
                      ⚠ {gap}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-emerald-600 italic">✓ No identified competency gaps</span>
                )}
              </div>
            </div>
          </div>

          {/* Red Flags + Consent — parity with mobile */}
          <div className="grid grid-cols-1 gap-3">
            {activeCandidate.red_flags && activeCandidate.red_flags.length > 0 ? (
              <div className="p-4 border border-rose-200 rounded-2xl bg-rose-50/60 space-y-2">
                <span className="text-xs font-bold text-rose-700 uppercase tracking-wider flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  Red Flags & Risk Signals
                </span>
                {activeCandidate.red_flags.map((flag, idx) => (
                  <div key={idx} className="flex items-start gap-2 bg-white border border-rose-200 px-3 py-2 rounded-xl">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                    <span className="text-xs text-rose-800 font-medium leading-relaxed">{flag}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-4 py-2.5 border border-emerald-200 rounded-xl bg-emerald-50/60 text-xs text-emerald-700 font-medium">
                ✓ No red flags detected
              </div>
            )}
            {(activeCandidate as any).consent_version && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border border-blue-200 rounded-xl bg-blue-50/60 text-xs text-blue-700 font-bold">
                <span className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-blue-600" />
                  Consent Verified — v{(activeCandidate as any).consent_version}
                </span>
                {activeCandidate.source === 'public_portal' && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-blue-200 text-blue-800">
                    Public Portal
                  </span>
                )}
              </div>
            )}
            {activeCandidate.scorecard_calibration && activeCandidate.scorecard_calibration.count > 0 && (
              <div
                className={`p-4 border rounded-2xl space-y-2.5 ${
                  activeCandidate.scorecard_calibration.disagreement_detected
                    ? 'border-amber-300 bg-amber-50/70'
                    : 'border-emerald-200 bg-emerald-50/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                    {activeCandidate.scorecard_calibration.disagreement_detected && (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    )}
                    Interview Panel: {activeCandidate.scorecard_calibration.consensus_label}
                  </span>
                  <span className="text-xs font-mono font-black text-indigo-700 bg-white border border-indigo-200 px-2 py-0.5 rounded-full">
                    {activeCandidate.scorecard_calibration.avg_overall} / 5 ({activeCandidate.scorecard_calibration.count})
                  </span>
                </div>
                {activeCandidate.scorecard_calibration.disagreement_detected && (
                  <ul className="text-[11px] text-amber-900 list-disc pl-4 space-y-0.5">
                    {activeCandidate.scorecard_calibration.disagreement_reasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-center text-[10px]">
                  {[
                    { label: 'Tech', v: activeCandidate.scorecard_calibration.avg_by_competency.technical_depth },
                    { label: 'PS', v: activeCandidate.scorecard_calibration.avg_by_competency.problem_solving },
                    { label: 'Arch', v: activeCandidate.scorecard_calibration.avg_by_competency.architecture },
                    { label: 'Comm', v: activeCandidate.scorecard_calibration.avg_by_competency.communication },
                    { label: 'Culture', v: activeCandidate.scorecard_calibration.avg_by_competency.culture_collaboration },
                  ].map((item) => (
                    <div key={item.label} className="bg-white/90 rounded-lg border border-slate-200/80 py-1.5">
                      <span className="text-slate-500 font-bold block">{item.label}</span>
                      <span className="font-mono font-black text-slate-900">{item.v}/5</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {activeCandidate.hm_feedback && activeCandidate.hm_feedback.length > 0 && (
              <div className="p-4 border border-indigo-200 rounded-2xl bg-indigo-50/40 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-indigo-900">
                    Hiring Manager Feedback ({activeCandidate.hm_feedback.length})
                  </span>
                  <span className="text-[10px] font-bold text-indigo-700 bg-white border border-indigo-200 px-2 py-0.5 rounded-full">
                    Advisory Only
                  </span>
                </div>
                <div className="space-y-2">
                  {activeCandidate.hm_feedback.map((fb) => (
                    <div
                      key={fb.id}
                      className="bg-white border border-indigo-100 rounded-xl p-2.5 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-800 truncate">
                          {fb.reviewer_name}{' '}
                          <span className="text-slate-400 font-normal">· {fb.link_label}</span>
                        </span>
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border shrink-0 ${
                            fb.decision === 'approve'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : fb.decision === 'hold'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-rose-50 text-rose-700 border-rose-200'
                          }`}
                        >
                          {fb.decision}
                        </span>
                      </div>
                      {fb.comment && <p className="text-slate-600">{fb.comment}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {activeCandidate.screening_answers && activeCandidate.screening_answers.length > 0 && (
              <div className="p-4 border border-slate-200 rounded-2xl bg-slate-50/70 space-y-2.5">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-600 block">
                  Applicant Screening Responses
                </span>
                <div className="space-y-2">
                  {activeCandidate.screening_answers.map((item) => (
                    <div
                      key={item.question_id}
                      className="bg-white border border-slate-200/80 rounded-xl p-2.5 text-xs space-y-0.5"
                    >
                      <p className="font-bold text-slate-700">{item.prompt}</p>
                      <p className="text-slate-600">{item.answer}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Pipeline Stage Selector */}
          <div className="border border-slate-200 rounded-2xl p-4 bg-white space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                Pipeline Stage
              </span>
              {currentStatus === 'rejected' && activeCandidate.rejection_reason && (
                <span className="text-[11px] font-medium text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-lg truncate max-w-xs">
                  Reason: {activeCandidate.rejection_reason}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PIPELINE_STAGE_LIST.map((stage) => {
                const isActive = currentStatus === stage.id;
                return (
                  <button
                    key={stage.id}
                    type="button"
                    onClick={() => {
                      if (stage.id === 'rejected') {
                        setShowRejectModal(true);
                      } else {
                        void handleSetStatus(candidateId, displayName, stage.id, { force: true });
                      }
                    }}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer flex items-center gap-1.5 ${
                      isActive
                        ? `${stage.badgeClass} ring-2 ring-indigo-500/20`
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${stage.dotClass}`} />
                    {stage.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Recruiter Notes & Stage History */}
          <div className="border border-slate-200 rounded-2xl p-4 bg-white space-y-3">
            <span className="text-xs font-bold text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
              <MessageSquare className="w-4 h-4 text-indigo-600" />
              Recruiter Notes ({recruiterNotes.length})
            </span>

            <form onSubmit={handleSubmitRecruiterNote} className="space-y-2">
              <textarea
                rows={2}
                value={newNoteText}
                onChange={(e) => setNewNoteText(e.target.value)}
                placeholder="Add structured interview feedback, follow-up items, or hiring manager notes..."
                className="w-full px-3 py-2 text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-500 resize-none"
              />
              <div className="flex items-center justify-between gap-2">
                {noteError ? (
                  <span className="text-[11px] text-rose-600 font-medium">{noteError}</span>
                ) : (
                  <span className="text-[11px] text-slate-400">Saved to candidate record</span>
                )}
                <button
                  type="submit"
                  disabled={!newNoteText.trim() || isSavingNote}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer"
                >
                  {isSavingNote ? 'Saving...' : 'Add Note'}
                </button>
              </div>
            </form>

            {recruiterNotes.length > 0 && (
              <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar pt-1">
                {[...recruiterNotes].reverse().map((note) => (
                  <div
                    key={note.id}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1"
                  >
                    <p className="text-xs text-slate-800 leading-relaxed whitespace-pre-wrap">
                      {note.content}
                    </p>
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span className="font-semibold text-slate-500">{note.author}</span>
                      <span>{new Date(note.created_at).toLocaleString()}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {stageHistory.length > 0 && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-slate-400" />
                  Stage History
                </span>
                <div className="space-y-1.5 max-h-36 overflow-y-auto custom-scrollbar">
                  {[...stageHistory].reverse().map((entry, idx) => (
                    <div
                      key={`${entry.at}-${idx}`}
                      className="flex items-center justify-between gap-2 text-[11px] text-slate-600 bg-slate-50/70 px-2.5 py-1.5 rounded-lg"
                    >
                      <span className="truncate">
                        <span className="font-semibold">{getStageMeta(entry.from).shortLabel}</span>
                        {' → '}
                        <span className="font-bold text-slate-900">{getStageMeta(entry.to).shortLabel}</span>
                        {entry.reason ? ` (${entry.reason})` : ''}
                      </span>
                      <span className="text-[10px] text-slate-400 shrink-0">
                        {new Date(entry.at).toLocaleDateString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Work Experience / Resume Snippet */}
          {activeCandidate.raw_text && (
            <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/70 space-y-2">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-slate-500" />
                Extracted Resume Transcript
              </span>
              <p className="text-xs text-slate-700 font-mono leading-relaxed whitespace-pre-wrap max-h-56 overflow-y-auto bg-white p-3 rounded-xl border border-slate-200 custom-scrollbar select-text">
                {activeCandidate.raw_text}
              </p>
            </div>
          )}
        </div>

        {/* Drawer Action Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/90 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <button
              onClick={() => handleSetStatus(candidateId, displayName, 'shortlisted')}
              className={`text-xs px-3 py-2 rounded-xl font-bold transition flex items-center gap-1.5 ${
                currentStatus === 'shortlisted'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-white border border-emerald-300 text-emerald-700 hover:bg-emerald-50'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> Shortlist
            </button>
            <button
              onClick={() => handleSetStatus(candidateId, displayName, 'offered')}
              className={`text-xs px-3 py-2 rounded-xl font-bold transition flex items-center gap-1.5 ${
                currentStatus === 'offered'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white border border-indigo-300 text-indigo-700 hover:bg-indigo-50'
              }`}
            >
              <Award className="w-3.5 h-3.5" /> Offer
            </button>
            <button
              onClick={() => setShowRejectModal(true)}
              className={`text-xs px-3 py-2 rounded-xl font-bold transition flex items-center gap-1.5 cursor-pointer ${
                currentStatus === 'rejected'
                  ? 'bg-rose-600 text-white shadow-sm'
                  : 'bg-white border border-rose-300 text-rose-700 hover:bg-rose-50'
              }`}
            >
              <XCircle className="w-3.5 h-3.5" /> Reject
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleGenerateDrawerPrepKit}
              className="text-xs px-3 py-2 bg-purple-50 border border-purple-200 text-purple-700 font-bold rounded-xl hover:bg-purple-100 transition flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> Prep Kit
            </button>
            <Link
              href={`/dashboard/interviews?candidateId=${encodeURIComponent(candidateId)}`}
              onClick={handleClose}
              className="text-xs px-3 py-2 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl hover:bg-slate-100 transition flex items-center gap-1.5"
            >
              <Calendar className="w-3.5 h-3.5 text-indigo-600" /> Schedule
            </Link>
            <Link
              href="/dashboard/outreach"
              onClick={handleClose}
              className="text-xs px-3 py-2 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 transition flex items-center gap-1.5 shadow-sm"
            >
              <Send className="w-3.5 h-3.5" /> Reach Out
            </Link>
          </div>
        </div>
      </div>
      <RejectionReasonModal
        isOpen={showRejectModal}
        targetLabel={displayName}
        onCancel={() => setShowRejectModal(false)}
        onConfirm={(reason) => {
          setShowRejectModal(false);
          void handleSetStatus(candidateId, displayName, 'rejected', {
            force: true,
            ...(reason ? { reason } : {}),
          });
        }}
      />
      <PrepKitModal
        isOpen={prepKitState.isOpen}
        candidateLabel={displayName}
        prepKit={prepKitState.kit}
        isLoading={prepKitState.isLoading}
        onClose={() => setPrepKitState((prev) => ({ ...prev, isOpen: false }))}
        onRegenerate={handleGenerateDrawerPrepKit}
      />
    </div>
  );
}
