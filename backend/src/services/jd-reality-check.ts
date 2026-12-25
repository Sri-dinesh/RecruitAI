import type { Candidate } from '../schemas/candidate.js';
import type { JobDescription } from '../schemas/jd.js';
import { DEFAULT_KNOCKOUT_RULES, type KnockoutRules } from '../schemas/rubric.js';
import { evaluateKnockoutRules, matchSkillsAgainstText } from './matching.js';

export type SkillBottleneckSeverity = 'ok' | 'tight' | 'bottleneck';
export type FeasibilityVerdict = 'healthy' | 'tight' | 'unrealistic';

export interface SkillSupplyMetric {
  readonly skill: string;
  readonly matched_count: number;
  readonly total_candidates: number;
  readonly match_rate_pct: number;
  readonly exclusive_drop_count: number;
  readonly severity: SkillBottleneckSeverity;
}

export interface ExperienceCurvePoint {
  readonly years: number;
  readonly qualified_count: number;
  readonly qualified_pct: number;
  readonly unlock_gain_vs_current: number;
}

export interface KnockoutAttritionMetric {
  readonly rule:
    'min_experience_years' | 'must_have_skills' | 'location_keywords' | 'min_match_score';
  readonly label: string;
  readonly passed_count: number;
  readonly flagged_count: number;
  readonly flagged_pct: number;
}

export interface JdCompletenessField {
  readonly field:
    'salary_range' | 'location' | 'employment_type' | 'benefits' | 'summary' | 'responsibilities';
  readonly label: string;
  readonly present: boolean;
}

export interface JdRecommendation {
  readonly id: string;
  readonly type: 'move_skill_to_preferred' | 'lower_experience' | 'add_jd_field';
  readonly priority: 'high' | 'medium' | 'low';
  readonly message: string;
  readonly skill?: string;
  readonly suggested_experience_years?: number;
  readonly unlock_count?: number;
}

export interface JdRealityCheckReport {
  readonly feasibility_score: number;
  readonly verdict: FeasibilityVerdict;
  readonly total_candidates: number;
  readonly required_skills: readonly SkillSupplyMetric[];
  readonly experience: {
    readonly target_years: number;
    readonly pool_avg_years: number;
    readonly pool_median_years: number;
    readonly qualified_count: number;
    readonly underqualified_pct: number;
    readonly curve: readonly ExperienceCurvePoint[];
  };
  readonly knockout_attrition: readonly KnockoutAttritionMetric[];
  readonly completeness: {
    readonly present_count: number;
    readonly total_count: number;
    readonly fields: readonly JdCompletenessField[];
  };
  readonly recommendations: readonly JdRecommendation[];
}

const EXPERIENCE_THRESHOLDS = [0, 1, 2, 3, 4, 5, 6, 8, 10] as const;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function pct(count: number, total: number): number {
  if (total <= 0) return 0;
  return round1((count / total) * 100);
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return round1(sorted[mid] ?? 0);
  }
  return round1(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

/**
 * Pure deterministic JD feasibility & bottleneck analyzer.
 * Zero LLM calls (0 credits) and fully aligned with Milestone 3 synonym matching.
 */
export function analyzeJdRealityCheck(
  jd: JobDescription,
  candidates: readonly Candidate[],
  knockoutRules: KnockoutRules = DEFAULT_KNOCKOUT_RULES,
  candidateScores?: ReadonlyMap<string, number>,
): JdRealityCheckReport {
  const total = candidates.length;
  const reqSkills = jd.required_skills ?? [];
  const targetYears = Math.max(0, Number(jd.experience_years ?? 0));

  // 1. Per-skill supply & exclusive drop analysis
  const matchMatrix: boolean[][] = candidates.map((cand) =>
    reqSkills.map((skill) => {
      const res = matchSkillsAgainstText([skill], cand.skills ?? [], cand.raw_text ?? '');
      return res.matched.length > 0;
    }),
  );

  const skillMetrics: SkillSupplyMetric[] = reqSkills.map((skill, skillIdx) => {
    let matchedCount = 0;
    let exclusiveDropCount = 0;
    for (let candIdx = 0; candIdx < total; candIdx += 1) {
      const row = matchMatrix[candIdx]!;
      if (row[skillIdx]) {
        matchedCount += 1;
      } else {
        const matchesAllOthers =
          reqSkills.length <= 1 ? true : row.every((val, j) => j === skillIdx || val);
        if (matchesAllOthers) {
          exclusiveDropCount += 1;
        }
      }
    }
    const rate = pct(matchedCount, total);
    const severity: SkillBottleneckSeverity =
      total === 0 ? 'ok' : rate >= 50 ? 'ok' : rate >= 25 ? 'tight' : 'bottleneck';

    return {
      skill,
      matched_count: matchedCount,
      total_candidates: total,
      match_rate_pct: rate,
      exclusive_drop_count: exclusiveDropCount,
      severity,
    };
  });

  // 2. Experience supply curve
  const yearsList = candidates.map((c) => Math.max(0, Number(c.experience_years ?? 0)));
  const poolAvg = total > 0 ? round1(yearsList.reduce((s, y) => s + y, 0) / total) : 0;
  const poolMedian = computeMedian(yearsList);
  const currentExpQualified = yearsList.filter((y) => y >= targetYears).length;
  const underqualifiedPct = total > 0 ? pct(total - currentExpQualified, total) : 0;

  const curve: ExperienceCurvePoint[] = EXPERIENCE_THRESHOLDS.map((years) => {
    const qualifiedCount = yearsList.filter((y) => y >= years).length;
    return {
      years,
      qualified_count: qualifiedCount,
      qualified_pct: pct(qualifiedCount, total),
      unlock_gain_vs_current: qualifiedCount - currentExpQualified,
    };
  });

  // 3. Knockout gate attrition breakdown
  const koAgg = new Map<
    KnockoutAttritionMetric['rule'],
    { label: string; passed: number; flagged: number }
  >();
  if (total > 0) {
    for (const cand of candidates) {
      const score = candidateScores?.get(cand.candidate_id) ?? Number(cand.match_score ?? 0);
      const ko = evaluateKnockoutRules(cand, knockoutRules, score);
      for (const check of ko.checks) {
        const entry = koAgg.get(check.rule) ?? { label: check.label, passed: 0, flagged: 0 };
        if (check.passed) entry.passed += 1;
        else entry.flagged += 1;
        koAgg.set(check.rule, entry);
      }
    }
  }
  const knockoutAttrition: KnockoutAttritionMetric[] = [...koAgg.entries()].map(([rule, agg]) => ({
    rule,
    label: agg.label,
    passed_count: agg.passed,
    flagged_count: agg.flagged,
    flagged_pct: pct(agg.flagged, total),
  }));

  // 4. JD completeness audit
  const completenessFields: JdCompletenessField[] = [
    {
      field: 'salary_range',
      label: 'Salary / Compensation',
      present: Boolean(jd.salary_range?.trim()),
    },
    { field: 'location', label: 'Location / Work Mode', present: Boolean(jd.location?.trim()) },
    {
      field: 'employment_type',
      label: 'Employment Type',
      present: Boolean(jd.employment_type?.trim()),
    },
    { field: 'benefits', label: 'Benefits & Perks', present: (jd.benefits ?? []).length > 0 },
    { field: 'summary', label: 'Role Summary', present: Boolean(jd.summary?.trim()) },
    {
      field: 'responsibilities',
      label: 'Responsibilities',
      present: (jd.responsibilities ?? []).length > 0,
    },
  ];
  const presentCount = completenessFields.filter((f) => f.present).length;

  // 5. Feasibility score (0-100)
  const avgSkillRate =
    skillMetrics.length > 0
      ? skillMetrics.reduce((s, m) => s + m.match_rate_pct, 0) / skillMetrics.length
      : 100;
  const expQualifiedRate = total > 0 ? pct(currentExpQualified, total) : 100;
  const avgKoPassRate =
    knockoutAttrition.length > 0
      ? knockoutAttrition.reduce((s, k) => s + (100 - k.flagged_pct), 0) / knockoutAttrition.length
      : 100;
  const completenessRate = pct(presentCount, completenessFields.length);

  const feasibilityScore =
    total === 0
      ? Math.round(completenessRate)
      : Math.round(
          Math.max(
            0,
            Math.min(
              100,
              avgSkillRate * 0.45 +
                expQualifiedRate * 0.3 +
                avgKoPassRate * 0.15 +
                completenessRate * 0.1,
            ),
          ),
        );
  const verdict: FeasibilityVerdict =
    feasibilityScore >= 70 ? 'healthy' : feasibilityScore >= 45 ? 'tight' : 'unrealistic';

  // 6. Prioritized actionable recommendations
  const recommendations: JdRecommendation[] = [];

  if (total > 0 && targetYears > 0 && underqualifiedPct >= 50) {
    const candidateLower = [...curve]
      .filter((pt) => pt.years < targetYears && pt.qualified_pct >= 60)
      .sort((a, b) => b.years - a.years)[0];
    const suggestedYears = candidateLower ? candidateLower.years : Math.max(0, Math.floor(poolAvg));
    if (suggestedYears < targetYears) {
      const unlockCount = yearsList.filter((y) => y >= suggestedYears).length - currentExpQualified;
      recommendations.push({
        id: `lower-exp-${suggestedYears}`,
        type: 'lower_experience',
        priority: underqualifiedPct >= 70 ? 'high' : 'medium',
        message: `${underqualifiedPct}% of your pool has under ${targetYears} yrs exp. Lowering to ${suggestedYears} yrs unlocks +${Math.max(0, unlockCount)} candidate(s).`,
        suggested_experience_years: suggestedYears,
        unlock_count: Math.max(0, unlockCount),
      });
    }
  }

  for (const metric of [...skillMetrics].sort((a, b) => a.match_rate_pct - b.match_rate_pct)) {
    if (total > 0 && metric.severity === 'bottleneck') {
      recommendations.push({
        id: `move-skill-${metric.skill.toLowerCase()}`,
        type: 'move_skill_to_preferred',
        priority: metric.match_rate_pct === 0 ? 'high' : 'medium',
        message: `Only ${metric.matched_count}/${total} (${metric.match_rate_pct}%) match "${metric.skill}". Move it to Preferred Skills to avoid filtering out strong profiles.`,
        skill: metric.skill,
      });
    }
  }

  for (const field of completenessFields) {
    if (
      !field.present &&
      (field.field === 'salary_range' || field.field === 'location' || field.field === 'benefits')
    ) {
      recommendations.push({
        id: `add-field-${field.field}`,
        type: 'add_jd_field',
        priority: 'low',
        message: `Add ${field.label} to improve applicant clarity and conversion.`,
      });
    }
  }

  return {
    feasibility_score: feasibilityScore,
    verdict,
    total_candidates: total,
    required_skills: skillMetrics,
    experience: {
      target_years: targetYears,
      pool_avg_years: poolAvg,
      pool_median_years: poolMedian,
      qualified_count: currentExpQualified,
      underqualified_pct: underqualifiedPct,
      curve,
    },
    knockout_attrition: knockoutAttrition,
    completeness: {
      present_count: presentCount,
      total_count: completenessFields.length,
      fields: completenessFields,
    },
    recommendations,
  };
}
