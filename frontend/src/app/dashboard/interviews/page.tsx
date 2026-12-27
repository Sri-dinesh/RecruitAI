'use client';

import React, { Suspense, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Calendar,
  Clock,
  Video,
  Plus,
  ExternalLink,
  CheckCircle2,
  X,
  Sparkles,
  Download,
  Mail,
  XCircle,
  CalendarPlus,
  ClipboardCheck,
  AlertTriangle,
  Search,
} from 'lucide-react';
import {
  useRecruitment,
  type InterviewPrepKit,
  type ScheduledInterview,
} from '@/context/RecruitmentContext';
import { fetchWithAuth } from '@/lib/apiClient';
import { safeExternalHref } from '@/lib/url';
import PrepKitModal from '@/components/interviews/PrepKitModal';
import ScorecardModal from '@/components/interviews/ScorecardModal';

function formatDisplaySlot(rawSlot: string): string {
  const parsed = new Date(rawSlot);
  if (Number.isNaN(parsed.getTime())) {
    return rawSlot;
  }
  return parsed.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function getRelativeSlotBadge(
  rawSlot: string,
  status: string,
  nowMs: number,
): { label: string; className: string } | null {
  if (status !== 'scheduled') return null;
  const parsed = new Date(rawSlot);
  if (Number.isNaN(parsed.getTime())) return null;
  const diffMin = Math.round((parsed.getTime() - nowMs) / 60_000);
  if (diffMin >= -30 && diffMin <= 15) {
    return { label: 'Starting now', className: 'bg-rose-50 text-rose-700 border-rose-200' };
  }
  if (diffMin < -30) {
    const pastHrs = Math.round(Math.abs(diffMin) / 60);
    const label = pastHrs < 24 ? `Past due · ${pastHrs}h ago` : `Past due · ${Math.round(pastHrs / 24)}d ago`;
    return { label, className: 'bg-amber-50 text-amber-800 border-amber-200' };
  }
  if (diffMin < 60) {
    return { label: `In ${diffMin}m`, className: 'bg-indigo-50 text-indigo-700 border-indigo-200' };
  }
  const diffHrs = Math.round(diffMin / 60);
  if (diffHrs < 24) {
    return { label: `In ${diffHrs}h`, className: 'bg-sky-50 text-sky-700 border-sky-200' };
  }
  const diffDays = Math.round(diffHrs / 24);
  if (diffDays === 1) {
    return { label: 'Tomorrow', className: 'bg-sky-50 text-sky-700 border-sky-200' };
  }
  return { label: `In ${diffDays}d`, className: 'bg-slate-100 text-slate-600 border-slate-200' };
}

function buildGoogleCalendarUrl(item: ScheduledInterview, displayName: string): string {
  const title = encodeURIComponent(
    `${item.round_title || 'Interview'} — ${displayName}`,
  );
  const startRaw = item.scheduled_at || item.slot;
  const start = new Date(startRaw);
  const validStart = !Number.isNaN(start.getTime()) ? start : new Date();
  const end = new Date(
    validStart.getTime() + (item.duration_minutes || 45) * 60_000,
  );
  const fmt = (d: Date) =>
    d.toISOString().replaceAll('-', '').replaceAll(':', '').split('.')[0] + 'Z';
  const details = encodeURIComponent(
    [
      item.meeting_link ? `Meeting Link: ${item.meeting_link}` : '',
      item.notes ? `Notes: ${item.notes}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
  const location = encodeURIComponent(item.meeting_link || item.mode || 'video');
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${fmt(validStart)}/${fmt(end)}&details=${details}&location=${location}`;
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function getTomorrowIsoDate(): string {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return tomorrow.toISOString().split('T')[0];
}

function InterviewsPageContent() {
  const searchParams = useSearchParams();
  const queryCandId = searchParams.get('candidateId');
  const {
    candidates,
    scheduledInterviews,
    maskName,
    setInspectedCandidate,
    activeSessionId,
    refreshData,
    refreshCredits,
    jd,
  } = useRecruitment();

  const [modalDismissed, setModalDismissed] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'scheduled' | 'completed' | 'cancelled'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [nowMs] = useState(() => Date.now());

  const statusCounts = useMemo(() => {
    const counts = { all: scheduledInterviews.length, scheduled: 0, completed: 0, cancelled: 0 };
    for (const item of scheduledInterviews) {
      const st = item.status || 'scheduled';
      if (st === 'completed') counts.completed += 1;
      else if (st === 'cancelled') counts.cancelled += 1;
      else counts.scheduled += 1;
    }
    return counts;
  }, [scheduledInterviews]);

  const filteredInterviews = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = scheduledInterviews.filter((item) => {
      const st = item.status || 'scheduled';
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (!q) return true;
      const cand = candidates.find(
        (c) =>
          (item.candidate_id && c.candidate_id === item.candidate_id) ||
          c.name === item.candidate_name,
      );
      const visibleName = cand ? maskName(cand.name, cand.candidate_id) : item.candidate_name;
      return (
        visibleName.toLowerCase().includes(q) ||
        (item.round_title || '').toLowerCase().includes(q) ||
        (item.notes || '').toLowerCase().includes(q)
      );
    });

    return [...matched].sort((a, b) => {
      const stA = a.status || 'scheduled';
      const stB = b.status || 'scheduled';
      const groupA = stA === 'scheduled' ? 0 : 1;
      const groupB = stB === 'scheduled' ? 0 : 1;
      if (groupA !== groupB) return groupA - groupB;
      const timeA = new Date(a.scheduled_at || a.slot).getTime() || 0;
      const timeB = new Date(b.scheduled_at || b.slot).getTime() || 0;
      return groupA === 0 ? timeA - timeB : timeB - timeA;
    });
  }, [scheduledInterviews, statusFilter, searchQuery, candidates, maskName]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [interviewDate, setInterviewDate] = useState(getTomorrowIsoDate);
  const [interviewTime, setInterviewTime] = useState('14:00');
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [roundTitle, setRoundTitle] = useState('Technical Architecture Round');
  const [interviewMode, setInterviewMode] = useState<'video' | 'phone' | 'onsite'>('video');
  const [meetingUrl, setMeetingUrl] = useState('https://meet.google.com/rec-ruit-ai');
  const [prepNotes, setPrepNotes] = useState('');
  const [autoGeneratePrepKit, setAutoGeneratePrepKit] = useState(true);
  const [sendCalendarInvite, setSendCalendarInvite] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const [prepModalState, setPrepModalState] = useState<{
    isOpen: boolean;
    candidateLabel: string;
    interviewId?: string | null;
    candidateId?: string | null;
    prepKit: InterviewPrepKit | null;
    isLoading: boolean;
  }>({
    isOpen: false,
    candidateLabel: '',
    prepKit: null,
    isLoading: false,
  });

  const [scorecardModal, setScorecardModal] = useState<{
    isOpen: boolean;
    interviewId: string | null;
    candidateName: string;
    roundTitle: string;
  }>({
    isOpen: false,
    interviewId: null,
    candidateName: '',
    roundTitle: '',
  });

  const queryCandidateValid = Boolean(
    queryCandId && candidates.some((c) => c.candidate_id === queryCandId),
  );
  const effectiveModalOpen = isModalOpen || (!modalDismissed && queryCandidateValid);
  const effectiveSelectedCandidateId =
    selectedCandidateId ||
    (queryCandidateValid && queryCandId ? queryCandId : candidates[0]?.candidate_id ?? '');

  const handleOpenScheduleModal = (candidateId?: string) => {
    setModalDismissed(false);
    if (candidateId) {
      setSelectedCandidateId(candidateId);
    } else if (candidates.length > 0) {
      setSelectedCandidateId(candidates[0].candidate_id);
    }
    setInterviewDate(getTomorrowIsoDate());
    setIsModalOpen(true);
  };

  const handleCloseScheduleModal = () => {
    setModalDismissed(true);
    setIsModalOpen(false);
  };

  const showToast = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    setTimeout(() => setFeedback(null), 5000);
  };

  const handleCreateInterview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveSelectedCandidateId || !interviewDate || !interviewTime) return;

    const cand = candidates.find((c) => c.candidate_id === effectiveSelectedCandidateId);
    if (!cand) return;

    setIsSubmitting(true);
    setFeedback(null);

    try {
      const scheduledAt = new Date(`${interviewDate}T${interviewTime}:00`).toISOString();
      const res = await fetchWithAuth('/api/interviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidate_id: cand.candidate_id,
          session_id: activeSessionId || undefined,
          scheduled_at: scheduledAt,
          duration_minutes: durationMinutes,
          mode: interviewMode,
          round_title: roundTitle.trim() || 'Technical Interview',
          meeting_link: meetingUrl.trim() || undefined,
          notes: prepNotes.trim() || undefined,
          generate_prep_kit: autoGeneratePrepKit,
          send_calendar_invite: sendCalendarInvite,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Failed to schedule (HTTP ${res.status})`);
      }

      const inviteNote = data.invite_error
        ? ` (Note: invite email failed: ${data.invite_error})`
        : sendCalendarInvite
        ? ' Calendar invite dispatched.'
        : '';
      showToast(
        'success',
        `Scheduled ${roundTitle} with ${maskName(cand.name, cand.candidate_id)}!${inviteNote}`,
      );
      handleCloseScheduleModal();
      setPrepNotes('');
      await refreshData();
    } catch (err: unknown) {
      showToast('error', getErrorMessage(err, 'Error scheduling interview.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadIcs = async (item: ScheduledInterview) => {
    if (!item.id) return;
    setBusyActionId(`ics-${item.id}`);
    try {
      const res = await fetchWithAuth(`/api/interviews/${encodeURIComponent(item.id)}/ics?include_prep=true`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `interview-${item.candidate_name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.ics`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      showToast('error', `Failed to download .ics: ${getErrorMessage(err, 'Unknown error')}`);
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSendInvite = async (item: ScheduledInterview) => {
    if (!item.id) return;
    setBusyActionId(`invite-${item.id}`);
    try {
      const res = await fetchWithAuth(`/api/interviews/${encodeURIComponent(item.id)}/send-invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ include_prep_summary: false }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `HTTP ${res.status}`);
      }
      showToast('success', `Calendar invite (.ics) sent (${data.dispatch?.dispatch_type || 'dispatched'}).`);
      await refreshData();
      void refreshCredits();
    } catch (err: unknown) {
      showToast('error', getErrorMessage(err, 'Failed to send calendar invite.'));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleOpenPrepKit = async (item: ScheduledInterview, displayName: string) => {
    if (item.prep_kit) {
      setPrepModalState({
        isOpen: true,
        candidateLabel: displayName,
        interviewId: item.id ?? null,
        candidateId: item.candidate_id ?? null,
        prepKit: item.prep_kit,
        isLoading: false,
      });
      return;
    }
    if (!item.id) return;
    setPrepModalState({
      isOpen: true,
      candidateLabel: displayName,
      interviewId: item.id,
      candidateId: item.candidate_id ?? null,
      prepKit: null,
      isLoading: true,
    });
    try {
      const res = await fetchWithAuth(`/api/interviews/${encodeURIComponent(item.id)}/prep-kit`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      setPrepModalState((prev) => ({ ...prev, prepKit: data.prep_kit, isLoading: false }));
      await refreshData();
      void refreshCredits();
    } catch (err: unknown) {
      setPrepModalState((prev) => ({ ...prev, isOpen: false, isLoading: false }));
      showToast('error', getErrorMessage(err, 'Failed to generate prep kit.'));
    }
  };

  const handleRegeneratePrepKit = async () => {
    if (!prepModalState.interviewId) return;
    setPrepModalState((prev) => ({ ...prev, isLoading: true }));
    try {
      const res = await fetchWithAuth(
        `/api/interviews/${encodeURIComponent(prepModalState.interviewId)}/prep-kit`,
        { method: 'POST' },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      setPrepModalState((prev) => ({ ...prev, prepKit: data.prep_kit, isLoading: false }));
      await refreshData();
      void refreshCredits();
    } catch (err: unknown) {
      setPrepModalState((prev) => ({ ...prev, isLoading: false }));
      showToast('error', getErrorMessage(err, 'Failed to regenerate prep kit.'));
    }
  };

  const handleUpdateInterviewStatus = async (
    item: ScheduledInterview,
    status: 'completed' | 'cancelled',
  ) => {
    if (!item.id) return;
    setBusyActionId(`status-${item.id}`);
    try {
      const res = await fetchWithAuth(`/api/interviews/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      showToast('success', `Interview marked as ${status}.`);
      await refreshData();
    } catch (err: unknown) {
      showToast('error', getErrorMessage(err, 'Failed to update interview status.'));
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-black text-slate-900">
              Interview Coordination &amp; Prep
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-indigo-50 text-indigo-700 border border-indigo-200">
              {scheduledInterviews.length} Scheduled
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {jd?.role
              ? `Target position: ${jd.role}`
              : 'Schedule rounds, dispatch .ics calendar invites, and generate AI interviewer prep kits'}
          </p>
        </div>

        <button
          onClick={() => handleOpenScheduleModal()}
          disabled={candidates.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold transition shadow-sm cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Schedule New Round</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-2xl border text-xs font-medium flex items-center justify-between ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button onClick={() => setFeedback(null)} className="font-bold underline text-xs cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 rounded-2xl bg-white border border-slate-200/80 shadow-sm">
          <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
            Total Booked Rounds
          </span>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900">{scheduledInterviews.length}</span>
            <span className="text-xs text-slate-500">interviews</span>
          </div>
        </div>
        <div className="p-5 rounded-2xl bg-white border border-slate-200/80 shadow-sm">
          <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
            AI Prep Kits Ready
          </span>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-black text-indigo-600">
              {scheduledInterviews.filter((i) => Boolean(i.prep_kit)).length}
            </span>
            <span className="text-xs text-slate-500">tailored guides</span>
          </div>
        </div>
        <div className="p-5 rounded-2xl bg-white border border-slate-200/80 shadow-sm">
          <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
            Calendar Sync
          </span>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-base font-extrabold text-slate-800">.ics + Google Calendar</span>
          </div>
        </div>
      </div>

      {/* Scheduled Interviews List */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-indigo-600" /> Confirmed Interview Slots
            </h2>
            <span className="text-xs text-slate-400">RFC 5545 Calendar Invites Enabled · Sorted soonest first</span>
          </div>

          {scheduledInterviews.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1 p-1 bg-slate-100/80 rounded-xl">
                {(
                  [
                    { id: 'all', label: 'All', count: statusCounts.all },
                    { id: 'scheduled', label: 'Scheduled', count: statusCounts.scheduled },
                    { id: 'completed', label: 'Completed', count: statusCounts.completed },
                    { id: 'cancelled', label: 'Cancelled', count: statusCounts.cancelled },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition flex items-center gap-1 cursor-pointer ${
                      statusFilter === tab.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="text-[10px] text-slate-400">{tab.count}</span>
                  </button>
                ))}
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search round or candidate…"
                  aria-label="Search interviews"
                  className="pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:border-indigo-500 w-48"
                />
              </div>
            </div>
          )}
        </div>

        {scheduledInterviews.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <Calendar className="w-12 h-12 text-slate-300 mx-auto" />
            <h3 className="text-base font-bold text-slate-800">No interviews scheduled yet</h3>
            <p className="text-xs text-slate-400 max-w-sm mx-auto">
              Book a screening or technical round to auto-generate a `.ics` invite and an AI interview guide.
            </p>
            {candidates.length > 0 && (
              <button
                onClick={() => handleOpenScheduleModal()}
                className="mt-2 px-4 py-2 bg-indigo-600 text-white text-xs font-bold rounded-xl hover:bg-indigo-700 transition cursor-pointer"
              >
                Schedule First Candidate
              </button>
            )}
          </div>
        ) : filteredInterviews.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-bold text-slate-700">No interviews match your filters</p>
            <button
              type="button"
              onClick={() => {
                setStatusFilter('all');
                setSearchQuery('');
              }}
              className="text-xs font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredInterviews.map((item, idx) => {
              const matchedCandidate = candidates.find(
                (c) =>
                  (item.candidate_id && c.candidate_id === item.candidate_id) ||
                  c.name === item.candidate_name,
              );
              const displayName = matchedCandidate
                ? maskName(matchedCandidate.name, matchedCandidate.candidate_id)
                : item.candidate_name;
              const status = item.status || 'scheduled';
              const gcalUrl = buildGoogleCalendarUrl(item, displayName);
              const relativeBadge = getRelativeSlotBadge(item.scheduled_at || item.slot, status, nowMs);

              return (
                <div
                  key={item.id || idx}
                  className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/60 transition"
                >
                  <div className="flex items-start gap-4 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-700 font-black text-sm flex items-center justify-center shrink-0">
                      {displayName.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-extrabold text-sm text-slate-900">{displayName}</h3>
                        <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                          {item.round_title || item.mode || 'Technical Round'}
                        </span>
                        <span
                          className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full border ${
                            status === 'completed'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : status === 'cancelled'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-sky-50 text-sky-700 border-sky-200'
                          }`}
                        >
                          {status}
                        </span>
                        {item.invite_sent_at && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                            Invite Sent
                          </span>
                        )}
                        {item.calibration && item.calibration.count > 0 && (
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${
                              item.calibration.disagreement_detected
                                ? 'bg-amber-50 text-amber-800 border-amber-300'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            }`}
                          >
                            {item.calibration.disagreement_detected && (
                              <AlertTriangle className="w-3 h-3" />
                            )}
                            {item.calibration.consensus_label} · {item.calibration.avg_overall}/5
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 mt-1">
                        <span className="flex items-center gap-1 font-semibold text-slate-700">
                          <Clock className="w-3.5 h-3.5 text-slate-400" />
                          {formatDisplaySlot(item.scheduled_at || item.slot)} ({item.duration_minutes || 45} min · {item.mode || 'video'})
                        </span>
                        {relativeBadge && (
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${relativeBadge.className}`}
                          >
                            {relativeBadge.label}
                          </span>
                        )}
                      </div>
                      {item.notes && (
                        <p className="text-xs text-slate-500 italic mt-2 bg-slate-50 p-2 rounded-xl border border-slate-100 max-w-xl">
                          Notes: &quot;{item.notes}&quot;
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.id && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setScorecardModal({
                              isOpen: true,
                              interviewId: item.id ?? null,
                              candidateName: displayName,
                              roundTitle: item.round_title || 'Interview Round',
                            })
                          }
                          className="px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 text-indigo-700 text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ClipboardCheck className="w-3.5 h-3.5" />
                          Scorecard{item.calibration && item.calibration.count > 0 ? ` (${item.calibration.count})` : ''}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenPrepKit(item, displayName)}
                          className="px-3 py-2 rounded-xl bg-purple-50 border border-purple-200 hover:bg-purple-100 text-purple-700 text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          {item.prep_kit ? 'View Prep Kit' : 'AI Prep Kit'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadIcs(item)}
                          disabled={busyActionId === `ics-${item.id}`}
                          className="px-3 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer"
                          title="Download .ics calendar file"
                        >
                          <Download className="w-3.5 h-3.5 text-indigo-600" />
                          .ics
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSendInvite(item)}
                          disabled={busyActionId === `invite-${item.id}`}
                          className="px-3 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer"
                          title="Email .ics calendar invite to candidate"
                        >
                          <Mail className="w-3.5 h-3.5 text-indigo-600" />
                          {busyActionId === `invite-${item.id}` ? 'Sending...' : 'Send Invite'}
                        </button>
                      </>
                    )}

                    <a
                      href={gcalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition inline-flex items-center gap-1.5"
                      title="Open in Google Calendar"
                    >
                      <CalendarPlus className="w-3.5 h-3.5 text-emerald-600" />
                      GCal
                    </a>

                    {matchedCandidate && (
                      <button
                        type="button"
                        onClick={() => setInspectedCandidate(matchedCandidate)}
                        className="px-3 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer"
                      >
                        Profile
                      </button>
                    )}

                    {item.id && status === 'scheduled' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleUpdateInterviewStatus(item, 'completed')}
                          disabled={busyActionId === `status-${item.id}`}
                          className="p-2 rounded-xl bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-700 transition cursor-pointer"
                          title="Mark Interview Completed"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUpdateInterviewStatus(item, 'cancelled')}
                          disabled={busyActionId === `status-${item.id}`}
                          className="p-2 rounded-xl bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 transition cursor-pointer"
                          title="Cancel Interview"
                        >
                          <XCircle className="w-4 h-4" />
                        </button>
                      </>
                    )}

                    {(() => {
                      const safeMeetingUrl = safeExternalHref(item.meeting_link);
                      if (!safeMeetingUrl) return null;
                      return (
                        <a
                          href={safeMeetingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition flex items-center gap-1.5 shadow-sm"
                        >
                          <Video className="w-3.5 h-3.5" /> Join <ExternalLink className="w-3 h-3" />
                        </a>
                      );
                    })()}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Schedule Interview Modal */}
      {effectiveModalOpen && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 w-full max-w-lg shadow-2xl p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                  <Calendar className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-base text-slate-900">Schedule Interview Round</h3>
                  <p className="text-xs text-slate-400">Generates .ics calendar invite &amp; optional AI Prep Kit</p>
                </div>
              </div>
              <button
                onClick={handleCloseScheduleModal}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-xl hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateInterview} className="space-y-4 text-xs">
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 block">Select Candidate:</label>
                <select
                  value={effectiveSelectedCandidateId}
                  onChange={(e) => setSelectedCandidateId(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                >
                  {candidates.map((cand) => (
                    <option key={cand.candidate_id} value={cand.candidate_id}>
                      {maskName(cand.name, cand.candidate_id)} ({Math.round(cand.match_score || 0)}% Match)
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Date:</label>
                  <input
                    type="date"
                    value={interviewDate}
                    onChange={(e) => setInterviewDate(e.target.value)}
                    required
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Start Time:</label>
                  <input
                    type="time"
                    value={interviewTime}
                    onChange={(e) => setInterviewTime(e.target.value)}
                    required
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Duration:</label>
                  <select
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Number(e.target.value))}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                  >
                    <option value={30}>30 min</option>
                    <option value={45}>45 min</option>
                    <option value={60}>60 min</option>
                    <option value={90}>90 min</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Round Title:</label>
                  <input
                    type="text"
                    value={roundTitle}
                    onChange={(e) => setRoundTitle(e.target.value)}
                    required
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Format:</label>
                  <select
                    value={interviewMode}
                    onChange={(e) => setInterviewMode(e.target.value as 'video' | 'phone' | 'onsite')}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="video">Video Call</option>
                    <option value="phone">Phone Screen</option>
                    <option value="onsite">On-site</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 block">Meeting URL / Location:</label>
                <input
                  type="text"
                  value={meetingUrl}
                  onChange={(e) => setMeetingUrl(e.target.value)}
                  placeholder="https://meet.google.com/..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 block">Interviewer Notes (Optional):</label>
                <textarea
                  rows={2}
                  value={prepNotes}
                  onChange={(e) => setPrepNotes(e.target.value)}
                  placeholder="E.g. Focus on distributed caching and recent microservices experience..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 cursor-pointer text-slate-700 font-semibold">
                  <input
                    type="checkbox"
                    checked={autoGeneratePrepKit}
                    onChange={(e) => setAutoGeneratePrepKit(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Auto-generate AI Interview Prep Kit (targeted questions &amp; rubric signals)
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-slate-700 font-semibold">
                  <input
                    type="checkbox"
                    checked={sendCalendarInvite}
                    onChange={(e) => setSendCalendarInvite(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Email `.ics` calendar invite to candidate immediately (uses 1 outreach credit)
                </label>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCloseScheduleModal}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold transition shadow-sm cursor-pointer"
                >
                  {isSubmitting ? 'Booking...' : 'Confirm Slot'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <PrepKitModal
        isOpen={prepModalState.isOpen}
        candidateLabel={prepModalState.candidateLabel}
        prepKit={prepModalState.prepKit}
        isLoading={prepModalState.isLoading}
        onClose={() => setPrepModalState((prev) => ({ ...prev, isOpen: false }))}
        onRegenerate={prepModalState.interviewId ? handleRegeneratePrepKit : undefined}
      />
      <ScorecardModal
        isOpen={scorecardModal.isOpen}
        onClose={() => setScorecardModal((prev) => ({ ...prev, isOpen: false }))}
        interviewId={scorecardModal.interviewId}
        candidateName={scorecardModal.candidateName}
        roundTitle={scorecardModal.roundTitle}
        onUpdated={refreshData}
      />
    </div>
  );
}

export default function InterviewsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-xs text-slate-400">Loading interviews...</div>}>
      <InterviewsPageContent />
    </Suspense>
  );
}
