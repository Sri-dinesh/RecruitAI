import type { Candidate } from '../schemas/candidate.js';
import type { JobDescription } from '../schemas/jd.js';
import {
  DEFAULT_KNOCKOUT_RULES,
  DEFAULT_RUBRIC_WEIGHTS,
  type KnockoutCheck,
  type KnockoutEvaluation,
  type KnockoutRules,
  type RubricWeights,
  type SkillEvidenceSnippet,
} from '../schemas/rubric.js';
import { escapeRegExp, formatFixed0, pythonRound, pythonTitle } from './parsing-utils.js';

/**
 * Port of `backend/app/services/matching_service.py`.
 *
 * Five-pillar scoring (35/25/15/15/10), synonym-aware skill matching, composite
 * requirement splitting, and red-flag detection. Deterministic throughout; no
 * LLM calls.
 */

export const SYNONYM_MAP: Readonly<Record<string, string>> = {
  k8s: 'kubernetes',
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  postgres: 'postgresql',
  postgresql: 'postgresql',
  node: 'node.js',
  nodejs: 'node.js',
  'node.js': 'node.js',
  golang: 'go',
  reactjs: 'react',
  'react.js': 'react',
  react: 'react',
  vuejs: 'vue',
  'vue.js': 'vue',
  nextjs: 'next.js',
  'next.js': 'next.js',
  aws: 'amazon web services',
  'amazon web services': 'amazon web services',
  gcp: 'google cloud platform',
  'google cloud platform': 'google cloud platform',
  azure: 'microsoft azure',
  'ci/cd': 'continuous integration',
  cicd: 'continuous integration',
  ml: 'machine learning',
  ai: 'artificial intelligence',
  rest: 'rest api',
  restful: 'rest api',
  'rest api': 'rest api',
  mongo: 'mongodb',
  mongodb: 'mongodb',
  gql: 'graphql',
  graphql: 'graphql',
  tf: 'terraform',
  terraform: 'terraform',
  tailwind: 'tailwind css',
  tailwindcss: 'tailwind css',
  fastapi: 'fastapi',
  spring: 'spring boot',
  springboot: 'spring boot',
  docker: 'docker',
  git: 'git',
  sql: 'sql',
};

const SKILL_PREFIX_PATTERN = new RegExp(
  '^(?:\\d+\\+?\\s*(?:years?|yrs?)(?:\\s+of)?(?:\\s+experience)?(?:\\s+(?:with|in))?' +
    '|strong\\s+proficiency\\s+in|proficiency\\s+in|hands-on\\s+(?:with|experience\\s+in)' +
    '|experience\\s+with|knowledge\\s+of|familiarity\\s+with|proven\\s+track\\s+record\\s+in' +
    '|deep\\s+understanding\\s+of|ability\\s+to\\s+use)\\s*',
  'gi',
);

const COMPOSITE_SPLIT = /[/,;]|(?:\s+and\s+)|\s+or\s+|\s+&\s+/i;

const ARCH_KEYWORDS = [
  'architecture',
  'scalable',
  'scalability',
  'distributed',
  'microservices',
  'system design',
  'cloud',
  'security',
  'infrastructure',
  'rest',
  'api',
  'database',
  'postgresql',
  'sql',
  'pipeline',
  'docker',
  'kubernetes',
  'optimization',
  'performance',
  'caching',
  'redis',
] as const;

const LEAD_KEYWORDS = [
  'lead',
  'led',
  'managed',
  'mentor',
  'mentored',
  'collaborated',
  'spearheaded',
  'team',
  'cross-functional',
  'agile',
  'scrum',
  'stakeholder',
  'delivered',
  'initiative',
  'ownership',
  'guided',
] as const;

/** Remove experience prefixes and punctuation noise, preserving dots in tech names (.NET, Node.js). */
export function cleanSkillString(skill: string): string {
  return skill
    .trim()
    .replace(SKILL_PREFIX_PATTERN, '')
    .trim()
    .replace(/\.(?![a-z])/gi, ' ')
    .replace(/[()[\],:;]/g, ' ')
    .trim();
}

/** Normalise a skill token for synonym-aware matching. */
export function normalizeSkill(skill: string): string {
  const cleaned = skill
    .toLowerCase()
    .trim()
    .replace(/[()[\].,:;]/g, ' ')
    .split(/\s+/)
    .filter((part) => part !== '')
    .join(' ');
  return SYNONYM_MAP[cleaned] ?? cleaned;
}

/** Split "React, Next.js, and TypeScript" / "Python or Go" into tokens. */
export function splitCompositeSkills(skillText: string): string[] {
  const cleaned = cleanSkillString(skillText);
  const tokens = cleaned.split(COMPOSITE_SPLIT);
  const results: string[] = [];

  for (const token of tokens) {
    const sub = token.trim();
    if (sub && sub.length > 1 && !['with', 'in', 'and', 'or', 'etc'].includes(sub.toLowerCase())) {
      results.push(sub);
    }
  }

  return results.length > 0 ? results : cleaned ? [cleaned] : [];
}

/** Boundary regex safe for punctuation-heavy skills like C++, C#, .NET, and Node.js. */
function skillBoundaryRegex(term: string, flags = ''): RegExp {
  return new RegExp(`(?<![a-z0-9])${escapeRegExp(term)}(?![a-z0-9])`, flags);
}

function isSingleSkillMatched(
  token: string,
  candidateSkillsNormalized: ReadonlySet<string>,
  textLower: string,
): boolean {
  const normalized = normalizeSkill(token);
  if (!normalized) {
    return false;
  }

  if (candidateSkillsNormalized.has(normalized)) {
    return true;
  }

  const synonym = SYNONYM_MAP[normalized];
  if (synonym && candidateSkillsNormalized.has(synonym)) {
    return true;
  }

  const rawTokenLower = token.trim().toLowerCase();
  const rawSynonym = SYNONYM_MAP[rawTokenLower];
  if (rawSynonym && candidateSkillsNormalized.has(rawSynonym)) {
    return true;
  }

  const searchTerms = rawTokenLower.includes('.') ? [rawTokenLower] : [normalized];
  if (rawTokenLower.length >= 2 && !searchTerms.includes(rawTokenLower)) {
    searchTerms.push(rawTokenLower);
  }
  if (synonym && !searchTerms.includes(synonym)) {
    searchTerms.push(synonym);
  }
  if (rawSynonym && !searchTerms.includes(rawSynonym)) {
    searchTerms.push(rawSynonym);
  }
  const canonicalTarget = rawSynonym ?? synonym ?? normalized;
  for (const [key, value] of Object.entries(SYNONYM_MAP)) {
    if ((value === normalized || value === canonicalTarget) && !searchTerms.includes(key)) {
      searchTerms.push(key);
    }
  }

  for (const term of searchTerms) {
    if (term.length < 2) {
      continue;
    }
    const pattern = skillBoundaryRegex(term);
    if (pattern.test(textLower)) {
      return true;
    }
  }

  return false;
}

/**
 * Identify matched competencies and missing gaps.
 *
 * OR alternatives satisfy the requirement when any branch matches; conjunctions
 * (commas, "and", "&") are evaluated branch by branch.
 */
export function matchSkillsAgainstText(
  requiredSkills: readonly string[],
  candidateSkills: readonly string[] | null | undefined,
  rawText: string | null | undefined,
): { matched: string[]; gaps: string[] } {
  const candidateSkillsNormalized = new Set<string>();
  for (const skill of candidateSkills ?? []) {
    candidateSkillsNormalized.add(normalizeSkill(skill));
    for (const sub of splitCompositeSkills(skill)) {
      candidateSkillsNormalized.add(normalizeSkill(sub));
    }
  }

  const textLower = (rawText ?? '').toLowerCase();
  const matched: string[] = [];
  const gaps: string[] = [];

  for (const requirement of requiredSkills) {
    const requirementClean = cleanSkillString(requirement);
    if (!requirementClean) {
      continue;
    }

    const isOrCondition = /\b(?:or)\b|\//i.test(requirementClean);
    let subSkills = splitCompositeSkills(requirementClean);
    if (subSkills.length === 0) {
      subSkills = [requirementClean];
    }

    if (isOrCondition) {
      let foundAny = false;
      for (const token of subSkills) {
        if (isSingleSkillMatched(token, candidateSkillsNormalized, textLower)) {
          foundAny = true;
          const label = pythonTitle(token.trim());
          if (!matched.includes(label)) {
            matched.push(label);
          }
          break;
        }
      }
      if (!foundAny) {
        const gapLabel = pythonTitle((subSkills[0] ?? '').trim());
        if (!gaps.includes(gapLabel)) {
          gaps.push(gapLabel);
        }
      }
    } else {
      for (const token of subSkills) {
        const label = pythonTitle(token.trim());
        if (isSingleSkillMatched(token, candidateSkillsNormalized, textLower)) {
          if (!matched.includes(label)) {
            matched.push(label);
          }
        } else if (!gaps.includes(label) && !matched.includes(label)) {
          gaps.push(label);
        }
      }
    }
  }

  return { matched, gaps };
}

export interface ScoreBreakdown {
  readonly technical_score: number;
  readonly experience_score: number;
  readonly architecture_score: number;
  readonly leadership_score: number;
  readonly education_score: number;
  readonly total_score: number;
  readonly weights?: RubricWeights;
}

function isDefaultWeights(weights: RubricWeights): boolean {
  return (
    weights.technical === DEFAULT_RUBRIC_WEIGHTS.technical &&
    weights.experience === DEFAULT_RUBRIC_WEIGHTS.experience &&
    weights.architecture === DEFAULT_RUBRIC_WEIGHTS.architecture &&
    weights.leadership === DEFAULT_RUBRIC_WEIGHTS.leadership &&
    weights.education === DEFAULT_RUBRIC_WEIGHTS.education
  );
}

/** Five-pillar score: default 35 / 25 / 15 / 15 / 10, or custom weights summing to 100. */
export function calculate5PillarScore(
  candidate: Candidate,
  jd: JobDescription,
  matchedSkills: readonly string[],
  _gaps: readonly string[] = [],
  weights: RubricWeights = DEFAULT_RUBRIC_WEIGHTS,
): { totalScore: number; breakdown: ScoreBreakdown } {
  const requiredSkills = jd.required_skills ?? [];
  const totalRequired = Math.max(requiredSkills.length, 1);

  // 1. Technical fit (base 35 max) with up to 5 bonus points for preferred skills.
  const techRatio = Math.min(matchedSkills.length / totalRequired, 1.0);
  let techBase = techRatio * 35.0;

  const preferredSkills = jd.preferred_skills ?? [];
  if (preferredSkills.length > 0) {
    const { matched: preferredMatched } = matchSkillsAgainstText(
      preferredSkills,
      candidate.skills ?? [],
      candidate.raw_text ?? '',
    );
    const bonus = (preferredMatched.length / Math.max(preferredSkills.length, 1)) * 5.0;
    techBase = Math.min(techBase + bonus, 35.0);
  }

  // 2. Experience alignment (base 25 max).
  const targetExperience = Math.max(Number(jd.experience_years ?? 0) || 0, 1.0);
  const candidateExperience = Math.max(0, Number(candidate.experience_years ?? 0) || 0);
  let experienceBase: number;
  if (candidateExperience >= targetExperience) {
    experienceBase = 25.0;
  } else {
    const floor = matchedSkills.length > 0 ? 7.0 : 0.0;
    experienceBase = Math.max((candidateExperience / targetExperience) * 25.0, floor);
  }

  const textLower = (candidate.raw_text ?? '').toLowerCase();

  // 3. Architecture & problem solving (base 15 max).
  const architectureCount = ARCH_KEYWORDS.filter((keyword) => textLower.includes(keyword)).length;
  const architectureFloor = matchedSkills.length > 0 ? 8.0 : 0.0;
  const architectureBase = Math.min(architectureFloor + architectureCount * 1.5, 15.0);

  // 4. Leadership & collaboration (base 15 max).
  const leadershipCount = LEAD_KEYWORDS.filter((keyword) => textLower.includes(keyword)).length;
  const leadershipFloor = matchedSkills.length > 0 ? 8.0 : 0.0;
  const leadershipBase = Math.min(leadershipFloor + leadershipCount * 1.5, 15.0);

  // 5. Education & credentials (base 10 max).
  const hasDegree = Boolean(candidate.education && candidate.education.length > 0);
  const hasCertifications = Boolean(
    candidate.certifications && candidate.certifications.length > 0,
  );
  let educationBase = matchedSkills.length > 0 ? 5.0 : 0.0;
  if (hasDegree) {
    educationBase += 3.0;
  }
  if (hasCertifications) {
    educationBase += 2.0;
  }
  educationBase = Math.min(educationBase, 10.0);

  const useDefault = isDefaultWeights(weights);
  const techScore = useDefault ? techBase : (techBase / 35.0) * weights.technical;
  const experienceScore = useDefault
    ? experienceBase
    : (experienceBase / 25.0) * weights.experience;
  const architectureScore = useDefault
    ? architectureBase
    : (architectureBase / 15.0) * weights.architecture;
  const leadershipScore = useDefault
    ? leadershipBase
    : (leadershipBase / 15.0) * weights.leadership;
  const educationScore = useDefault ? educationBase : (educationBase / 10.0) * weights.education;

  const rawTotal =
    techScore + experienceScore + architectureScore + leadershipScore + educationScore;
  const floor = matchedSkills.length > 0 ? 30.0 : 0.0;
  const totalScore = pythonRound(Math.max(Math.min(rawTotal, 97.0), floor), 1);

  return {
    totalScore,
    breakdown: {
      technical_score: pythonRound(techScore, 1),
      experience_score: pythonRound(experienceScore, 1),
      architecture_score: pythonRound(architectureScore, 1),
      leadership_score: pythonRound(leadershipScore, 1),
      education_score: pythonRound(educationScore, 1),
      total_score: totalScore,
      ...(useDefault ? {} : { weights: { ...weights } }),
    },
  };
}

function buildCandidateSkillSet(
  candidateSkills: readonly string[] | null | undefined,
): Set<string> {
  const normalizedSet = new Set<string>();
  for (const skill of candidateSkills ?? []) {
    normalizedSet.add(normalizeSkill(skill));
    for (const sub of splitCompositeSkills(skill)) {
      normalizedSet.add(normalizeSkill(sub));
    }
  }
  return normalizedSet;
}

/**
 * Evaluate deterministic hard knockout gates.
 *
 * GDPR Art. 22 compliance: failing a gate NEVER auto-rejects a candidate; it
 * returns `status: 'flagged'` with transparent reasons for human review.
 */
export function evaluateKnockoutRules(
  candidate: Candidate,
  rules: KnockoutRules = DEFAULT_KNOCKOUT_RULES,
  totalScore = 0,
): KnockoutEvaluation {
  const checks: KnockoutCheck[] = [];
  const failedReasons: string[] = [];

  if (rules.min_experience_years !== null && rules.min_experience_years > 0) {
    const candidateYears = Number(candidate.experience_years ?? 0);
    const passed = candidateYears >= rules.min_experience_years;
    const detail = passed
      ? `${candidateYears} yrs meets ${rules.min_experience_years}+ yrs minimum`
      : `${candidateYears} yrs is below ${rules.min_experience_years}+ yrs minimum`;
    checks.push({
      rule: 'min_experience_years',
      label: `Min ${rules.min_experience_years}+ yrs experience`,
      passed,
      detail,
    });
    if (!passed) {
      failedReasons.push(detail);
    }
  }

  if (rules.must_have_skills.length > 0) {
    const skillSet = buildCandidateSkillSet(candidate.skills);
    const textLower = (candidate.raw_text ?? '').toLowerCase();
    const missing: string[] = [];
    for (const reqSkill of rules.must_have_skills) {
      if (!isSingleSkillMatched(reqSkill, skillSet, textLower)) {
        missing.push(reqSkill);
      }
    }
    const passed = missing.length === 0;
    const detail = passed
      ? `All ${rules.must_have_skills.length} must-have skill(s) verified`
      : `Missing must-have skill(s): ${missing.join(', ')}`;
    checks.push({
      rule: 'must_have_skills',
      label: 'Must-have skills',
      passed,
      detail,
    });
    if (!passed) {
      failedReasons.push(detail);
    }
  }

  if (rules.location_keywords.length > 0) {
    const candidateLoc = (candidate.location ?? '').trim();
    const locLower = candidateLoc.toLowerCase();
    const matchedKeyword = locLower
      ? rules.location_keywords.find((kw) => locLower.includes(kw.toLowerCase()))
      : undefined;
    const passed = Boolean(matchedKeyword);
    const detail = passed
      ? `Location "${candidateLoc}" matches "${matchedKeyword}"`
      : candidateLoc
        ? `Location "${candidateLoc}" does not match: ${rules.location_keywords.join(', ')}`
        : `Location unspecified (expected: ${rules.location_keywords.join(', ')})`;
    checks.push({
      rule: 'location_keywords',
      label: 'Location / work-mode match',
      passed,
      detail,
    });
    if (!passed) {
      failedReasons.push(detail);
    }
  }

  if (rules.min_match_score !== null && rules.min_match_score > 0) {
    const passed = totalScore >= rules.min_match_score;
    const detail = passed
      ? `Score ${totalScore}% meets ${rules.min_match_score}% threshold`
      : `Score ${totalScore}% is below ${rules.min_match_score}% threshold`;
    checks.push({
      rule: 'min_match_score',
      label: `Min ${rules.min_match_score}% match score`,
      passed,
      detail,
    });
    if (!passed) {
      failedReasons.push(detail);
    }
  }

  const passed = failedReasons.length === 0;
  return {
    status: passed ? 'passed' : 'flagged',
    passed,
    checks,
    failed_reasons: failedReasons,
  };
}

/**
 * Extract up to 2 short verbatim resume excerpts per matched skill for
 * deterministic, click-to-verify explainability.
 */
export function extractSkillEvidence(
  skills: readonly string[],
  rawText: string | null | undefined,
  maxPerSkill = 2,
): SkillEvidenceSnippet[] {
  const source = rawText ?? '';
  if (!source.trim() || skills.length === 0) {
    return [];
  }

  const normalizedSource = source.replace(/\s+/g, ' ');
  const evidence: SkillEvidenceSnippet[] = [];

  for (const skill of skills) {
    const normalized = normalizeSkill(skill);
    const candidates = new Set<string>();
    const rawTrimmed = cleanSkillString(skill).toLowerCase();
    if (rawTrimmed.length >= 2) {
      candidates.add(rawTrimmed);
    }
    const rawSynonym = SYNONYM_MAP[rawTrimmed];
    const lookupKey = rawTrimmed.includes('.') ? (rawSynonym ?? rawTrimmed) : normalized;
    if (lookupKey.length >= 2) {
      candidates.add(lookupKey);
      const synonym = SYNONYM_MAP[lookupKey];
      if (synonym && synonym.length >= 2) {
        candidates.add(synonym);
      }
      for (const [key, value] of Object.entries(SYNONYM_MAP)) {
        if (value === lookupKey && key.length >= 2) {
          candidates.add(key);
        }
      }
    }

    const sortedTerms = [...candidates].sort((a, b) => b.length - a.length);
    const matchedRanges: Array<[number, number]> = [];
    let found = 0;

    for (const term of sortedTerms) {
      if (found >= maxPerSkill) {
        break;
      }
      const pattern = skillBoundaryRegex(term, 'gi');
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(normalizedSource)) !== null && found < maxPerSkill) {
        const start = match.index;
        const end = start + match[0].length;
        const overlaps = matchedRanges.some(([rs, re]) => start < re + 30 && end > rs - 30);
        if (overlaps) {
          continue;
        }
        matchedRanges.push([start, end]);

        let snippetStart = Math.max(0, start - 60);
        let snippetEnd = Math.min(normalizedSource.length, end + 75);
        if (snippetStart > 0) {
          const nextSpace = normalizedSource.indexOf(' ', snippetStart);
          if (nextSpace !== -1 && nextSpace < start) {
            snippetStart = nextSpace + 1;
          }
        }
        if (snippetEnd < normalizedSource.length) {
          const prevSpace = normalizedSource.lastIndexOf(' ', snippetEnd);
          if (prevSpace > end) {
            snippetEnd = prevSpace;
          }
        }

        const prefix = snippetStart > 0 ? '…' : '';
        const suffix = snippetEnd < normalizedSource.length ? '…' : '';
        const core = normalizedSource.slice(snippetStart, snippetEnd).trim();
        const excerpt = `${prefix}${core}${suffix}`.slice(0, 165);

        evidence.push({
          skill,
          matched_term: match[0],
          excerpt,
          char_start: start,
          char_end: end,
        });
        found += 1;
      }
    }
  }

  return evidence;
}

export interface EvaluateCandidateOptions {
  readonly weights?: RubricWeights;
  readonly knockoutRules?: KnockoutRules;
}

export interface DetailedCandidateEvaluation {
  readonly candidate: Candidate;
  readonly totalScore: number;
  readonly breakdown: ScoreBreakdown;
  readonly knockout: KnockoutEvaluation;
  readonly evidence: readonly SkillEvidenceSnippet[];
}

/**
 * Detailed deterministic candidate evaluation returning pillar breakdown,
 * GDPR-safe knockout gate status, and resume evidence excerpts.
 */
export function evaluateCandidateDetailed(
  candidate: Candidate,
  jd: JobDescription,
  options: EvaluateCandidateOptions = {},
): DetailedCandidateEvaluation {
  const weights = options.weights ?? DEFAULT_RUBRIC_WEIGHTS;
  const knockoutRules = options.knockoutRules ?? DEFAULT_KNOCKOUT_RULES;
  const { matched, gaps } = matchSkillsAgainstText(
    jd.required_skills ?? [],
    candidate.skills ?? [],
    candidate.raw_text ?? '',
  );
  const { totalScore, breakdown } = calculate5PillarScore(candidate, jd, matched, gaps, weights);
  const redFlags = detectRedFlags(candidate, jd, matched);
  const knockout = evaluateKnockoutRules(candidate, knockoutRules, totalScore);
  const evidence = extractSkillEvidence(matched, candidate.raw_text ?? '');

  candidate.matched_skills = matched;
  candidate.gaps = gaps;
  candidate.match_score = totalScore;
  candidate.red_flags = redFlags;

  if (!candidate.headline || candidate.headline === 'Unknown Candidate') {
    if (matched.length >= 2) {
      candidate.headline = `${matched[0]} / ${matched[1]} Specialist`;
    } else if ((candidate.skills ?? []).length >= 2) {
      candidate.headline = `${candidate.skills[0]} / ${candidate.skills[1]} Specialist`;
    } else {
      candidate.headline = `${jd.role} Candidate`;
    }
  }

  candidate.summary =
    matched.length > 0
      ? `Strong match with verified background in ${matched.slice(0, 3).join(', ')}.`
      : `Candidate evaluated for ${jd.role} requisition.`;

  return {
    candidate,
    totalScore,
    breakdown: { ...breakdown, weights: { ...weights } },
    knockout,
    evidence,
  };
}

/** Potential hiring red flags / criteria mismatches. */
export function detectRedFlags(
  candidate: Candidate,
  jd: JobDescription,
  matched: readonly string[],
): string[] {
  const flags: string[] = [];
  const targetExperience = Number(jd.experience_years ?? 0);
  const candidateExperience = Number(candidate.experience_years ?? 0);

  if (targetExperience >= 3.0 && candidateExperience < targetExperience * 0.5) {
    flags.push(
      `Experience (${formatFixed0(candidateExperience)} yrs) is below requirement ` +
        `(${formatFixed0(targetExperience)} yrs)`,
    );
  }

  if (matched.length === 0 && (jd.required_skills ?? []).length >= 2) {
    flags.push('Low overlap with core technical requirements');
  }

  return flags;
}

/**
 * Evaluate a candidate against a JD, mutating the candidate with its score,
 * matched skills, gaps and red flags (Python does the same).
 */
export function evaluateCandidateAgainstJd(candidate: Candidate, jd: JobDescription): Candidate {
  return evaluateCandidateDetailed(candidate, jd).candidate;
}

/** Batch evaluation, sorted by descending match score. */
export function evaluateCandidatesBatch(
  candidates: readonly Candidate[],
  jd: JobDescription,
): Candidate[] {
  const evaluated = candidates.map((candidate) => evaluateCandidateAgainstJd(candidate, jd));
  evaluated.sort((left, right) => (right.match_score ?? 0) - (left.match_score ?? 0));
  return evaluated;
}
