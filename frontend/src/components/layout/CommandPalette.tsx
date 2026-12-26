'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  BarChart3,
  Briefcase,
  CalendarCheck,
  Columns2,
  Eye,
  EyeOff,
  FolderKanban,
  LayoutDashboard,
  Mail,
  Plus,
  Search,
  Settings,
  Sparkles,
  User,
  Users,
  X,
} from 'lucide-react';
import { useRecruitment } from '@/context/RecruitmentContext';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenBilling: () => void;
}

type CommandGroup = 'Actions' | 'Navigation' | 'Candidates' | 'Campaigns';

interface CommandItem {
  id: string;
  group: CommandGroup;
  label: string;
  subtitle?: string;
  keywords?: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  onSelect: () => void;
}

const GROUP_ORDER: CommandGroup[] = ['Actions', 'Navigation', 'Candidates', 'Campaigns'];

export default function CommandPalette({
  isOpen,
  onClose,
  onOpenSettings,
  onOpenBilling,
}: CommandPaletteProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const {
    candidates,
    sessions,
    activeSessionId,
    isBlindHiring,
    setIsBlindHiring,
    setActiveSessionId,
    setInspectedCandidate,
    createSession,
    maskName,
  } = useRecruitment();

  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => {
      setQuery('');
      setActiveIndex(0);
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  const commands = useMemo<CommandItem[]>(() => {
    const closeAnd = (fn: () => void) => () => {
      onClose();
      fn();
    };

    const navItems: CommandItem[] = [
      {
        id: 'nav-dashboard',
        group: 'Navigation',
        label: 'Mission Control',
        subtitle: 'Overview & pipeline snapshot',
        keywords: 'home overview dashboard',
        icon: LayoutDashboard,
        onSelect: closeAnd(() => router.push('/dashboard')),
      },
      {
        id: 'nav-candidates',
        group: 'Navigation',
        label: 'Talent Pool & Pipeline',
        subtitle: 'Screen, filter & move candidates',
        keywords: 'resumes shortlist kanban',
        icon: Users,
        onSelect: closeAnd(() => router.push('/dashboard/candidates')),
      },
      {
        id: 'nav-jobs',
        group: 'Navigation',
        label: 'Positions & Rubrics',
        subtitle: 'JDs, 5-pillar weights & portal',
        keywords: 'jd rubric reality check knockout portal',
        icon: Briefcase,
        onSelect: closeAnd(() => router.push('/dashboard/jobs')),
      },
      {
        id: 'nav-copilot',
        group: 'Navigation',
        label: 'AI Copilot Workspace',
        subtitle: 'Multi-agent recruiting assistant',
        keywords: 'chat assistant agent',
        icon: Sparkles,
        onSelect: closeAnd(() => router.push('/dashboard/copilot')),
      },
      {
        id: 'nav-compare',
        group: 'Navigation',
        label: 'Compare Matrix',
        subtitle: 'Side-by-side candidate evaluation',
        keywords: 'matrix decision memo',
        icon: Columns2,
        onSelect: closeAnd(() => router.push('/dashboard/compare')),
      },
      {
        id: 'nav-interviews',
        group: 'Navigation',
        label: 'Interview Pipeline',
        subtitle: 'Schedule, scorecards & .ics invites',
        keywords: 'calendar scorecard debrief',
        icon: CalendarCheck,
        onSelect: closeAnd(() => router.push('/dashboard/interviews')),
      },
      {
        id: 'nav-outreach',
        group: 'Navigation',
        label: 'Outreach & Dispatcher',
        subtitle: 'Draft & send candidate emails',
        keywords: 'email mail invite',
        icon: Mail,
        onSelect: closeAnd(() => router.push('/dashboard/outreach')),
      },
      {
        id: 'nav-analytics',
        group: 'Navigation',
        label: 'Analytics',
        subtitle: 'KPIs, skill demand & velocity',
        keywords: 'metrics charts reports',
        icon: BarChart3,
        onSelect: closeAnd(() => router.push('/analytics')),
      },
    ];

    const actionItems: CommandItem[] = [
      {
        id: 'act-new-campaign',
        group: 'Actions',
        label: 'Create New Campaign',
        subtitle: 'Start a fresh hiring session',
        keywords: 'new session job campaign add',
        icon: Plus,
        onSelect: closeAnd(() => {
          void createSession().then((id) => {
            if (id) router.push('/dashboard/jobs');
          });
        }),
      },
      {
        id: 'act-blind-mode',
        group: 'Actions',
        label: isBlindHiring ? 'Switch to Standard Mode' : 'Enable Blind Hiring Mode',
        subtitle: isBlindHiring
          ? 'Show candidate names & contact info'
          : 'Redact candidate names & demographic PII',
        keywords: 'bias privacy pii redact blind toggle',
        icon: isBlindHiring ? Eye : EyeOff,
        badge: isBlindHiring ? 'ON' : 'OFF',
        onSelect: closeAnd(() => setIsBlindHiring(!isBlindHiring)),
      },
      {
        id: 'act-billing',
        group: 'Actions',
        label: 'Open Billing & Credits',
        subtitle: 'View credit balance, ledger & plans',
        keywords: 'quota upgrade credits plan',
        icon: Sparkles,
        onSelect: closeAnd(onOpenBilling),
      },
      {
        id: 'act-settings',
        group: 'Actions',
        label: 'Open Settings',
        subtitle: 'Profile, thresholds & security',
        keywords: 'preferences account profile security',
        icon: Settings,
        onSelect: closeAnd(onOpenSettings),
      },
    ];

    const candidateItems: CommandItem[] = candidates.slice(0, 40).map((cand, idx) => {
      const displayName = isBlindHiring
        ? maskName(cand.name, cand.candidate_id)
        : cand.name;
      const scoreLabel =
        typeof cand.match_score === 'number' ? `${Math.round(cand.match_score)}%` : undefined;
      return {
        id: `cand-${cand.candidate_id || idx}`,
        group: 'Candidates',
        label: displayName,
        subtitle: cand.headline || (cand.skills ?? []).slice(0, 3).join(', ') || 'Candidate profile',
        // Never allow searching by real PII while Blind Mode is active.
        keywords: isBlindHiring
          ? (cand.skills ?? []).join(' ')
          : `${cand.name} ${cand.headline ?? ''} ${(cand.skills ?? []).join(' ')}`,
        icon: User,
        ...(scoreLabel ? { badge: scoreLabel } : {}),
        onSelect: closeAnd(() => {
          setInspectedCandidate(cand);
        }),
      };
    });

    const campaignItems: CommandItem[] = sessions.slice(0, 20).map((session) => ({
      id: `sess-${session.id}`,
      group: 'Campaigns',
      label: session.title || 'Untitled Campaign',
      subtitle:
        session.resumes !== undefined
          ? `${session.resumes.length} candidate(s)`
          : 'Switch campaign workspace',
      keywords: `session campaign ${session.title ?? ''}`,
      icon: FolderKanban,
      ...(session.id === activeSessionId ? { badge: 'Active' } : {}),
      onSelect: closeAnd(() => {
        void setActiveSessionId(session.id);
      }),
    }));

    return [...actionItems, ...navItems, ...candidateItems, ...campaignItems];
  }, [
    activeSessionId,
    candidates,
    createSession,
    isBlindHiring,
    maskName,
    onClose,
    onOpenBilling,
    onOpenSettings,
    router,
    sessions,
    setActiveSessionId,
    setInspectedCandidate,
    setIsBlindHiring,
  ]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      // Show compact defaults when empty so the palette stays scannable.
      return [
        ...commands.filter((c) => c.group === 'Actions'),
        ...commands.filter((c) => c.group === 'Navigation'),
        ...commands.filter((c) => c.group === 'Campaigns').slice(0, 4),
        ...commands.filter((c) => c.group === 'Candidates').slice(0, 5),
      ];
    }
    return commands.filter((item) => {
      const haystack = `${item.label} ${item.subtitle ?? ''} ${item.keywords ?? ''} ${item.group}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [commands, query]);

  const safeActiveIndex = filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  useEffect(() => {
    if (!isOpen) return;
    const activeItem = filtered[safeActiveIndex];
    if (activeItem) {
      itemRefs.current[activeItem.id]?.scrollIntoView({ block: 'nearest' });
    }
  }, [filtered, isOpen, safeActiveIndex]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((prev) =>
          filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
        );
      } else if (event.key === 'Enter') {
        const chosen = filtered[safeActiveIndex];
        if (chosen) {
          event.preventDefault();
          chosen.onSelect();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [filtered, isOpen, onClose, safeActiveIndex]);

  if (!isOpen) return null;

  const grouped = GROUP_ORDER.map((group) => ({
    group,
    items: filtered.filter((item) => item.group === group),
  })).filter((section) => section.items.length > 0);

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 px-4 pt-[12vh] backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Search Input */}
        <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3.5">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to a page, candidate, campaign, or action…"
            className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
            aria-label="Search commands"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Results */}
        <div className="max-h-[56vh] overflow-y-auto p-2 custom-scrollbar">
          {grouped.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-medium text-slate-600">No matches found</p>
              <p className="mt-1 text-xs text-slate-400">
                Try searching for a page, skill, campaign, or action.
              </p>
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="mb-2 last:mb-0">
                <div className="px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {section.group}
                </div>
                <div className="space-y-0.5">
                  {section.items.map((item) => {
                    runningIndex += 1;
                    const itemIdx = runningIndex;
                    const isActive = itemIdx === safeActiveIndex;
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          itemRefs.current[item.id] = el;
                        }}
                        type="button"
                        onMouseEnter={() => setActiveIndex(itemIdx)}
                        onClick={item.onSelect}
                        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-indigo-50 text-indigo-950'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                            isActive
                              ? 'border-indigo-200 bg-white text-indigo-600'
                              : 'border-slate-200 bg-slate-50 text-slate-500'
                          }`}
                        >
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold">{item.label}</span>
                          {item.subtitle && (
                            <span className="block truncate text-[11px] text-slate-400">
                              {item.subtitle}
                            </span>
                          )}
                        </span>
                        {item.badge && (
                          <span
                            className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold ${
                              isActive
                                ? 'bg-indigo-100 text-indigo-700'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer hints */}
        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-2 text-[11px] text-slate-400">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
                ↑↓
              </kbd>{' '}
              Navigate
            </span>
            <span>
              <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
                ↵
              </kbd>{' '}
              Select
            </span>
            <span>
              <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
                Esc
              </kbd>{' '}
              Close
            </span>
          </div>
          {isBlindHiring && (
            <span className="font-semibold text-amber-700">Blind Mode active</span>
          )}
        </div>
      </div>
    </div>
  );
}
