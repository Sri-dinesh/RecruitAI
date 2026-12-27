'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { 
  CheckCircle2, 
  ArrowUpRight, 
  Clock, 
  AlertCircle,
  RefreshCw,
  Receipt
} from 'lucide-react';
import { fetchPaymentPlans, openRazorpayCheckout } from '@/lib/razorpay';
import { useAuth } from '@/context/AuthContext';
import { useRecruitment } from '@/context/RecruitmentContext';

interface PricingTier {
  id: string;
  name: string;
  priceInr: string;
  priceUsd: string;
  quota: number;
  featured?: boolean;
  features: string[];
}

const TIERS: PricingTier[] = [
  {
    id: 'starter',
    name: 'Starter Recruiter',
    priceInr: '₹1,499',
    priceUsd: '~$18',
    quota: 50,
    features: [
      '50 Candidate Resume Parses/mo',
      '5 Active Job Campaigns',
      'Automated Interview Outreach via Email',
      'Basic Analytics & Blind Hiring Mode',
    ],
  },
  {
    id: 'pro',
    name: 'Pro Recruiter',
    priceInr: '₹3,999',
    priceUsd: '~$48',
    quota: 250,
    featured: true,
    features: [
      '250 Candidate Resume Parses/mo',
      'Unlimited Job Campaigns',
      'ATS Export (CSV, JSON, PDF)',
      'AI Copilot Chat Assistant',
      'Custom Rubrics & Scoring Criteria',
    ],
  },
  {
    id: 'agency',
    name: 'Agency / Growth',
    priceInr: '₹7,999',
    priceUsd: '~$96',
    quota: 1000,
    features: [
      '1,000 Candidate Resume Parses/mo',
      'Bulk Resume Zip Parsing',
      'Multi-seat Team Sharing',
      'Priority LLM Generation Speed',
      'Dedicated Support & Integrations',
    ],
  },
];

export const BillingTab: React.FC = () => {
  const { user, profile } = useAuth();
  const {
    creditsRemaining: liveCredits,
    planId: currentPlan,
    planQuota,
    currentPeriodEnd,
    creditTransactions: transactions,
    creditsLoading: loading,
    refreshCredits,
  } = useRecruitment();
  const [upgradingPlan, setUpgradingPlan] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [tiers, setTiers] = useState<PricingTier[]>(TIERS);

  const loadBillingData = useCallback(() => {
    void refreshCredits();
  }, [refreshCredits]);

  useEffect(() => {
    void refreshCredits();
    let cancelled = false;
    void fetchPaymentPlans().then((plans) => {
      if (cancelled || !plans || plans.length === 0) return;
      setTiers(
        plans.map((p) => {
          const fallback = TIERS.find((t) => t.id === p.id);
          return {
            id: p.id,
            name: p.name,
            priceInr: `₹${(p.amount / 100).toLocaleString('en-IN')}`,
            priceUsd: fallback?.priceUsd ?? '',
            quota: p.candidate_quota,
            featured: p.id === 'pro',
            features: p.features,
          };
        }),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [refreshCredits]);

  const handleUpgrade = (tierId: string) => {
    setUpgradingPlan(tierId);
    setMessage(null);

    openRazorpayCheckout({
      planId: tierId,
      userName: profile?.full_name || user?.user_metadata?.full_name || 'Recruiter',
      userEmail: user?.email || '',
      onSuccess: () => {
        setUpgradingPlan(null);
        setMessage({
          text: `Success! You are now subscribed to ${tierId.toUpperCase()}. Added candidate quota!`,
          type: 'success',
        });
        void refreshCredits();
      },
      onError: (err) => {
        setUpgradingPlan(null);
        if (!err.includes('dismissed') && !err.includes('cancelled')) {
          setMessage({ text: err, type: 'error' });
        }
      },
    });
  };

  const creditsRemaining = liveCredits ?? 10;
  const quotaPct = Math.min(100, Math.max(0, Math.round((creditsRemaining / Math.max(1, planQuota)) * 100)));
  const totalSpent = transactions
    .filter((tx) => tx.amount < 0)
    .reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
  const totalGranted = transactions
    .filter((tx) => tx.amount > 0)
    .reduce((sum, tx) => sum + tx.amount, 0);

  return (
    <div className="space-y-6">
      {/* Feedback Messages */}
      {message && (
        <div
          className={`p-4 rounded-xl border flex items-center gap-3 text-sm animate-in fade-in ${
            message.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {message.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600" />
          ) : (
            <AlertCircle className="w-5 h-5 shrink-0 text-rose-600" />
          )}
          <span>{message.text}</span>
        </div>
      )}

      {/* Overview Card: Active Plan & Credits Balance */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs uppercase tracking-wider font-semibold text-slate-400">Current Plan</span>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold uppercase bg-brand-primary/10 text-brand-primary">
                {currentPlan}
              </span>
            </div>
            <h2 className="text-xl font-bold text-slate-900 mt-1 capitalize">
              {currentPlan === 'free' ? 'Free Community Tier' : `${currentPlan} Recruiter`}
            </h2>
            {currentPeriodEnd && (
              <p className="text-xs text-slate-500 mt-1 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                Renews on {new Date(currentPeriodEnd).toLocaleDateString()}
              </p>
            )}
          </div>

          <div className="flex flex-col sm:items-end">
            <span className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Evaluation Quota</span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-3xl font-extrabold text-slate-900">{creditsRemaining}</span>
              <span className="text-xs text-slate-500 font-medium">/ {planQuota} credits available</span>
            </div>
            <span className="text-[11px] text-slate-400 mt-0.5">1 credit = 1 screening, evaluation, outreach, or AI prep kit</span>
          </div>
        </div>

        {/* Quota Gauge */}
        <div className="mt-4 pt-2">
          <div className="flex justify-between text-xs text-slate-600 mb-1.5">
            <span className="font-medium">Quota Health ({quotaPct}%)</span>
            <span
              className={`font-semibold ${
                creditsRemaining === 0
                  ? 'text-rose-600'
                  : quotaPct <= 30
                  ? 'text-amber-600'
                  : 'text-emerald-600'
              }`}
            >
              {creditsRemaining === 0 ? 'Exhausted' : quotaPct <= 30 ? 'Low' : 'Healthy'}
            </span>
          </div>
          <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-500 rounded-full ${
                creditsRemaining === 0
                  ? 'bg-rose-500'
                  : quotaPct <= 30
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
              }`}
              style={{
                width: `${creditsRemaining === 0 ? 0 : Math.max(6, quotaPct)}%`,
              }}
            />
          </div>
        </div>
      </div>

      {/* Available Plans Grid */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Upgrade or Change Plan</h3>
            <p className="text-xs text-slate-500">Pick a tier to expand your candidate screening capacity.</p>
          </div>
          <button
            type="button"
            onClick={loadBillingData}
            disabled={loading}
            className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
            title="Refresh status"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {tiers.map((tier) => {
            const isCurrent = currentPlan.toLowerCase() === tier.id.toLowerCase();
            const isUpgrading = upgradingPlan === tier.id;

            return (
              <div
                key={tier.id}
                className={`relative bg-white rounded-2xl border p-4 sm:p-5 flex flex-col justify-between transition-all ${
                  tier.featured
                    ? 'border-brand-primary shadow-sm ring-1 ring-brand-primary/20'
                    : 'border-slate-200/80 hover:border-slate-300'
                }`}
              >
                {tier.featured && (
                  <span className="absolute -top-2.5 left-5 bg-brand-primary text-white text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-xs">
                    Popular
                  </span>
                )}

                <div>
                  <div className="flex justify-between items-baseline gap-2">
                    <h4 className="font-bold text-slate-900 text-sm">{tier.name}</h4>
                    <span className="text-xs text-slate-400 shrink-0 whitespace-nowrap">{tier.priceUsd}/mo</span>
                  </div>

                  <div className="mt-3 flex items-baseline gap-1 flex-wrap">
                    <span className="text-2xl font-black text-slate-900">{tier.priceInr}</span>
                    <span className="text-xs text-slate-500 font-medium whitespace-nowrap">/month</span>
                  </div>
                  <p className="text-[11px] text-brand-primary font-semibold mt-1">
                    +{tier.quota} candidate evaluations/mo
                  </p>

                  <ul className="mt-4 space-y-2 border-t border-slate-100 pt-4">
                    {tier.features.map((feature) => (
                      <li key={feature} className="flex items-start gap-2 text-xs text-slate-600">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 mt-0.5 shrink-0" />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-6 pt-2">
                  <button
                    type="button"
                    disabled={isCurrent || upgradingPlan !== null}
                    onClick={() => handleUpgrade(tier.id)}
                    className={`w-full py-2 px-3 rounded-xl font-semibold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      isCurrent
                        ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                        : tier.featured
                        ? 'bg-brand-primary text-white hover:bg-slate-800 shadow-xs'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                    }`}
                  >
                    {isUpgrading ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : isCurrent ? (
                      'Current Active Plan'
                    ) : (
                      <>
                        <span>Upgrade to {tier.name.split(' ')[0]}</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Credit Ledger / Audit History */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Receipt className="w-4 h-4 text-brand-primary" />
            <h3 className="text-sm font-bold text-slate-900">Credit Usage &amp; Audit Ledger</h3>
          </div>
          <span className="text-[11px] text-slate-400 font-medium">
            {transactions.length} event{transactions.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
              Available
            </span>
            <span className="text-base font-extrabold text-slate-900">{creditsRemaining}</span>
          </div>
          <div className="p-3 rounded-xl bg-rose-50/50 border border-rose-200/70">
            <span className="text-[10px] font-bold uppercase tracking-wider text-rose-500 block">
              Total Spent
            </span>
            <span className="text-base font-extrabold text-rose-700">{totalSpent}</span>
          </div>
          <div className="p-3 rounded-xl bg-emerald-50/50 border border-emerald-200/70">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 block">
              Total Granted
            </span>
            <span className="text-base font-extrabold text-emerald-700">+{totalGranted}</span>
          </div>
        </div>

        {transactions.length === 0 ? (
          <p className="text-xs text-slate-400 py-3 text-center">No credit spend or top-ups recorded yet.</p>
        ) : (
          <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto custom-scrollbar">
            {transactions.slice(0, 50).map((tx) => (
              <div key={tx.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded ${
                        tx.amount > 0
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-slate-100 text-slate-600 border border-slate-200'
                      }`}
                    >
                      {tx.amount > 0 ? 'Added' : 'Spent'}
                    </span>
                    <p className="font-medium text-slate-800 truncate">{tx.reason}</p>
                  </div>
                  <p className="text-[10px] text-slate-400 mt-0.5">{new Date(tx.created_at).toLocaleString()}</p>
                </div>
                <div className="text-right shrink-0">
                  <span
                    className={`font-bold ${
                      tx.amount > 0 ? 'text-emerald-600' : 'text-rose-600'
                    }`}
                  >
                    {tx.amount > 0 ? `+${tx.amount}` : tx.amount} credit{Math.abs(tx.amount) === 1 ? '' : 's'}
                  </span>
                  <p className="text-[10px] text-slate-400">Balance: {tx.balance_after}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
