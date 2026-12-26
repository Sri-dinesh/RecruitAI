'use client';

import React, { useEffect, useState, useMemo } from 'react';
import Link from 'next/link';
import { 
  Users, 
  Search, 
  Filter, 
  CheckCircle2, 
  XCircle, 
  Award, 
  Calendar, 
  Mail, 
  UploadCloud, 
  Plus, 
  ExternalLink,
  SlidersHorizontal,
  LayoutGrid,
  List,
  Columns3,
  Eye,
  Briefcase,
  MapPin,
  ChevronRight,
  Check,
  AlertCircle,
  FileDown,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  MessageSquare,
  CalendarClock,
  UserCheck,
  Share2,
} from 'lucide-react';
import { useRecruitment, Candidate, CandidateStatus } from '@/context/RecruitmentContext';
import AtsExportModal from '@/components/export/AtsExportModal';
import PipelineBoard from '@/components/candidates/PipelineBoard';
import RejectionReasonModal from '@/components/candidates/RejectionReasonModal';
import ShareShortlistModal from '@/components/candidates/ShareShortlistModal';
import { getStageMeta, PIPELINE_STAGE_LIST } from '@/components/candidates/stageMeta';

export default function CandidatesPage() {
  const {
    candidates,
    candidateStatuses,
    activeSessionId,
    handleSetStatus,
    handleBulkSetStatus,
    setInspectedCandidate,
    maskName,
    maskEmail,
    uploadResumes,
    isBlindHiring,
    jd
  } = useRecruitment();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStatusTab, setSelectedStatusTab] = useState<'all' | CandidateStatus>('all');
  const [minScore, setMinScore] = useState<number>(0);
  const [gateFilter, setGateFilter] = useState<'all' | 'passed' | 'flagged'>('all');
  const [sortBy, setSortBy] = useState<'score_desc' | 'score_asc' | 'exp_desc' | 'name_asc'>('score_desc');
  const [viewMode, setViewMode] = useState<'pipeline' | 'grid' | 'table'>('pipeline');
  const [isUploading, setIsUploading] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const stored = window.localStorage.getItem('recruitai_candidates_view_mode');
        if (stored === 'pipeline' || stored === 'grid' || stored === 'table') {
          setViewMode(stored);
        }
      } catch {
        // storage unavailable
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const updateViewMode = (mode: 'pipeline' | 'grid' | 'table') => {
    setViewMode(mode);
    try {
      window.localStorage.setItem('recruitai_candidates_view_mode', mode);
    } catch {
      // storage unavailable
    }
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    selectedStatusTab !== 'all' ||
    minScore > 0 ||
    gateFilter !== 'all';

  const clearAllFilters = () => {
    setSearchQuery('');
    setSelectedStatusTab('all');
    setMinScore(0);
    setGateFilter('all');
  };
  const [uploadFeedback, setUploadFeedback] = useState<string | null>(null);
  const [showAtsExport, setShowAtsExport] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pendingReject, setPendingReject] = useState<
    | { mode: 'single'; candidate: Candidate }
    | { mode: 'bulk'; candidateIds: string[] }
    | null
  >(null);

  const getEffectiveStatus = (cand: Candidate): CandidateStatus =>
    candidateStatuses[cand.candidate_id] ?? cand.status ?? 'new';

  // Filter & sort candidates
  const filteredCandidates = useMemo(() => {
    const matching = candidates.filter((c) => {
      // Score filter
      const score = c.match_score || 0;
      if (score < minScore) return false;

      // Knockout gate filter
      if (gateFilter !== 'all') {
        const koStatus = c.knockout_evaluation?.status ?? 'passed';
        if (koStatus !== gateFilter) return false;
      }

      // Status tab filter
      const status = candidateStatuses[c.candidate_id] ?? c.status ?? 'new';
      if (selectedStatusTab !== 'all') {
        if (status !== selectedStatusTab) return false;
      }

      // Search query filter (skills/title always; name only when Blind Mode is off)
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const nameMatch = isBlindHiring ? false : (c.name || '').toLowerCase().includes(q);
        const headlineMatch = (c.headline || '').toLowerCase().includes(q);
        const skillsMatch = (c.matched_skills || c.skills || []).some(s => s.toLowerCase().includes(q));
        if (!nameMatch && !headlineMatch && !skillsMatch) return false;
      }

      return true;
    });

    return [...matching].sort((a, b) => {
      if (sortBy === 'score_asc') return (a.match_score ?? 0) - (b.match_score ?? 0);
      if (sortBy === 'exp_desc') return (b.experience_years ?? 0) - (a.experience_years ?? 0);
      if (sortBy === 'name_asc') {
        const nameA = isBlindHiring ? maskName(a.name, a.candidate_id) : (a.name || '');
        const nameB = isBlindHiring ? maskName(b.name, b.candidate_id) : (b.name || '');
        return nameA.localeCompare(nameB);
      }
      return (b.match_score ?? 0) - (a.match_score ?? 0);
    });
  }, [candidates, candidateStatuses, selectedStatusTab, minScore, gateFilter, searchQuery, sortBy, isBlindHiring, maskName]);

  // Tab counts
  const counts = useMemo(() => {
    const map: Record<CandidateStatus, number> = {
      new: 0,
      shortlisted: 0,
      interview_scheduled: 0,
      interviewed: 0,
      offered: 0,
      rejected: 0,
      withdrawn: 0,
    };
    candidates.forEach((c) => {
      const status = candidateStatuses[c.candidate_id] ?? c.status ?? 'new';
      if (status in map) {
        map[status as CandidateStatus] += 1;
      } else {
        map.new += 1;
      }
    });
    return {
      all: candidates.length,
      ...map,
    };
  }, [candidates, candidateStatuses]);

  const toggleSelectCandidate = (candidateId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(candidateId)) next.delete(candidateId);
      else next.add(candidateId);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    const allFilteredSelected =
      filteredCandidates.length > 0 &&
      filteredCandidates.every((c) => selectedIds.has(c.candidate_id));
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredCandidates.map((c) => c.candidate_id)));
    }
  };

  const handleStageTransition = (cand: Candidate, targetStage: CandidateStatus) => {
    if (targetStage === 'rejected') {
      setPendingReject({ mode: 'single', candidate: cand });
      return;
    }
    const displayName = maskName(cand.name, cand.candidate_id);
    void handleSetStatus(cand.candidate_id, displayName, targetStage, { force: true });
  };

  const handleBulkStageAction = (targetStage: CandidateStatus) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (targetStage === 'rejected') {
      setPendingReject({ mode: 'bulk', candidateIds: ids });
      return;
    }
    void handleBulkSetStatus(ids, targetStage);
    setSelectedIds(new Set());
  };

  const confirmPendingReject = (reason?: string) => {
    if (!pendingReject) return;
    if (pendingReject.mode === 'single') {
      const cand = pendingReject.candidate;
      const displayName = maskName(cand.name, cand.candidate_id);
      void handleSetStatus(cand.candidate_id, displayName, 'rejected', {
        force: true,
        ...(reason ? { reason } : {}),
      });
    } else {
      void handleBulkSetStatus(pendingReject.candidateIds, 'rejected', reason);
      setSelectedIds(new Set());
    }
    setPendingReject(null);
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsUploading(true);
    setUploadFeedback('Parsing and scoring candidate resumes...');
    try {
      const fileArray = Array.from(files);
      const res = await uploadResumes(fileArray);
      if (res.success) {
        setUploadFeedback(`Successfully added and scored ${res.count || fileArray.length} candidate(s).`);
        setTimeout(() => setUploadFeedback(null), 4000);
      } else {
        setUploadFeedback(`Upload error: ${res.error || 'Failed to ingest resumes'}`);
      }
    } catch (err: any) {
      setUploadFeedback(`Upload error: ${err.message}`);
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Header & Upload Action Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-black text-slate-900">Candidate Pipeline</h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-indigo-50 text-indigo-700 border border-indigo-200">
              {filteredCandidates.length} of {candidates.length}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {jd?.role ? `Screening talent pool for: ${jd.role}` : 'Screen, rank, and advance candidates against position rubrics'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setShowShareModal(true)}
            disabled={!activeSessionId || candidates.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-indigo-200 hover:bg-indigo-50 text-indigo-700 text-xs font-bold transition shadow-sm disabled:opacity-50 cursor-pointer"
          >
            <Share2 className="w-4 h-4" />
            <span>Share Shortlist</span>
          </button>
          <button
            onClick={() => setShowAtsExport(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition shadow-sm"
          >
            <FileDown className="w-4 h-4 text-indigo-600" />
            <span>ATS Export</span>
          </button>
          <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition shadow-sm cursor-pointer disabled:opacity-50">
            <UploadCloud className="w-4 h-4" />
            <span>{isUploading ? 'Uploading...' : 'Ingest Resumes'}</span>
            <input 
              type="file" 
              multiple 
              accept=".pdf,.docx,.txt"
              className="hidden" 
              disabled={isUploading}
              onChange={(e) => handleFileUpload(e.target.files)}
            />
          </label>
        </div>
      </div>

      {uploadFeedback && (
        <div className="p-3.5 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs font-medium flex items-center justify-between animate-in fade-in">
          <span>{uploadFeedback}</span>
          <button onClick={() => setUploadFeedback(null)} className="text-indigo-500 hover:text-indigo-800 text-xs font-bold">Dismiss</button>
        </div>
      )}

      {/* Filter and Search Toolbar */}
      <div className="bg-white p-4 rounded-3xl border border-slate-200/80 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Status Tabs */}
          <div className="flex items-center gap-1 p-1 bg-slate-100/80 rounded-2xl overflow-x-auto no-scrollbar">
            {[
              { id: 'all' as const, label: 'All', count: counts.all },
              ...PIPELINE_STAGE_LIST.filter((s) => s.id !== 'withdrawn').map((stage) => ({
                id: stage.id,
                label: stage.shortLabel,
                count: counts[stage.id],
              })),
            ].map((tab) => {
              const active = selectedStatusTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setSelectedStatusTab(tab.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shrink-0 cursor-pointer ${
                    active 
                      ? 'bg-white text-slate-900 shadow-sm' 
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className={`px-1.5 py-0.2 rounded-md text-[10px] ${active ? 'bg-slate-100 font-extrabold' : 'text-slate-400'}`}>
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Search Bar & View Mode Toggle */}
          <div className="flex items-center gap-3 flex-1 lg:max-w-md">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search candidates by name, skill, or title..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-2xl text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:border-indigo-500 transition"
              />
            </div>

            {/* View Mode Toggle */}
            <div className="flex items-center bg-slate-100 p-1 rounded-xl shrink-0">
              <button
                onClick={() => updateViewMode('pipeline')}
                className={`p-1.5 rounded-lg transition cursor-pointer ${viewMode === 'pipeline' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                title="Pipeline Board"
              >
                <Columns3 className="w-4 h-4" />
              </button>
              <button
                onClick={() => updateViewMode('grid')}
                className={`p-1.5 rounded-lg transition cursor-pointer ${viewMode === 'grid' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                title="Grid View"
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                onClick={() => updateViewMode('table')}
                className={`p-1.5 rounded-lg transition cursor-pointer ${viewMode === 'table' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                title="Table View"
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Score Threshold Filter Bar */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold text-slate-700 flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-600" /> Minimum Fit Score:
            </span>
            <div className="flex items-center gap-1.5">
              {[
                { label: 'All', value: 0 },
                { label: '≥50% Fit', value: 50 },
                { label: '≥80% High Fit', value: 80 },
              ].map((thresh) => (
                <button
                  key={thresh.value}
                  onClick={() => setMinScore(thresh.value)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                    minScore === thresh.value
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {thresh.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5 pl-2 border-l border-slate-200">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
              {[
                { label: 'All Gates', value: 'all' as const },
                { label: 'Passed', value: 'passed' as const },
                { label: 'Flagged', value: 'flagged' as const },
              ].map((opt) => (
                <button
                  key={opt.value}
                  onClick={() => setGateFilter(opt.value)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                    gateFilter === opt.value
                      ? opt.value === 'flagged'
                        ? 'bg-amber-600 text-white shadow-sm'
                        : 'bg-indigo-600 text-white shadow-sm'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 ml-auto">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              aria-label="Sort candidates"
              className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-700 focus:outline-none focus:border-indigo-500 cursor-pointer"
            >
              <option value="score_desc">Sort: Score (High → Low)</option>
              <option value="score_asc">Sort: Score (Low → High)</option>
              <option value="exp_desc">Sort: Experience (High → Low)</option>
              <option value="name_asc">Sort: Name (A → Z)</option>
            </select>

            <span className="text-[11px] font-medium text-slate-400 tabular-nums">
              Showing {filteredCandidates.length} of {candidates.length}
            </span>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2.5 py-1 rounded-lg transition cursor-pointer"
              >
                Clear filters
              </button>
            )}

            {isBlindHiring && (
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-700 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200">
                <Eye className="w-3.5 h-3.5 text-amber-600" /> Blind Hiring Mode Active (Names & Contact Masked)
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bulk Stage Action Bar */}
      {selectedIds.size > 0 && (
        <div className="sticky top-3 z-20 bg-slate-900 text-white rounded-2xl px-4 py-3 shadow-lg flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-xs font-extrabold bg-indigo-500/30 border border-indigo-400/40 px-2.5 py-1 rounded-lg">
              {selectedIds.size} selected
            </span>
            <button
              type="button"
              onClick={toggleSelectAllFiltered}
              className="text-xs font-semibold text-slate-300 hover:text-white underline cursor-pointer"
            >
              {filteredCandidates.every((c) => selectedIds.has(c.candidate_id))
                ? 'Unselect all'
                : `Select all (${filteredCandidates.length})`}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowShareModal(true)}
              className="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" /> Share
            </button>
            <button
              type="button"
              onClick={() => handleBulkStageAction('shortlisted')}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> Shortlist
            </button>
            <button
              type="button"
              onClick={() => handleBulkStageAction('interview_scheduled')}
              className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <CalendarClock className="w-3.5 h-3.5" /> Schedule
            </button>
            <button
              type="button"
              onClick={() => handleBulkStageAction('interviewed')}
              className="px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5" /> Interviewed
            </button>
            <button
              type="button"
              onClick={() => handleBulkStageAction('offered')}
              className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Award className="w-3.5 h-3.5" /> Offer
            </button>
            <button
              type="button"
              onClick={() => handleBulkStageAction('rejected')}
              className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" /> Reject
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-300 hover:text-white hover:bg-slate-800 transition cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Candidate List / Grid / Pipeline Display */}
      {filteredCandidates.length === 0 ? (
        <div className="p-12 text-center bg-white rounded-3xl border border-slate-200/80 shadow-sm space-y-3">
          <Users className="w-12 h-12 text-slate-300 mx-auto" />
          <h3 className="text-base font-bold text-slate-800">No candidates match your filters</h3>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            Try adjusting your search query, status tab, or minimum fit score threshold.
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="mt-2 text-xs font-bold text-indigo-600 hover:text-indigo-800 transition cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : viewMode === 'pipeline' ? (
        <PipelineBoard
          candidates={filteredCandidates}
          candidateStatuses={candidateStatuses}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelectCandidate}
          onInspect={setInspectedCandidate}
          onMoveStage={handleStageTransition}
          maskName={maskName}
        />
      ) : viewMode === 'grid' ? (
        /* Grid Cards View */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
          {filteredCandidates.map((cand) => {
            const displayName = maskName(cand.name, cand.candidate_id);
            const status = getEffectiveStatus(cand);
            const stageMeta = getStageMeta(status);
            const score = Math.round(cand.match_score || 0);
            const isSelected = selectedIds.has(cand.candidate_id);
            const notesCount = cand.recruiter_notes?.length ?? 0;

            return (
              <div
                key={cand.candidate_id}
                className={`bg-white rounded-3xl border p-5 shadow-sm hover:border-indigo-300 hover:shadow-md transition flex flex-col justify-between group ${
                  isSelected ? 'border-indigo-500 ring-1 ring-indigo-200' : 'border-slate-200/80'
                }`}
              >
                <div>
                  {/* Top Card Bar */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => toggleSelectCandidate(cand.candidate_id)}
                        aria-label={`Select ${displayName}`}
                        className={`mt-1 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-600 border-indigo-600 text-white'
                            : 'border-slate-300 bg-white hover:border-indigo-400'
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3" />}
                      </button>
                      <div 
                        onClick={() => setInspectedCandidate(cand)}
                        className="flex items-center gap-3 cursor-pointer min-w-0"
                      >
                        <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-indigo-600 to-indigo-700 text-white font-black text-sm flex items-center justify-center shadow-sm shrink-0">
                          {displayName.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-extrabold text-sm text-slate-900 truncate group-hover:text-indigo-600 transition">
                            {displayName}
                          </h3>
                          <p className="text-xs text-slate-400 truncate">
                            {cand.headline || 'Candidate Profile'}
                          </p>
                          {(cand as any).consent_version && (
                            <span className="inline-flex items-center gap-1 mt-1 bg-blue-50 border border-blue-200/80 text-blue-700 text-[9px] font-bold px-1.5 py-0.5 rounded-full">
                              <ShieldCheck className="w-2.5 h-2.5" /> Consent Verified
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className={`text-base font-black ${
                        score >= 80 ? 'text-emerald-600' : score >= 60 ? 'text-amber-600' : 'text-slate-600'
                      }`}>
                        {score}%
                      </span>
                      <span className="text-[10px] text-slate-400 block font-medium">match</span>
                    </div>
                  </div>

                  {/* Status Badge, Gate Flag & Notes count */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`text-[10px] uppercase font-black px-2 py-0.5 rounded-full border ${stageMeta.badgeClass}`}>
                        {stageMeta.label}
                      </span>
                      {cand.knockout_evaluation?.status === 'flagged' && (
                        <span
                          title={cand.knockout_evaluation.failed_reasons.join(' · ')}
                          className="inline-flex items-center gap-1 bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold px-2 py-0.5 rounded-full"
                        >
                          <ShieldAlert className="w-2.5 h-2.5 text-amber-600" /> Gate Flagged
                        </span>
                      )}
                    </div>
                    {notesCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500">
                        <MessageSquare className="w-3 h-3" /> {notesCount} note{notesCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>

                  {/* Quick Meta */}
                  <div className="mt-3.5 grid grid-cols-2 gap-2 text-xs text-slate-500 border-t border-b border-slate-100 py-2.5">
                    <div className="flex items-center gap-1.5 truncate">
                      <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate">{cand.experience_years ? `${cand.experience_years.toFixed(1)} yrs exp` : 'Exp: N/A'}</span>
                    </div>
                    <div className="flex items-center gap-1.5 truncate">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate">{cand.location || 'Remote'}</span>
                    </div>
                  </div>

                  {/* Matched Competencies */}
                  <div className="mt-3.5 space-y-1.5">
                    <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">Competencies</span>
                    <div className="flex flex-wrap gap-1">
                      {(cand.matched_skills || cand.skills || []).slice(0, 4).map((s, idx) => (
                        <span key={idx} className="bg-emerald-50 text-emerald-700 text-[11px] px-2 py-0.5 rounded-md border border-emerald-100 font-medium">
                          ✓ {s}
                        </span>
                      ))}
                      {(cand.matched_skills || cand.skills || []).length > 4 && (
                        <span className="text-[10px] text-slate-400 self-center">
                          +{ (cand.matched_skills || cand.skills || []).length - 4 } more
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Red Flags Alert — parity with mobile CandidateCard */}
                  {cand.red_flags && cand.red_flags.length > 0 && (
                    <div className="mt-2.5 flex items-center gap-1.5 bg-rose-50 border border-rose-200 px-2.5 py-1.5 rounded-lg">
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                      <span className="text-[11px] text-rose-800 font-medium truncate">
                        Flag: {cand.red_flags[0]}
                      </span>
                    </div>
                  )}
                </div>

                {/* Card Action Buttons */}
                <div className="mt-5 pt-3.5 border-t border-slate-100 flex items-center justify-between gap-2">
                  <button
                    onClick={() => setInspectedCandidate(cand)}
                    className="text-xs font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                  >
                    Rubric & Notes <ChevronRight className="w-3.5 h-3.5" />
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleSetStatus(cand.candidate_id, displayName, 'shortlisted')}
                      className={`p-1.5 rounded-lg border transition ${
                        status === 'shortlisted' 
                          ? 'bg-emerald-600 text-white border-emerald-600' 
                          : 'bg-white border-slate-200 text-slate-500 hover:text-emerald-600 hover:border-emerald-200'
                      }`}
                      title="Shortlist"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleSetStatus(cand.candidate_id, displayName, 'offered')}
                      className={`p-1.5 rounded-lg border transition ${
                        status === 'offered' 
                          ? 'bg-indigo-600 text-white border-indigo-600' 
                          : 'bg-white border-slate-200 text-slate-500 hover:text-indigo-600 hover:border-indigo-200'
                      }`}
                      title="Offer"
                    >
                      <Award className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleStageTransition(cand, 'rejected')}
                      className={`p-1.5 rounded-lg border transition cursor-pointer ${
                        status === 'rejected' 
                          ? 'bg-rose-600 text-white border-rose-600' 
                          : 'bg-white border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-200'
                      }`}
                      title="Reject"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Table View */
        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                <tr>
                  <th className="pl-5 pr-2 py-4 w-10">
                    <button
                      type="button"
                      onClick={toggleSelectAllFiltered}
                      aria-label="Select all filtered candidates"
                      className={`w-4 h-4 rounded border flex items-center justify-center transition cursor-pointer ${
                        filteredCandidates.length > 0 &&
                        filteredCandidates.every((c) => selectedIds.has(c.candidate_id))
                          ? 'bg-indigo-600 border-indigo-600 text-white'
                          : 'border-slate-300 bg-white hover:border-indigo-400'
                      }`}
                    >
                      {filteredCandidates.length > 0 &&
                        filteredCandidates.every((c) => selectedIds.has(c.candidate_id)) && (
                          <Check className="w-3 h-3" />
                        )}
                    </button>
                  </th>
                  <th className="px-4 py-4">Candidate</th>
                  <th className="px-4 py-4">Fit Score</th>
                  <th className="px-4 py-4">Experience</th>
                  <th className="px-4 py-4">Top Skills</th>
                  <th className="px-4 py-4">Stage</th>
                  <th className="px-6 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredCandidates.map((cand) => {
                  const displayName = maskName(cand.name, cand.candidate_id);
                  const status = getEffectiveStatus(cand);
                  const stageMeta = getStageMeta(status);
                  const score = Math.round(cand.match_score || 0);
                  const isSelected = selectedIds.has(cand.candidate_id);

                  return (
                    <tr key={cand.candidate_id} className={`transition ${isSelected ? 'bg-indigo-50/40' : 'hover:bg-slate-50/70'}`}>
                      <td className="pl-5 pr-2 py-4">
                        <button
                          type="button"
                          onClick={() => toggleSelectCandidate(cand.candidate_id)}
                          aria-label={`Select ${displayName}`}
                          className={`w-4 h-4 rounded border flex items-center justify-center transition cursor-pointer ${
                            isSelected
                              ? 'bg-indigo-600 border-indigo-600 text-white'
                              : 'border-slate-300 bg-white hover:border-indigo-400'
                          }`}
                        >
                          {isSelected && <Check className="w-3 h-3" />}
                        </button>
                      </td>
                      <td className="px-4 py-4">
                        <div 
                          onClick={() => setInspectedCandidate(cand)}
                          className="flex items-center gap-3 cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-700 font-bold flex items-center justify-center shrink-0">
                            {displayName.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <span className="font-bold text-slate-900 block hover:text-indigo-600 transition">
                              {displayName}
                            </span>
                            <span className="text-[11px] text-slate-400 block truncate max-w-xs">
                              {cand.headline || cand.location || 'Profile'}
                            </span>
                            <span className="flex items-center gap-1 mt-1">
                              {(cand as any).consent_version && (
                                <span className="inline-flex items-center gap-1 bg-blue-50 border border-blue-200/80 text-blue-700 text-[9px] font-bold px-1.5 py-0.5 rounded-full">
                                  <ShieldCheck className="w-2.5 h-2.5" /> Consent
                                </span>
                              )}
                              {cand.knockout_evaluation?.status === 'flagged' && (
                                <span
                                  title={cand.knockout_evaluation.failed_reasons.join(' · ')}
                                  className="inline-flex items-center gap-1 bg-amber-50 border border-amber-200 text-amber-800 text-[9px] font-bold px-1.5 py-0.5 rounded-full"
                                >
                                  <ShieldAlert className="w-2.5 h-2.5" /> Gate
                                </span>
                              )}
                              {cand.red_flags && cand.red_flags.length > 0 && (
                                <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 text-rose-700 text-[9px] font-bold px-1.5 py-0.5 rounded-full">
                                  <AlertTriangle className="w-2.5 h-2.5" /> Flag
                                </span>
                              )}
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-4 font-black">
                        <span className={`${score >= 80 ? 'text-emerald-600' : score >= 60 ? 'text-amber-600' : 'text-slate-600'}`}>
                          {score}%
                        </span>
                      </td>

                      <td className="px-4 py-4 text-slate-700 font-medium">
                        {cand.experience_years ? `${cand.experience_years.toFixed(1)} yrs` : 'N/A'}
                      </td>

                      <td className="px-4 py-4">
                        <div className="flex flex-wrap gap-1 max-w-xs">
                          {(cand.matched_skills || cand.skills || []).slice(0, 3).map((s, idx) => (
                            <span key={idx} className="bg-slate-100 text-slate-700 text-[10px] px-2 py-0.5 rounded-md font-medium">
                              {s}
                            </span>
                          ))}
                        </div>
                      </td>

                      <td className="px-4 py-4">
                        <select
                          aria-label={`Stage for ${displayName}`}
                          value={status}
                          onChange={(e) =>
                            handleStageTransition(cand, e.target.value as CandidateStatus)
                          }
                          className={`text-[11px] font-bold px-2.5 py-1 rounded-full border cursor-pointer focus:outline-none ${stageMeta.badgeClass}`}
                        >
                          {PIPELINE_STAGE_LIST.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="px-6 py-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => setInspectedCandidate(cand)}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer"
                          >
                            Inspect
                          </button>
                          <button
                            onClick={() => handleSetStatus(cand.candidate_id, displayName, 'shortlisted')}
                            className={`p-1 rounded-lg transition cursor-pointer ${status === 'shortlisted' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-emerald-600'}`}
                            title="Shortlist"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleStageTransition(cand, 'rejected')}
                            className={`p-1 rounded-lg transition cursor-pointer ${status === 'rejected' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-rose-600'}`}
                            title="Reject"
                          >
                            <XCircle className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
       )}
      <AtsExportModal isOpen={showAtsExport} onClose={() => setShowAtsExport(false)} />
      <ShareShortlistModal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        activeSessionId={activeSessionId}
        candidates={candidates}
        initialSelectedIds={Array.from(selectedIds)}
        maskName={maskName}
      />
      <RejectionReasonModal
        isOpen={pendingReject !== null}
        targetLabel={
          pendingReject?.mode === 'single'
            ? maskName(pendingReject.candidate.name, pendingReject.candidate.candidate_id)
            : `${pendingReject?.candidateIds.length ?? 0} selected candidate(s)`
        }
        onCancel={() => setPendingReject(null)}
        onConfirm={confirmPendingReject}
      />
    </div>
  );
}
