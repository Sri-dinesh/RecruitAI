'use client';

import React, { useState } from 'react';
import {
  X,
  Sparkles,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Copy,
  Check,
  RefreshCw,
  Target,
} from 'lucide-react';
import type { InterviewPrepKit } from '@/context/RecruitmentContext';

interface PrepKitModalProps {
  isOpen: boolean;
  candidateLabel: string;
  prepKit: InterviewPrepKit | null;
  isLoading?: boolean;
  onClose: () => void;
  onRegenerate?: () => void;
}

const CATEGORY_STYLE: Record<string, { label: string; className: string }> = {
  technical: {
    label: 'Technical Depth',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  gap_probe: {
    label: 'Gap Probe',
    className: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  red_flag: {
    label: 'Risk Check',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  behavioral: {
    label: 'Behavioral',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
};

function prepKitToMarkdown(candidateLabel: string, kit: InterviewPrepKit): string {
  const lines: string[] = [
    `# Interview Prep Kit — ${candidateLabel}`,
    `**Round:** ${kit.round_title} (${kit.duration_minutes} min)`,
    '',
    `## Summary`,
    kit.summary,
    '',
    `## Focus Areas`,
    ...kit.focus_areas.map((a) => `- ${a}`),
    '',
    `## Suggested Time Allocation`,
    ...kit.time_allocation.map((p) => `- **${p.phase} (${p.minutes} min):** ${p.goal}`),
    '',
    `## Targeted Questions`,
  ];
  kit.questions.forEach((q, idx) => {
    lines.push(
      `### ${idx + 1}. [${q.category.toUpperCase()}] ${q.question}`,
      `- **Rationale:** ${q.rationale}`,
      `- **Strong signal:** ${q.strong_signal}`,
      `- **Weak signal:** ${q.weak_signal}`,
      '',
    );
  });
  return lines.join('\n');
}

export default function PrepKitModal({
  isOpen,
  candidateLabel,
  prepKit,
  isLoading = false,
  onClose,
  onRegenerate,
}: PrepKitModalProps) {
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const handleCopy = async () => {
    if (!prepKit) return;
    try {
      await navigator.clipboard.writeText(prepKitToMarkdown(candidateLabel, prepKit));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="prep-kit-modal-title"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] bg-white rounded-3xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-600 to-purple-600 text-white flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 id="prep-kit-modal-title" className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
                AI Interview Prep Kit — {candidateLabel}
              </h2>
              <p className="text-xs text-slate-500 truncate">
                {prepKit ? `${prepKit.round_title} · ${prepKit.duration_minutes} min` : 'Generating tailored interviewer guide...'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {prepKit && (
              <button
                type="button"
                onClick={handleCopy}
                className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy MD'}
              </button>
            )}
            {onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                disabled={isLoading}
                className="px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 text-xs font-bold text-indigo-700 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                Regenerate
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close interview prep kit"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-xl cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 custom-scrollbar">
          {isLoading && !prepKit ? (
            <div className="py-16 text-center space-y-3">
              <RefreshCw className="w-8 h-8 text-indigo-600 animate-spin mx-auto" />
              <p className="text-sm font-bold text-slate-800">Synthesizing targeted interview guide...</p>
              <p className="text-xs text-slate-400">Analyzing candidate rubric gaps, skills, and role requirements.</p>
            </div>
          ) : prepKit ? (
            <>
              <div className="p-4 rounded-2xl bg-indigo-50/60 border border-indigo-200/70 text-xs text-indigo-950 leading-relaxed">
                {prepKit.summary}
              </div>

              {/* Focus Areas + Time Plan */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-2.5">
                  <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
                    <Target className="w-3.5 h-3.5 text-indigo-600" />
                    Key Focus Areas
                  </h3>
                  <ul className="space-y-1.5">
                    {prepKit.focus_areas.map((area, idx) => (
                      <li key={idx} className="text-xs text-slate-700 flex items-start gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 mt-1.5 shrink-0" />
                        <span>{area}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-2.5">
                  <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-indigo-600" />
                    Suggested Time Plan
                  </h3>
                  <div className="space-y-1.5">
                    {prepKit.time_allocation.map((phase, idx) => (
                      <div key={idx} className="text-xs flex items-start justify-between gap-2">
                        <div>
                          <span className="font-bold text-slate-800">{phase.phase}</span>
                          <p className="text-[11px] text-slate-500">{phase.goal}</p>
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-bold text-[11px] shrink-0">
                          {phase.minutes}m
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Targeted Questions */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                  Targeted Interview Questions ({prepKit.questions.length})
                </h3>
                {prepKit.questions.map((item, idx) => {
                  const cat = CATEGORY_STYLE[item.category] ?? CATEGORY_STYLE.technical;
                  return (
                    <div
                      key={idx}
                      className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-xs sm:text-sm font-bold text-slate-900 leading-snug">
                          {idx + 1}. {item.question}
                        </p>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${cat.className}`}>
                          {cat.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        <span className="font-semibold text-slate-600">Why ask:</span> {item.rationale}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200/70 text-[11px] text-emerald-900 flex items-start gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                          <span>
                            <strong>Strong signal:</strong> {item.strong_signal}
                          </span>
                        </div>
                        <div className="p-2.5 rounded-xl bg-rose-50/70 border border-rose-200/70 text-[11px] text-rose-900 flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                          <span>
                            <strong>Weak signal:</strong> {item.weak_signal}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
