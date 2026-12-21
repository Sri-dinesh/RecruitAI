'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  X,
  Share2,
  Copy,
  Check,
  ShieldCheck,
  EyeOff,
  Trash2,
  Link2,
  Clock,
  Users,
  MessageSquare,
} from 'lucide-react';
import type { Candidate } from '@/context/RecruitmentContext';
import { fetchWithAuth } from '@/lib/apiClient';

interface ReviewLinkSummary {
  id: string;
  label: string;
  token_hint: string;
  candidate_ids: string[];
  candidate_count: number;
  feedback_count: number;
  blind_mode: boolean;
  show_scores: boolean;
  status: 'active' | 'expired' | 'revoked';
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

interface ShareShortlistModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeSessionId: string | null;
  candidates: Candidate[];
  initialSelectedIds: string[];
  maskName: (name: string, candidateId?: string) => string;
}

function extractDetail(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'detail' in data) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === 'string') return detail;
  }
  return fallback;
}

export default function ShareShortlistModal({
  isOpen,
  onClose,
  activeSessionId,
  candidates,
  initialSelectedIds,
  maskName,
}: ShareShortlistModalProps) {
  const [tab, setTab] = useState<'create' | 'manage'>('create');
  const [label, setLabel] = useState('Hiring Manager Shortlist');
  const [expiresHours, setExpiresHours] = useState(168);
  const [blindMode, setBlindMode] = useState(false);
  const [showScores, setShowScores] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelectedIds);
  const [links, setLinks] = useState<ReviewLinkSummary[]>([]);
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadLinks = useCallback(async () => {
    if (!activeSessionId) return;
    try {
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/review-links`);
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.links)) {
        setLinks(data.links as ReviewLinkSummary[]);
      }
    } catch {
      // non-fatal
    }
  }, [activeSessionId]);

  useEffect(() => {
    if (!isOpen || !activeSessionId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setSelectedIds(
        initialSelectedIds.length > 0
          ? initialSelectedIds
          : candidates
              .filter((c) => c.status === 'shortlisted')
              .map((c) => c.candidate_id),
      );
      setCreatedUrl(null);
      setError(null);
      setCopied(false);
    });
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/review-links`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data.links)) {
          setLinks(data.links as ReviewLinkSummary[]);
        }
      } catch {
        // non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeSessionId, initialSelectedIds, candidates]);

  if (!isOpen) return null;

  const toggleCandidate = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSessionId) return;
    if (selectedIds.length === 0) {
      setError('Select at least one candidate to include in the review link.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setCreatedUrl(null);

    try {
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}/review-links`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: label.trim() || 'Hiring Manager Shortlist',
          candidate_ids: selectedIds,
          expires_in_hours: expiresHours,
          blind_mode: blindMode,
          show_scores: showScores,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractDetail(data, `Could not create review link (HTTP ${res.status})`));
      }
      const path = typeof data.review_path === 'string' ? data.review_path : '';
      const fullUrl =
        path && typeof window !== 'undefined' ? `${window.location.origin}${path}` : path;
      setCreatedUrl(fullUrl);
      await loadLinks();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create review link.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (linkId: string) => {
    if (!activeSessionId) return;
    setRevokingId(linkId);
    setError(null);
    try {
      const res = await fetchWithAuth(
        `/api/sessions/${activeSessionId}/review-links/${encodeURIComponent(linkId)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(extractDetail(data, `Failed to revoke link (HTTP ${res.status})`));
      }
      await loadLinks();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to revoke link.');
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopy = async () => {
    if (!createdUrl) return;
    try {
      await navigator.clipboard.writeText(createdUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy automatically — please copy the link manually.');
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
        className="w-full max-w-2xl bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
              <Share2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900">
                Share Shortlist with Hiring Managers
              </h2>
              <p className="text-[11px] text-slate-500">
                Hashed, expiring review links with server-side Blind Mode · 0 credits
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

        {/* Tabs */}
        <div className="px-6 pt-4 flex gap-2">
          <button
            type="button"
            onClick={() => setTab('create')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
              tab === 'create'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Create Review Link
          </button>
          <button
            type="button"
            onClick={() => setTab('manage')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
              tab === 'manage'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Manage Links ({links.length})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4 custom-scrollbar">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
              {error}
            </div>
          )}

          {createdUrl && tab === 'create' && (
            <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
              <p className="text-xs font-extrabold text-emerald-900">
                One-Time Share Link Ready (Save it now — token is hashed in DB)
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={createdUrl}
                  className="flex-1 px-3 py-2 text-[11px] font-mono bg-white border border-emerald-300 rounded-xl text-slate-800"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}

          {tab === 'create' ? (
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-xs font-bold text-slate-700 block">Link Label</span>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g. VP Engineering Shortlist"
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-xs font-bold text-slate-700 block">Expires In</span>
                  <select
                    value={expiresHours}
                    onChange={(e) => setExpiresHours(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                  >
                    <option value={24}>24 hours</option>
                    <option value={168}>7 days</option>
                    <option value={336}>14 days</option>
                    <option value={720}>30 days</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50/70 border border-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={blindMode}
                    onChange={(e) => setBlindMode(e.target.checked)}
                    className="mt-0.5 rounded border-amber-400 text-amber-600"
                  />
                  <span className="text-xs">
                    <span className="font-bold text-amber-900 flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5" /> Server-Side Blind Mode
                    </span>
                    <span className="text-[11px] text-amber-800/80 block mt-0.5">
                      Strips names, emails, phones, and links before sending JSON.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!showScores}
                    onChange={(e) => setShowScores(!e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-indigo-600"
                  />
                  <span className="text-xs">
                    <span className="font-bold text-slate-800 flex items-center gap-1">
                      <EyeOff className="w-3.5 h-3.5" /> Hide AI Scores
                    </span>
                    <span className="text-[11px] text-slate-500 block mt-0.5">
                      Prevents anchoring bias during panel review.
                    </span>
                  </span>
                </label>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-700">
                    Candidates to Include ({selectedIds.length}/{candidates.length})
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedIds(candidates.map((c) => c.candidate_id))}
                      className="text-indigo-600 font-semibold hover:underline cursor-pointer"
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="text-slate-500 font-semibold hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-2xl divide-y divide-slate-100 custom-scrollbar">
                  {candidates.length === 0 ? (
                    <p className="p-4 text-xs text-slate-400 text-center">
                      No candidates in this campaign yet.
                    </p>
                  ) : (
                    candidates.map((cand) => {
                      const checked = selectedIds.includes(cand.candidate_id);
                      const dName = maskName(cand.name, cand.candidate_id);
                      return (
                        <label
                          key={cand.candidate_id}
                          className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer hover:bg-slate-50 ${
                            checked ? 'bg-indigo-50/40' : ''
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCandidate(cand.candidate_id)}
                              className="rounded border-slate-300 text-indigo-600"
                            />
                            <span className="font-bold text-slate-800 truncate">{dName}</span>
                          </span>
                          <span className="font-mono text-[11px] font-bold text-indigo-600 shrink-0">
                            {Math.round(cand.match_score || 0)}%
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || selectedIds.length === 0}
                className="w-full py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Link2 className="w-4 h-4" />
                {submitting ? 'Generating Link...' : 'Generate Secure Review Link'}
              </button>
            </form>
          ) : (
            <div className="space-y-2.5">
              {links.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">
                  No review links created for this campaign yet.
                </p>
              ) : (
                links.map((link) => (
                  <div
                    key={link.id}
                    className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-extrabold text-slate-900">{link.label}</span>
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                            link.status === 'active'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : link.status === 'revoked'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {link.status}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          …{link.token_hint}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-[11px] text-slate-500 flex-wrap">
                        <span className="inline-flex items-center gap-1">
                          <Users className="w-3 h-3" /> {link.candidate_count} candidate(s)
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="w-3 h-3" /> {link.feedback_count} vote(s)
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" /> Exp {new Date(link.expires_at).toLocaleDateString()}
                        </span>
                        {link.blind_mode && (
                          <span className="text-amber-700 font-semibold">Blind</span>
                        )}
                        {!link.show_scores && (
                          <span className="text-slate-600 font-semibold">Scores hidden</span>
                        )}
                      </div>
                    </div>

                    {link.status === 'active' && (
                      <button
                        type="button"
                        disabled={revokingId === link.id}
                        onClick={() => void handleRevoke(link.id)}
                        className="px-2.5 py-1.5 rounded-xl bg-white border border-rose-200 hover:bg-rose-50 text-rose-700 text-[11px] font-bold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        {revokingId === link.id ? 'Revoking...' : 'Revoke'}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
