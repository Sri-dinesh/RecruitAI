'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/context/AuthContext';
import { fetchWithAuth, downloadPdfReport } from '@/lib/apiClient';
import {
  getActiveSessionId,
  setActiveSessionId,
  getStoredCandidateStatuses,
  setStoredCandidateStatuses,
  getStoredEvalNotes,
  setStoredEvalNotes,
  getStoredBlindMode,
  setStoredBlindMode,
  clearAllRecruitAIStorage,
  getOfflineMutationsQueue,
  clearOfflineMutationsQueue,
  enqueueOfflineMutation,
} from '@/lib/sessionStorage';

export type CandidateStatus =
  | 'new'
  | 'shortlisted'
  | 'interview_scheduled'
  | 'interviewed'
  | 'offered'
  | 'rejected'
  | 'withdrawn';

export interface RecruiterNote {
  id: string;
  content: string;
  author: string;
  created_at: string;
}

export interface StageHistoryEntry {
  from: string;
  to: string;
  actor: string;
  reason?: string;
  at: string;
}

export interface RubricWeights {
  technical: number;
  experience: number;
  architecture: number;
  leadership: number;
  education: number;
}

export interface KnockoutRules {
  min_experience_years: number | null;
  must_have_skills: string[];
  location_keywords: string[];
  min_match_score: number | null;
}

export interface KnockoutCheck {
  rule: 'min_experience_years' | 'must_have_skills' | 'location_keywords' | 'min_match_score';
  label: string;
  passed: boolean;
  detail: string;
}

export interface KnockoutEvaluation {
  status: 'passed' | 'flagged';
  passed: boolean;
  checks: KnockoutCheck[];
  failed_reasons: string[];
}

export interface ScoreBreakdown {
  technical_score: number;
  experience_score: number;
  architecture_score: number;
  leadership_score: number;
  education_score: number;
  total_score: number;
  weights?: RubricWeights;
}

export interface SkillEvidenceSnippet {
  skill: string;
  matched_term: string;
  excerpt: string;
  char_start: number;
  char_end: number;
}

export interface RubricRevision {
  version: number;
  at: string;
  actor: string;
  weights: RubricWeights;
  knockout_rules: KnockoutRules;
  note: string | null;
}

export interface ScreeningAnswer {
  question_id: string;
  prompt: string;
  type: 'text' | 'yes_no' | 'number';
  answer: string;
}

export type ScorecardDecision = 'strong_hire' | 'hire' | 'no_hire' | 'strong_no_hire';

export interface ScorecardRatings {
  technical_depth: number;
  problem_solving: number;
  architecture: number;
  communication: number;
  culture_collaboration: number;
}

export interface InterviewScorecard {
  id: string;
  interviewer_name: string;
  interviewer_email: string;
  decision: ScorecardDecision;
  ratings: ScorecardRatings;
  strengths: string[];
  concerns: string[];
  summary: string;
  submitted_at: string;
  updated_at: string;
}

export interface ScorecardCalibrationSummary {
  count: number;
  avg_overall: number;
  avg_decision_score: number;
  avg_by_competency: ScorecardRatings;
  decision_counts: Record<ScorecardDecision, number>;
  consensus_label:
    | 'Pending'
    | 'Strong Hire'
    | 'Hire'
    | 'Split Panel'
    | 'No Hire'
    | 'Strong No Hire';
  disagreement_detected: boolean;
  disagreement_reasons: string[];
}

export interface HiringManagerFeedback {
  id: string;
  review_link_id: string;
  link_label: string;
  reviewer_name: string;
  reviewer_email: string;
  decision: 'approve' | 'hold' | 'reject';
  comment: string;
  submitted_at: string;
  updated_at: string;
}

export interface Candidate {
  candidate_id: string;
  name: string;
  raw_text?: string;
  match_score?: number;
  matched_skills?: string[];
  gaps?: string[];
  experience_years?: number;
  red_flags?: string[];
  email?: string;
  phone?: string;
  location?: string;
  headline?: string;
  summary?: string;
  skills?: string[];
  work_experience?: string[];
  education?: string[];
  certifications?: string[];
  links?: string[];
  languages?: string[];
  consent_at?: string | null;
  consent_version?: string | null;
  source?: string | null;
  status?: CandidateStatus;
  recruiter_notes?: RecruiterNote[];
  stage_history?: StageHistoryEntry[];
  rejection_reason?: string | null;
  status_updated_at?: string | null;
  score_breakdown?: ScoreBreakdown | null;
  knockout_evaluation?: KnockoutEvaluation | null;
  skill_evidence?: SkillEvidenceSnippet[];
  rubric_version?: number | null;
  screening_answers?: ScreeningAnswer[];
  linkedin_url?: string | null;
  hm_feedback?: HiringManagerFeedback[];
  scorecard_calibration?: ScorecardCalibrationSummary | null;
}

export interface JobDescription {
  role: string;
  required_skills: string[];
  experience_years: number;
  tone: string;
  raw_text?: string;
  company_name?: string;
  department?: string;
  location?: string;
  employment_type?: string;
  salary_range?: string;
  education_requirements?: string;
  preferred_skills?: string[];
  responsibilities?: string[];
  qualifications?: string[];
  benefits?: string[];
  industry?: string;
  summary?: string;
  rubric_weights?: RubricWeights;
  knockout_rules?: KnockoutRules;
  rubric_version?: number;
  rubric_updated_at?: string;
  rubric_history?: RubricRevision[];
}

export interface InterviewPrepQuestion {
  category: 'technical' | 'gap_probe' | 'behavioral' | 'red_flag';
  question: string;
  rationale: string;
  strong_signal: string;
  weak_signal: string;
}

export interface InterviewPrepPhase {
  phase: string;
  minutes: number;
  goal: string;
}

export interface InterviewPrepKit {
  summary: string;
  round_title: string;
  duration_minutes: number;
  focus_areas: string[];
  time_allocation: InterviewPrepPhase[];
  questions: InterviewPrepQuestion[];
  generated_with: 'llm' | 'fallback';
  generated_at: string;
}

export interface ScheduledInterview {
  id?: string | null;
  candidate_id?: string | null;
  candidate_name: string;
  candidate_email?: string | null;
  slot: string;
  scheduled_at?: string | null;
  duration_minutes?: number;
  status?: 'scheduled' | 'completed' | 'cancelled' | 'no_show';
  round_title?: string | null;
  notes?: string;
  prep_kit?: InterviewPrepKit | null;
  invite_sent_at?: string | null;
  scorecards?: InterviewScorecard[];
  calibration?: ScorecardCalibrationSummary | null;
  booked_at?: string;
  mode?: string;
  meeting_link?: string;
  feedback?: string;
}

import { Message, ChatMessage } from '@/types/chat';
export type { Message, ChatMessage };

export interface Session {
  id: string;
  title: string;
  created_at?: string;
  jd_structured?: JobDescription | null;
  resumes?: Candidate[];
  last_shortlist?: Candidate[] | null;
  pending_confirmation?: any;
  last_intent?: string | null;
  scheduled_interviews?: ScheduledInterview[] | null;
  conversation_history?: Message[] | null;
}

export interface CreditTransactionItem {
  id: string;
  user_id?: string;
  amount: number;
  balance_after: number;
  reason: string;
  created_at: string;
}

export interface SubscriptionStatusSummary {
  user_id: string;
  plan_id: string;
  status: string;
  credits_remaining: number;
  current_period_end?: string | null;
}

export const PLAN_QUOTAS: Record<string, number> = {
  free: 10,
  starter: 50,
  pro: 250,
  agency: 1000,
};

interface RecruitmentContextType {
  sessions: Session[];
  activeSessionId: string | null;
  activeSession: Session | null;
  jd: JobDescription | null;
  candidates: Candidate[];
  candidateStatuses: Record<string, CandidateStatus>;
  scheduledInterviews: ScheduledInterview[];
  isBlindHiring: boolean;
  creditsRemaining: number | null;
  planId: string;
  planQuota: number;
  currentPeriodEnd: string | null;
  creditTransactions: CreditTransactionItem[];
  creditsLoading: boolean;
  refreshCredits: () => Promise<void>;
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  apiConnected: boolean;
  loading: boolean;
  evalNotes: Record<string, { tech: number; comm: number; notes: string }>;
  inspectedCandidate: Candidate | null;
  setInspectedCandidate: (cand: Candidate | null) => void;
  setActiveSessionId: (id: string) => Promise<void>;
  createSession: () => Promise<string | null>;
  deleteSession: (id: string) => Promise<void>;
  renameSession: (sessionId: string, newTitle: string) => Promise<void>;
  uploadJd: (file?: File, text?: string) => Promise<{ success: boolean; jd?: JobDescription; error?: string }>;
  uploadResumes: (files: File[]) => Promise<{ success: boolean; count?: number; error?: string }>;
  handleSetStatus: (
    candidateId: string,
    statusOrName: CandidateStatus | string,
    maybeStatus?: CandidateStatus,
    options?: { reason?: string; force?: boolean }
  ) => Promise<void>;
  handleBulkSetStatus: (
    candidateIds: string[],
    status: CandidateStatus,
    reason?: string
  ) => Promise<void>;
  handleAddNote: (candidateId: string, content: string) => Promise<RecruiterNote | null>;
  setIsBlindHiring: (val: boolean) => void;
  saveEvalNotes: (candidateId: string, notes: { tech: number; comm: number; notes: string }) => void;
  refreshData: () => Promise<void>;
  resetAllData: () => Promise<{ success: boolean; error?: string }>;
  maskName: (name: string, candidateId?: string) => string;
  maskEmail: (email?: string, candidateId?: string) => string;
  maskPhone: (phone?: string) => string;
  exportPdfReport: () => Promise<string>;
}

const RecruitmentContext = createContext<RecruitmentContextType | undefined>(undefined);

export function RecruitmentProvider({ children }: { children: React.ReactNode }) {
  const { user, profile } = useAuth();
  const queryClient = useQueryClient();

  const [activeSessionId, setActiveSessionIdState] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isBlindHiring, setIsBlindHiringState] = useState<boolean>(() => {
    const saved = getStoredBlindMode();
    if (saved !== null) {
      return saved;
    }
    return false; // Standard Mode is strictly default (blind mode OFF, all candidate names visible)
  });
  const [isMutating, setIsMutating] = useState(false);
  const [optimisticStatuses, setOptimisticStatuses] = useState<Record<string, CandidateStatus>>({});
  const [evalNotes, setEvalNotes] = useState<Record<string, { tech: number; comm: number; notes: string }>>({});
  const [inspectedCandidate, setInspectedCandidate] = useState<Candidate | null>(null);

  // Recruiter manual toggle for Blind / Standard Mode
  // Standard Mode (false) is default. Setting is persisted to localStorage & synced to backend.
  // The option will NOT change unless the user manually changes it.
  const setIsBlindHiring = useCallback((val: boolean) => {
    setIsBlindHiringState(val);
    setStoredBlindMode(val);

    fetchWithAuth('/api/users/me', {
      method: 'PATCH',
      body: JSON.stringify({
        preferences: {
          blind_mode_default: val,
        },
      }),
    }).catch((err) => {
      console.warn('[RecruitmentContext] Failed to sync blind mode preference to backend:', err);
    });
  }, []);

  // Sync initial blind hiring from recruiter profile ONLY if user has not already chosen a setting locally
  useEffect(() => {
    const localChoice = getStoredBlindMode();
    if (localChoice !== null) {
      // User's manual selection in local storage is authoritative; do not overwrite!
      return;
    }
    if (profile?.preferences?.blind_mode_default !== undefined) {
      const serverPref = profile.preferences.blind_mode_default === true;
      setIsBlindHiringState(serverPref);
      setStoredBlindMode(serverPref);
    }
  }, [profile?.preferences?.blind_mode_default]);

  // Load eval notes from typed sessionStorage (ARCH-7)
  useEffect(() => {
    const saved = getStoredEvalNotes();
    if (Object.keys(saved).length > 0) {
      setEvalNotes(saved);
    }
  }, []);

  const saveEvalNotes = useCallback((candidateId: string, notes: { tech: number; comm: number; notes: string }) => {
    setEvalNotes((prev) => {
      const updated = { ...prev, [candidateId]: notes };
      setStoredEvalNotes(updated);
      return updated;
    });
  }, []);

  // 1. Health check query with TanStack Query (UI-1)
  const healthQuery = useQuery<boolean>({
    queryKey: ['health'],
    queryFn: async () => {
      try {
        const res = await fetchWithAuth('/api/health');
        return res.ok;
      } catch {
        return false;
      }
    },
    staleTime: 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });

  const apiConnected = healthQuery.data ?? false;

  // 2. Sessions list query with TanStack Query (UI-1) - polls every 8s for new sessions from mobile
  const sessionsQuery = useQuery<Session[]>({
    queryKey: ['sessions'],
    queryFn: async () => {
      const res = await fetchWithAuth('/api/sessions');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return Array.isArray(data) ? data : (data.sessions || []);
    },
    staleTime: 4_000,
    refetchInterval: 8_000,
    retry: 2,
    refetchOnWindowFocus: true,
  });

  const sessions = useMemo(() => sessionsQuery.data || [], [sessionsQuery.data]);

  // 3. Active Session detail query with TanStack Query (UI-1) - polls every 4s for cross-device real-time sync
  const sessionDetailQuery = useQuery<Session>({
    queryKey: ['session', activeSessionId],
    queryFn: async () => {
      if (!activeSessionId) throw new Error('No active session ID');
      const res = await fetchWithAuth(`/api/sessions/${activeSessionId}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    },
    enabled: !!activeSessionId,
    staleTime: 2_000,
    refetchInterval: 4_000,
    retry: 2,
    refetchOnWindowFocus: true,
  });

  const activeSessionData = sessionDetailQuery.data || null;

  const paymentStatusQuery = useQuery<SubscriptionStatusSummary>({
    queryKey: ['payment-status'],
    queryFn: async () => {
      const res = await fetchWithAuth('/api/payments/status');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });

  const creditTransactionsQuery = useQuery<CreditTransactionItem[]>({
    queryKey: ['credit-transactions'],
    queryFn: async () => {
      const res = await fetchWithAuth('/api/payments/transactions');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });

  const refreshCredits = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['payment-status'] }),
      queryClient.invalidateQueries({ queryKey: ['credit-transactions'] }),
    ]);
  }, [queryClient]);

  // Real-time synchronization: sync conversation history from active session into shared messages state
  useEffect(() => {
    if (activeSessionData?.conversation_history && activeSessionData.conversation_history.length > 0) {
      const serverHistory = activeSessionData.conversation_history as ChatMessage[];
      setMessages((prev) => {
        if (serverHistory.length !== prev.length) {
          return serverHistory;
        }
        if (prev.length > 0 && serverHistory.length > 0) {
          const lastPrev = prev[prev.length - 1];
          const lastServer = serverHistory[serverHistory.length - 1];
          if (lastPrev.content !== lastServer.content || lastPrev.role !== lastServer.role) {
            return serverHistory;
          }
        }
        return prev.length === 0 ? serverHistory : prev;
      });
    }
  }, [activeSessionData?.id, activeSessionData?.conversation_history]);

  // Derived state from active session query
  const jd: JobDescription | null = activeSessionData?.jd_structured || null;
  const candidates: Candidate[] = useMemo(() => {
    return activeSessionData?.resumes && Array.isArray(activeSessionData.resumes)
      ? activeSessionData.resumes
      : [];
  }, [activeSessionData?.resumes]);

  const scheduledInterviews: ScheduledInterview[] = useMemo(() => {
    return activeSessionData?.scheduled_interviews && Array.isArray(activeSessionData.scheduled_interviews)
      ? activeSessionData.scheduled_interviews
      : [];
  }, [activeSessionData?.scheduled_interviews]);

  // Merge backend statuses, sessionStorage cached statuses, and optimistic UI mutations
  const candidateStatuses: Record<string, CandidateStatus> = useMemo(() => {
    const backendStatuses: Record<string, CandidateStatus> = {};
    if (activeSessionData?.resumes && Array.isArray(activeSessionData.resumes)) {
      activeSessionData.resumes.forEach((c: any) => {
        if (c.status && c.status !== 'new' && c.candidate_id) {
          backendStatuses[c.candidate_id] = c.status as CandidateStatus;
        }
      });
    }

    const cachedStatuses = activeSessionId ? getStoredCandidateStatuses(activeSessionId) : {};
    return { ...cachedStatuses, ...backendStatuses, ...optimisticStatuses };
  }, [activeSessionData?.resumes, activeSessionId, optimisticStatuses]);

  // Select or switch active session ID
  const selectActiveSession = useCallback(async (sessionId: string) => {
    setActiveSessionId(sessionId);
    setActiveSessionIdState(sessionId);
    setOptimisticStatuses({});

    const cached = queryClient.getQueryData<Session>(['session', sessionId]);
    if (cached?.conversation_history && cached.conversation_history.length > 0) {
      setMessages(cached.conversation_history as ChatMessage[]);
    }

    await queryClient.prefetchQuery({
      queryKey: ['session', sessionId],
      queryFn: async () => {
        const res = await fetchWithAuth(`/api/sessions/${sessionId}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data.conversation_history && data.conversation_history.length > 0) {
          setMessages(data.conversation_history as ChatMessage[]);
        }
        return data;
      },
      staleTime: 2_000,
    });
  }, [queryClient]);

  // Create new session mutation
  const createSession = useCallback(async (): Promise<string | null> => {
    setIsMutating(true);
    try {
      const res = await fetchWithAuth('/api/sessions', { method: 'POST' });
      if (res.ok) {
        const newSession = await res.json();
        queryClient.setQueryData<Session[]>(['sessions'], (old = []) => [newSession, ...old]);
        await selectActiveSession(newSession.id);
        await queryClient.invalidateQueries({ queryKey: ['sessions'] });
        return newSession.id;
      }
    } catch (err) {
      console.warn('[RecruitmentContext] Error creating session:', err);
    } finally {
      setIsMutating(false);
    }
    return null;
  }, [queryClient, selectActiveSession]);

  const autoCreateAttemptedRef = useRef(false);

  // Automatic session resolution on initial sessions query completion
  useEffect(() => {
    if (sessionsQuery.isLoading || sessionsQuery.isError || !sessionsQuery.isSuccess) return;

    if (activeSessionId) {
      // If current active session is not in sessions list, fall back
      if (sessions.length > 0 && !sessions.some((s) => s.id === activeSessionId)) {
        selectActiveSession(sessions[0].id);
      }
      return;
    }

    const storedId = getActiveSessionId();
    if (storedId && sessions.some((s) => s.id === storedId)) {
      selectActiveSession(storedId);
    } else if (sessions.length > 0) {
      selectActiveSession(sessions[0].id);
    } else if (!isMutating && !autoCreateAttemptedRef.current) {
      // Auto-create initial default session at most once if workspace has none
      autoCreateAttemptedRef.current = true;
      createSession();
    }
  }, [
    sessionsQuery.isLoading,
    sessionsQuery.isError,
    sessionsQuery.isSuccess,
    sessions,
    activeSessionId,
    isMutating,
    selectActiveSession,
    createSession,
  ]);

  // Delete session
  const deleteSession = useCallback(async (sessionId: string) => {
    try {
      const res = await fetchWithAuth(`/api/sessions/${sessionId}`, { method: 'DELETE' });
      if (res.ok) {
        queryClient.setQueryData<Session[]>(['sessions'], (old = []) =>
          old.filter((s) => s.id !== sessionId)
        );
        await queryClient.invalidateQueries({ queryKey: ['sessions'] });
        if (activeSessionId === sessionId) {
          const remaining = sessions.filter((s) => s.id !== sessionId);
          if (remaining.length > 0) {
            await selectActiveSession(remaining[0].id);
          } else {
            await createSession();
          }
        }
      }
    } catch (err) {
      console.warn('[RecruitmentContext] Error deleting session:', err);
    }
  }, [activeSessionId, sessions, selectActiveSession, createSession, queryClient]);

  // Rename session (parity with mobile)
  const renameSession = useCallback(async (sessionId: string, newTitle: string) => {
    if (!newTitle.trim()) return;
    try {
      const res = await fetchWithAuth(`/api/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: newTitle.trim() }),
      });
      if (res.ok) {
        queryClient.setQueryData<Session[]>(['sessions'], (old = []) =>
          (old || []).map((s) => (s.id === sessionId ? { ...s, title: newTitle.trim() } : s))
        );
      }
    } catch (err) {
      console.warn('[RecruitmentContext] Error renaming session:', err);
    }
  }, [queryClient]);

  // Refresh active campaign data, sessions, and credit balance via TanStack Query invalidation
  const refreshData = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['sessions'] }),
      activeSessionId
        ? queryClient.invalidateQueries({ queryKey: ['session', activeSessionId] })
        : Promise.resolve(),
      refreshCredits(),
    ]);
  }, [queryClient, activeSessionId, refreshCredits]);

  // Reset all recruitment workspace data for a 100% fresh start
  const resetAllData = useCallback(async () => {
    setIsMutating(true);
    try {
      const res = await fetchWithAuth('/api/sessions/reset-all', { method: 'POST' });
      if (res.ok) {
        clearAllRecruitAIStorage();
        queryClient.removeQueries();
        setOptimisticStatuses({});
        setEvalNotes({});
        setActiveSessionIdState(null);
        await createSession();
        return { success: true };
      }
      const err = await res.json().catch(() => ({ detail: 'Reset failed' }));
      return { success: false, error: err.detail || 'Reset failed' };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Error resetting workspace data' };
    } finally {
      setIsMutating(false);
    }
  }, [createSession, queryClient]);

  // Upload JD (file or text)
  const uploadJd = useCallback(async (file?: File, text?: string) => {
    if (!activeSessionId) return { success: false, error: 'No active campaign' };
    setIsMutating(true);
    try {
      const formData = new FormData();
      formData.append('session_id', activeSessionId);

      if (file) {
        formData.append('file', file);
      } else if (text) {
        const textFile = new File([new Blob([text], { type: 'text/plain' })], 'job_description.txt');
        formData.append('file', textFile);
      } else {
        setIsMutating(false);
        return { success: false, error: 'No JD provided' };
      }

      const res = await fetchWithAuth(`/api/ingest/upload-jd?session_id=${activeSessionId}`, {
        method: 'POST',
        body: formData,
      });

      if (res.ok) {
        const data = await res.json();
        const parsedJd = data.jd_structured || data.job || data;
        await refreshData();
        return { success: true, jd: parsedJd };
      } else {
        const err = await res.json().catch(() => ({ detail: 'Upload failed' }));
        return { success: false, error: err.detail || 'Upload failed' };
      }
    } catch (err: any) {
      return { success: false, error: err?.message || 'Error uploading JD' };
    } finally {
      setIsMutating(false);
    }
  }, [activeSessionId, refreshData]);

  // Upload Resumes
  const uploadResumes = useCallback(async (files: File[]) => {
    if (!activeSessionId) return { success: false, error: 'No active campaign' };
    setIsMutating(true);
    try {
      const formData = new FormData();
      files.forEach((f) => formData.append('files', f));
      formData.append('session_id', activeSessionId);
      const res = await fetchWithAuth(`/api/ingest/upload?session_id=${activeSessionId}`, {
        method: 'POST',
        body: formData,
      });
      if (res.ok) {
        const data = await res.json();
        await refreshData();
        const successCount = Array.isArray(data)
          ? data.filter((item: { status?: string }) => item?.status === 'success').length
          : data.count || files.length;
        return { success: true, count: successCount };
      } else {
        const err = await res.json().catch(() => ({ detail: 'Upload failed' }));
        const msg =
          typeof err.detail === 'string'
            ? err.detail
            : err.detail?.message || 'Upload failed';
        await refreshCredits();
        return { success: false, error: msg };
      }
    } catch (err: any) {
      return { success: false, error: err?.message || 'Error uploading resumes' };
    } finally {
      setIsMutating(false);
    }
  }, [activeSessionId, refreshData]);

  // Set candidate status with optimistic UI update, rollback on failure, and backend API persistence (BUG-6)
  const handleSetStatus = useCallback(async (
    candidateId: string,
    statusOrName: CandidateStatus | string,
    maybeStatus?: CandidateStatus,
    options?: { reason?: string; force?: boolean }
  ) => {
    const status: CandidateStatus = (maybeStatus ?? statusOrName) as CandidateStatus;
    const previousStatus = candidateStatuses[candidateId];
    const nextStatus: CandidateStatus =
      !options?.force && previousStatus === status ? 'new' : status;

    // 1. Optimistic UI update
    setOptimisticStatuses((prev) => ({
      ...prev,
      [candidateId]: nextStatus,
    }));

    // 2. Cache in typed sessionStorage with timestamp for TTL expiration (ARCH-7)
    if (activeSessionId) {
      const currentMap: Record<string, CandidateStatus> = {
        ...candidateStatuses,
        [candidateId]: nextStatus,
      };
      setStoredCandidateStatuses(activeSessionId, currentMap);
    }

    // 3. Persist directly via free PATCH /candidates/:id/status (preserves rubric & credits)
    try {
      const payload = {
        status: nextStatus,
        session_id: activeSessionId || undefined,
        actor: 'human_recruiter',
        ...(options?.reason ? { reason: options.reason } : {}),
      };
      const res = await fetchWithAuth(`/api/candidates/${encodeURIComponent(candidateId)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error(`Server returned status ${res.status}`);
      }

      if (activeSessionId) {
        queryClient.invalidateQueries({ queryKey: ['session', activeSessionId] });
      }
    } catch (err) {
      console.error('[RecruitmentContext] Failed to persist candidate status, enqueuing offline mutation:', err);
      enqueueOfflineMutation({
        kind: 'status',
        candidateId,
        sessionId: activeSessionId || undefined,
        status: nextStatus,
        ...(options?.reason ? { reason: options.reason } : {}),
        timestamp: new Date().toISOString(),
      });
    }
  }, [candidateStatuses, activeSessionId, queryClient]);

  const handleBulkSetStatus = useCallback(async (
    candidateIds: string[],
    status: CandidateStatus,
    reason?: string
  ) => {
    const uniqueIds = Array.from(new Set(candidateIds)).filter(Boolean);
    if (uniqueIds.length === 0) return;

    setOptimisticStatuses((prev) => {
      const updated = { ...prev };
      uniqueIds.forEach((id) => {
        updated[id] = status;
      });
      return updated;
    });

    if (activeSessionId) {
      const currentMap = { ...candidateStatuses };
      uniqueIds.forEach((id) => {
        currentMap[id] = status;
      });
      setStoredCandidateStatuses(activeSessionId, currentMap);
    }

    try {
      const res = await fetchWithAuth('/api/candidates/status/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidate_ids: uniqueIds,
          status,
          session_id: activeSessionId || undefined,
          actor: 'human_recruiter',
          ...(reason ? { reason } : {}),
        }),
      });
      if (!res.ok) {
        throw new Error(`Server returned status ${res.status}`);
      }
      if (activeSessionId) {
        queryClient.invalidateQueries({ queryKey: ['session', activeSessionId] });
      }
    } catch (err) {
      console.error('[RecruitmentContext] Bulk status update failed, queuing offline:', err);
      uniqueIds.forEach((id) => {
        enqueueOfflineMutation({
          kind: 'status',
          candidateId: id,
          sessionId: activeSessionId || undefined,
          status,
          ...(reason ? { reason } : {}),
          timestamp: new Date().toISOString(),
        });
      });
    }
  }, [candidateStatuses, activeSessionId, queryClient]);

  const handleAddNote = useCallback(async (
    candidateId: string,
    content: string
  ): Promise<RecruiterNote | null> => {
    const trimmed = content.trim();
    if (!trimmed) return null;

    const res = await fetchWithAuth(`/api/candidates/${encodeURIComponent(candidateId)}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: trimmed,
        session_id: activeSessionId || undefined,
      }),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Failed to save note (HTTP ${res.status})`);
    }

    const data = await res.json();
    const note: RecruiterNote | null = data.note || null;
    const notesList: RecruiterNote[] = Array.isArray(data.recruiter_notes) ? data.recruiter_notes : [];

    if (activeSessionId) {
      queryClient.setQueryData<Session | undefined>(['session', activeSessionId], (prev) => {
        if (!prev || !Array.isArray(prev.resumes)) return prev;
        return {
          ...prev,
          resumes: prev.resumes.map((c) =>
            c.candidate_id === candidateId ? { ...c, recruiter_notes: notesList } : c
          ),
        };
      });
      queryClient.invalidateQueries({ queryKey: ['session', activeSessionId] });
    }

    setInspectedCandidate((prev) =>
      prev && prev.candidate_id === candidateId ? { ...prev, recruiter_notes: notesList } : prev
    );

    return note;
  }, [activeSessionId, queryClient]);

  // Replay offline status mutations when back online (parity with mobile)
  const flushOfflineMutations = useCallback(async () => {
    try {
      const queue = getOfflineMutationsQueue();
      if (!queue || queue.length === 0) return;
      for (const item of queue) {
        try {
          const isLegacyEvaluate =
            item.kind === 'evaluate' ||
            (item.kind === undefined && item.tech_score !== undefined && item.comm_score !== undefined);
          const res = isLegacyEvaluate
            ? await fetchWithAuth('/api/candidates/evaluate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  candidate_id: item.candidateId,
                  session_id: item.sessionId,
                  status: item.status || 'new',
                  tech_score: item.tech_score ?? 3,
                  comm_score: item.comm_score ?? 3,
                  notes: item.notes || `Replayed offline mutation (${item.timestamp})`,
                }),
              })
            : await fetchWithAuth(`/api/candidates/${encodeURIComponent(item.candidateId)}/status`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  status: item.status || 'new',
                  session_id: item.sessionId,
                  actor: 'human_recruiter',
                  ...(item.reason ? { reason: item.reason } : {}),
                }),
              });
          if (!res.ok) return; // still failing, retry later
        } catch {
          return;
        }
      }
      clearOfflineMutationsQueue();
    } catch {}
  }, []);

  useEffect(() => {
    if (apiConnected) {
      flushOfflineMutations();
    }
  }, [apiConnected, flushOfflineMutations]);

  useEffect(() => {
    const onFocus = () => {
      if (apiConnected) flushOfflineMutations();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [apiConnected, flushOfflineMutations]);

  // Masking helpers for Blind Mode
  const maskName = useCallback((name: string, candidateId?: string) => {
    if (!isBlindHiring) return name;
    if (candidateId) return `Candidate #${candidateId.slice(0, 4).toUpperCase()}`;
    return 'Candidate (Anonymous)';
  }, [isBlindHiring]);

  const maskEmail = useCallback((email?: string, candidateId?: string) => {
    if (!email) return 'No email provided';
    if (!isBlindHiring) return email;
    const cid = candidateId ? candidateId.slice(0, 4).toLowerCase() : 'cand';
    return `masked.${cid}@anonymous-candidate.org`;
  }, [isBlindHiring]);

  const maskPhone = useCallback((phone?: string) => {
    if (!phone) return 'No phone';
    if (!isBlindHiring) return phone;
    return '+1 (***) ***-****';
  }, [isBlindHiring]);

  const exportPdfReport = useCallback(async (): Promise<string> => {
    if (activeSessionId) {
      return await downloadPdfReport(activeSessionId);
    }
    return await downloadPdfReport(undefined, {
      jd: jd || undefined,
      candidates: candidates,
      shortlist: candidates.filter(c => candidateStatuses[c.candidate_id] === 'shortlisted'),
      evaluations: evalNotes,
      scheduled_interviews: scheduledInterviews,
      is_blind_mode: isBlindHiring,
      session_title: jd?.role ? `Hiring: ${jd.role}` : 'Executive Recruitment Assessment',
    });
  }, [activeSessionId, jd, candidates, candidateStatuses, evalNotes, scheduledInterviews, isBlindHiring]);

  const activeSession = sessions.find((s) => s.id === activeSessionId) || activeSessionData;
  const loading = sessionsQuery.isLoading || (!!activeSessionId && sessionDetailQuery.isLoading) || isMutating;
  const planId = paymentStatusQuery.data?.plan_id || 'free';
  const planQuota = PLAN_QUOTAS[planId.toLowerCase()] ?? 10;
  const creditsRemaining =
    typeof paymentStatusQuery.data?.credits_remaining === 'number'
      ? paymentStatusQuery.data.credits_remaining
      : null;
  const currentPeriodEnd = paymentStatusQuery.data?.current_period_end ?? null;
  const creditTransactions = Array.isArray(creditTransactionsQuery.data)
    ? creditTransactionsQuery.data
    : [];
  const creditsLoading = paymentStatusQuery.isFetching || creditTransactionsQuery.isFetching;

  return (
    <RecruitmentContext.Provider
      value={{
        sessions,
        activeSessionId,
        activeSession,
        jd,
        candidates,
        candidateStatuses,
        scheduledInterviews,
        isBlindHiring,
        creditsRemaining,
        planId,
        planQuota,
        currentPeriodEnd,
        creditTransactions,
        creditsLoading,
        refreshCredits,
        messages,
        setMessages,
        apiConnected,
        loading,
        evalNotes,
        inspectedCandidate,
        setInspectedCandidate,
        setActiveSessionId: selectActiveSession,
        createSession,
        deleteSession,
        renameSession,
        uploadJd,
        uploadResumes,
        handleSetStatus,
        handleBulkSetStatus,
        handleAddNote,
        setIsBlindHiring,
        saveEvalNotes,
        refreshData,
        resetAllData,
        maskName,
        maskEmail,
        maskPhone,
        exportPdfReport,
      }}
    >
      {children}
    </RecruitmentContext.Provider>
  );
}

export function useRecruitment() {
  const context = useContext(RecruitmentContext);
  if (!context) {
    throw new Error('useRecruitment must be used within a RecruitmentProvider');
  }
  return context;
}
