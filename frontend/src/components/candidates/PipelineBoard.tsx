'use client';

import React, { useState } from 'react';
import {
  MessageSquare,
  AlertTriangle,
  GripVertical,
  ChevronRight,
  Check,
  ShieldAlert,
} from 'lucide-react';
import type { Candidate, CandidateStatus } from '@/context/RecruitmentContext';
import { KANBAN_STAGES, PIPELINE_STAGE_LIST } from './stageMeta';

interface PipelineBoardProps {
  candidates: Candidate[];
  candidateStatuses: Record<string, CandidateStatus>;
  selectedIds: Set<string>;
  onToggleSelect: (candidateId: string) => void;
  onInspect: (candidate: Candidate) => void;
  onMoveStage: (candidate: Candidate, targetStage: CandidateStatus) => void;
  maskName: (name: string, candidateId?: string) => string;
}

export default function PipelineBoard({
  candidates,
  candidateStatuses,
  selectedIds,
  onToggleSelect,
  onInspect,
  onMoveStage,
  maskName,
}: PipelineBoardProps) {
  const [draggedCandidateId, setDraggedCandidateId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<CandidateStatus | null>(null);

  const getStage = (cand: Candidate): CandidateStatus => {
    const raw = candidateStatuses[cand.candidate_id] ?? cand.status ?? 'new';
    return raw;
  };

  const handleDropOnStage = (stageId: CandidateStatus) => {
    if (!draggedCandidateId) return;
    const cand = candidates.find((c) => c.candidate_id === draggedCandidateId);
    setDraggedCandidateId(null);
    setDragOverStage(null);
    if (!cand || getStage(cand) === stageId) return;
    onMoveStage(cand, stageId);
  };

  return (
    <div className="overflow-x-auto pb-3 custom-scrollbar">
      <div className="grid grid-flow-col auto-cols-[minmax(265px,1fr)] gap-4 min-w-max">
        {KANBAN_STAGES.map((stage) => {
          const columnCandidates = candidates.filter((c) => {
            const current = getStage(c);
            return stage.id === 'new'
              ? current === 'new' || current === 'withdrawn'
              : current === stage.id;
          });
          const isDropTarget = dragOverStage === stage.id;

          return (
            <div
              key={stage.id}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragOverStage !== stage.id) setDragOverStage(stage.id);
              }}
              onDragLeave={() => {
                if (dragOverStage === stage.id) setDragOverStage(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDropOnStage(stage.id);
              }}
              className={`rounded-2xl border p-3 flex flex-col gap-3 min-h-[420px] max-h-[70vh] transition-colors ${
                isDropTarget
                  ? 'border-indigo-400 bg-indigo-50/40 ring-2 ring-indigo-200'
                  : `${stage.columnBorderClass} ${stage.columnBgClass}`
              }`}
            >
              {/* Column Header */}
              <div className="flex items-center justify-between px-1 py-0.5 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${stage.dotClass}`} />
                  <h3 className="text-xs font-extrabold text-slate-800 truncate">
                    {stage.label}
                  </h3>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-white border border-slate-200/80 text-slate-600 shrink-0">
                  {columnCandidates.length}
                </span>
              </div>

              {/* Column Cards */}
              <div className="flex-1 overflow-y-auto space-y-2.5 pr-0.5 custom-scrollbar">
                {columnCandidates.length === 0 ? (
                  <div className="h-28 rounded-xl border border-dashed border-slate-300/80 flex items-center justify-center text-[11px] text-slate-400 text-center px-3">
                    Drag candidates here or use the stage menu
                  </div>
                ) : (
                  columnCandidates.map((cand) => {
                    const displayName = maskName(cand.name, cand.candidate_id);
                    const score = Math.round(cand.match_score || 0);
                    const isSelected = selectedIds.has(cand.candidate_id);
                    const currentStage = getStage(cand);
                    const notesCount = cand.recruiter_notes?.length ?? 0;

                    return (
                      <div
                        key={cand.candidate_id}
                        draggable
                        onDragStart={() => setDraggedCandidateId(cand.candidate_id)}
                        onDragEnd={() => {
                          setDraggedCandidateId(null);
                          setDragOverStage(null);
                        }}
                        className={`bg-white rounded-xl border p-3 shadow-xs transition group ${
                          draggedCandidateId === cand.candidate_id
                            ? 'opacity-50 border-indigo-400'
                            : isSelected
                            ? 'border-indigo-500 ring-1 ring-indigo-200'
                            : 'border-slate-200/90 hover:border-indigo-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2 min-w-0">
                            <button
                              type="button"
                              onClick={() => onToggleSelect(cand.candidate_id)}
                              aria-label={`Select ${displayName}`}
                              className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition cursor-pointer ${
                                isSelected
                                  ? 'bg-indigo-600 border-indigo-600 text-white'
                                  : 'border-slate-300 bg-white hover:border-indigo-400'
                              }`}
                            >
                              {isSelected && <Check className="w-3 h-3" />}
                            </button>
                            <div
                              onClick={() => onInspect(cand)}
                              className="min-w-0 cursor-pointer"
                            >
                              <p className="text-xs font-bold text-slate-900 truncate group-hover:text-indigo-600 transition">
                                {displayName}
                              </p>
                              <p className="text-[11px] text-slate-400 truncate">
                                {cand.headline || 'Candidate Profile'}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <span
                              className={`text-xs font-black px-1.5 py-0.5 rounded-md ${
                                score >= 80
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : score >= 60
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {score}%
                            </span>
                            <GripVertical className="w-3.5 h-3.5 text-slate-300 cursor-grab" />
                          </div>
                        </div>

                        {/* Top Skills & Portal Source / HM Consensus */}
                        {(cand.source === 'public_portal' || (cand.hm_feedback?.length ?? 0) > 0) && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {cand.source === 'public_portal' && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[9px] font-bold uppercase tracking-wide">
                                Portal
                              </span>
                            )}
                            {cand.hm_feedback && cand.hm_feedback.length > 0 && (() => {
                              const approve = cand.hm_feedback.filter((f) => f.decision === 'approve').length;
                              const hold = cand.hm_feedback.filter((f) => f.decision === 'hold').length;
                              const reject = cand.hm_feedback.filter((f) => f.decision === 'reject').length;
                              return (
                                <span
                                  title={`HM Feedback: ${approve} Approve, ${hold} Hold, ${reject} Reject`}
                                  className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-700 text-[9px] font-bold"
                                >
                                  HM: {approve}✓ {hold > 0 ? `${hold}? ` : ''}{reject > 0 ? `${reject}×` : ''}
                                </span>
                              );
                            })()}
                          </div>
                        )}
                        {(cand.matched_skills || cand.skills || []).length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {(cand.matched_skills || cand.skills || []).slice(0, 3).map((s, idx) => (
                              <span
                                key={idx}
                                className="bg-slate-100 text-slate-600 text-[10px] px-1.5 py-0.5 rounded font-medium truncate max-w-[110px]"
                              >
                                {s}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Knockout gate / Rejection reason / Red flag */}
                        {cand.knockout_evaluation?.status === 'flagged' && (
                          <div
                            title={cand.knockout_evaluation.failed_reasons.join(' · ')}
                            className="mt-2 flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md truncate"
                          >
                            <ShieldAlert className="w-3 h-3 text-amber-600 shrink-0" />
                            <span className="truncate">Gate Flagged</span>
                          </div>
                        )}
                        {currentStage === 'rejected' && cand.rejection_reason && (
                          <p className="mt-2 text-[10px] text-rose-700 bg-rose-50 border border-rose-200/80 px-2 py-1 rounded-md truncate">
                            Reason: {cand.rejection_reason}
                          </p>
                        )}
                        {cand.red_flags && cand.red_flags.length > 0 && currentStage !== 'rejected' && (
                          <div className="mt-2 flex items-center gap-1 text-[10px] text-rose-700 bg-rose-50 px-2 py-0.5 rounded-md truncate">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span className="truncate">{cand.red_flags[0]}</span>
                          </div>
                        )}

                        {/* Footer: quick stage select + notes count + inspect */}
                        <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                          <select
                            aria-label={`Change stage for ${displayName}`}
                            value={currentStage}
                            onChange={(e) =>
                              onMoveStage(cand, e.target.value as CandidateStatus)
                            }
                            className="text-[11px] font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 focus:outline-none focus:border-indigo-500 max-w-[135px] cursor-pointer"
                          >
                            {PIPELINE_STAGE_LIST.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>

                          <div className="flex items-center gap-2 shrink-0">
                            {notesCount > 0 && (
                              <span
                                className="inline-flex items-center gap-0.5 text-[10px] font-bold text-slate-500"
                                title={`${notesCount} recruiter note(s)`}
                              >
                                <MessageSquare className="w-3 h-3" />
                                {notesCount}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => onInspect(cand)}
                              className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-0.5 cursor-pointer"
                            >
                              Open <ChevronRight className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
