'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import {
  Briefcase,
  Building2,
  MapPin,
  Clock,
  DollarSign,
  UploadCloud,
  CheckCircle2,
  AlertCircle,
  FileText,
  Sparkles,
  ShieldCheck,
  X,
} from 'lucide-react';

const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL || '';

interface ScreeningQuestion {
  id: string;
  prompt: string;
  type: 'text' | 'yes_no' | 'number';
  required: boolean;
}

interface PublicJobDetails {
  job_id: string;
  role: string;
  company_name: string;
  department: string | null;
  location: string;
  employment_type: string;
  salary_range: string | null;
  experience_years: number;
  required_skills: string[];
  summary: string | null;
  responsibilities: string[];
  qualifications: string[];
  benefits: string[];
  custom_questions: ScreeningQuestion[];
  accepting_applications: boolean;
}

interface ApplicationReceipt {
  status: string;
  application_ref: string;
  role: string;
  company_name: string;
  submitted_at: string;
  confirmation_email_sent: boolean;
}

function extractDetail(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'detail' in data) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === 'string') return detail;
    if (detail && typeof detail === 'object' && 'message' in detail) {
      const msg = (detail as { message?: unknown }).message;
      if (typeof msg === 'string') return msg;
    }
  }
  return fallback;
}

function PublicApplyContent() {
  const params = useParams<{ jobId: string }>();
  const searchParams = useSearchParams();
  const jobId = typeof params?.jobId === 'string' ? params.jobId : '';
  const token = searchParams.get('k') || '';

  const [job, setJob] = useState<PublicJobDetails | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ApplicationReceipt | null>(null);

  useEffect(() => {
    if (!jobId || !token) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `${BACKEND_URL}/api/public/jobs/${encodeURIComponent(jobId)}?k=${encodeURIComponent(token)}`,
        );
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(
            extractDetail(data, 'This application link is unavailable or has expired.'),
          );
          setLoadState('error');
          return;
        }
        setJob(data as PublicJobDetails);
        setLoadState('ready');
      } catch {
        if (!cancelled) {
          setLoadError('Unable to reach the application server. Please try again shortly.');
          setLoadState('error');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [jobId, token]);

  const missingToken = !jobId || !token;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!resumeFile) {
      setSubmitError('Please attach your resume (PDF, DOCX, or TXT).');
      return;
    }
    if (resumeFile.size > 10 * 1024 * 1024) {
      setSubmitError('Resume file exceeds the 10 MB limit.');
      return;
    }
    if (!consent) {
      setSubmitError('Please confirm consent to data processing and screening to submit.');
      return;
    }

    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('token', token);
      formData.append('name', name.trim());
      formData.append('email', email.trim());
      if (phone.trim()) formData.append('phone', phone.trim());
      if (location.trim()) formData.append('location', location.trim());
      if (linkedinUrl.trim()) formData.append('linkedin_url', linkedinUrl.trim());
      formData.append('consent', 'true');
      formData.append('website', website);
      formData.append('answers_json', JSON.stringify(answers));
      formData.append('resume', resumeFile);

      const res = await fetch(
        `${BACKEND_URL}/api/public/jobs/${encodeURIComponent(jobId)}/apply?k=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          body: formData,
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubmitError(
          extractDetail(data, `Submission failed (HTTP ${res.status}). Please try again.`),
        );
        return;
      }
      setReceipt(data as ApplicationReceipt);
    } catch {
      setSubmitError('Network error while submitting your application. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (missingToken) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-sm space-y-3">
          <AlertCircle className="w-10 h-10 text-amber-500 mx-auto" />
          <h1 className="text-lg font-black text-slate-900">Invalid Application Link</h1>
          <p className="text-sm text-slate-500">
            This link appears to be incomplete. Please request the full application URL from the hiring team.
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
          <p className="text-xs font-semibold text-slate-500">Loading role details...</p>
        </div>
      </div>
    );
  }

  if (loadState === 'error' || !job) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-sm space-y-3">
          <AlertCircle className="w-10 h-10 text-rose-500 mx-auto" />
          <h1 className="text-lg font-black text-slate-900">Position Unavailable</h1>
          <p className="text-sm text-slate-500">{loadError}</p>
        </div>
      </div>
    );
  }

  if (receipt) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white rounded-3xl border border-emerald-200 p-8 sm:p-10 text-center shadow-sm space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-8 h-8 text-emerald-600" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-2xl font-black text-slate-900">Application Received</h1>
            <p className="text-sm text-slate-600">
              Thank you for applying for <strong>{receipt.role}</strong> at{' '}
              <strong>{receipt.company_name}</strong>.
            </p>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-slate-500 font-medium">Reference ID</span>
              <span className="font-mono font-bold text-slate-900">{receipt.application_ref}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500 font-medium">Submitted</span>
              <span className="font-semibold text-slate-700">
                {new Date(receipt.submitted_at).toLocaleString()}
              </span>
            </div>
            {receipt.confirmation_email_sent && (
              <p className="text-emerald-700 font-medium pt-1">
                A confirmation email has been sent to {email}.
              </p>
            )}
          </div>
          <p className="text-xs text-slate-400">
            The hiring team will review your profile carefully and reach out regarding next steps.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Minimal Public Header */}
      <header className="bg-white border-b border-slate-200/80">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <span className="text-sm font-black tracking-tight text-slate-900 truncate">
              {job.company_name}
            </span>
          </div>
          <span className="text-[11px] font-semibold text-slate-400 shrink-0">
            Careers Portal · RecruitAI
          </span>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left: Role Details */}
          <section className="lg:col-span-5 space-y-5">
            <div className="bg-white rounded-3xl border border-slate-200/80 p-6 shadow-xs space-y-4">
              <div>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-full">
                  <Briefcase className="w-3 h-3" /> Open Role
                </span>
                <h1 className="text-2xl font-black text-slate-900 mt-3 leading-tight">
                  {job.role}
                </h1>
                <p className="text-xs font-semibold text-slate-500 mt-1 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  {job.company_name}
                  {job.department ? ` · ${job.department}` : ''}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-slate-100 text-xs">
                <div className="flex items-center gap-1.5 text-slate-600">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{job.location}</span>
                </div>
                <div className="flex items-center gap-1.5 text-slate-600">
                  <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{job.employment_type}</span>
                </div>
                {job.experience_years > 0 && (
                  <div className="flex items-center gap-1.5 text-slate-600">
                    <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>{job.experience_years}+ yrs exp</span>
                  </div>
                )}
                {job.salary_range && (
                  <div className="flex items-center gap-1.5 text-slate-600">
                    <DollarSign className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="truncate">{job.salary_range}</span>
                  </div>
                )}
              </div>

              {job.summary && (
                <p className="text-xs text-slate-600 leading-relaxed pt-2 border-t border-slate-100">
                  {job.summary}
                </p>
              )}

              {job.required_skills.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Key Skills
                  </h2>
                  <div className="flex flex-wrap gap-1.5">
                    {job.required_skills.map((skill, idx) => (
                      <span
                        key={`${skill}-${idx}`}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-semibold"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {job.responsibilities.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Responsibilities
                  </h2>
                  <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
                    {job.responsibilities.slice(0, 6).map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              {job.qualifications.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Qualifications
                  </h2>
                  <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
                    {job.qualifications.slice(0, 6).map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              {job.benefits.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Benefits
                  </h2>
                  <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
                    {job.benefits.slice(0, 5).map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </section>

          {/* Right: Application Form */}
          <section className="lg:col-span-7">
            <form
              onSubmit={handleSubmit}
              className="bg-white rounded-3xl border border-slate-200/80 p-6 sm:p-8 shadow-xs space-y-5"
            >
              <div>
                <h2 className="text-lg font-black text-slate-900">Submit Your Application</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Takes less than 2 minutes. Fields marked * are required.
                </p>
              </div>

              {submitError && (
                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{submitError}</span>
                </div>
              )}

              {/* Hidden Anti-Spam Honeypot */}
              <div className="hidden" aria-hidden="true">
                <label htmlFor="website">Website</label>
                <input
                  id="website"
                  name="website"
                  type="text"
                  autoComplete="off"
                  tabIndex={-1}
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-1">
                  <span className="text-xs font-bold text-slate-700 block">Full Name *</span>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ada Lovelace"
                    className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-xs font-bold text-slate-700 block">Email Address *</span>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="ada@example.com"
                    className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-xs font-bold text-slate-700 block">Phone Number</span>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-xs font-bold text-slate-700 block">Current Location</span>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Bengaluru / Remote"
                    className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                  />
                </label>
              </div>

              <label className="space-y-1 block">
                <span className="text-xs font-bold text-slate-700 block">
                  LinkedIn or Portfolio URL
                </span>
                <input
                  type="url"
                  value={linkedinUrl}
                  onChange={(e) => setLinkedinUrl(e.target.value)}
                  placeholder="https://linkedin.com/in/..."
                  className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                />
              </label>

              {/* Resume Upload */}
              <div className="space-y-1.5">
                <span className="text-xs font-bold text-slate-700 block">Resume / CV *</span>
                {resumeFile ? (
                  <div className="flex items-center justify-between gap-3 p-3.5 bg-indigo-50/70 border border-indigo-200 rounded-2xl">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileText className="w-5 h-5 text-indigo-600 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 truncate">
                          {resumeFile.name}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {(resumeFile.size / 1024).toFixed(0)} KB
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setResumeFile(null)}
                      aria-label="Remove resume file"
                      className="p-1.5 rounded-lg hover:bg-white text-slate-500 hover:text-rose-600 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <label className="flex flex-col items-center justify-center p-6 border-2 border-dashed border-slate-200 hover:border-indigo-400 rounded-2xl bg-slate-50/70 hover:bg-indigo-50/30 transition cursor-pointer text-center">
                    <UploadCloud className="w-8 h-8 text-indigo-500 mb-2" />
                    <span className="text-xs font-bold text-slate-800">
                      Click to upload your resume
                    </span>
                    <span className="text-[11px] text-slate-400 mt-0.5">
                      PDF, DOCX, or TXT · Max 10 MB
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.doc,.txt"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) setResumeFile(file);
                      }}
                    />
                  </label>
                )}
              </div>

              {/* Dynamic Screening Questions */}
              {job.custom_questions.length > 0 && (
                <div className="space-y-4 pt-3 border-t border-slate-100">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                    Screening Questions
                  </h3>
                  {job.custom_questions.map((q) => {
                    const val = answers[q.id] ?? '';
                    return (
                      <div key={q.id} className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-700 block">
                          {q.prompt} {q.required && <span className="text-rose-500">*</span>}
                        </label>
                        {q.type === 'yes_no' ? (
                          <div className="flex gap-2">
                            {['Yes', 'No'].map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                                className={`px-4 py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                                  val === opt
                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-indigo-300'
                                }`}
                              >
                                {opt}
                              </button>
                            ))}
                          </div>
                        ) : q.type === 'number' ? (
                          <input
                            type="number"
                            required={q.required}
                            value={val}
                            onChange={(e) =>
                              setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                            }
                            className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                          />
                        ) : (
                          <textarea
                            rows={2}
                            required={q.required}
                            value={val}
                            onChange={(e) =>
                              setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                            }
                            className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-indigo-500"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* GDPR Consent */}
              <label className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span className="text-[11px] text-slate-600 leading-relaxed">
                  I consent to {job.company_name} processing my application and resume for this role,
                  including AI-assisted screening reviewed by human recruiters, under the{' '}
                  <Link href="/privacy" className="text-indigo-600 font-semibold underline">
                    Privacy Policy
                  </Link>
                  .
                </span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-bold shadow-sm flex items-center justify-center gap-2 transition cursor-pointer"
              >
                {submitting ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    Submitting Application...
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    Submit Application
                  </>
                )}
              </button>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}

export default function PublicApplyPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <PublicApplyContent />
    </Suspense>
  );
}
