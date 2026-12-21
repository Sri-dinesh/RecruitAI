import {
  SCORECARD_COMPETENCIES,
  type InterviewScorecard,
  type ScorecardCalibrationSummary,
  type ScorecardCompetency,
  type ScorecardDecision,
} from '../schemas/interviews.js';

const DECISION_RANK: Readonly<Record<ScorecardDecision, number>> = {
  strong_no_hire: 1,
  no_hire: 2,
  hire: 3,
  strong_hire: 4,
};

const DECISION_LABEL: Readonly<Record<ScorecardDecision, string>> = {
  strong_no_hire: 'Strong No Hire',
  no_hire: 'No Hire',
  hire: 'Hire',
  strong_hire: 'Strong Hire',
};

const COMPETENCY_LABEL: Readonly<Record<ScorecardCompetency, string>> = {
  technical_depth: 'Technical Depth',
  problem_solving: 'Problem Solving',
  architecture: 'Architecture',
  communication: 'Communication',
  culture_collaboration: 'Culture & Collaboration',
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Deterministic panel calibration and disagreement detector.
 *
 * GDPR Art. 22 safe: produces advisory consensus signals for human debriefs;
 * never mutates pipeline stage or auto-rejects candidates.
 */
export function computeScorecardCalibration(
  scorecards: readonly InterviewScorecard[],
): ScorecardCalibrationSummary {
  const zeroByCompetency: Record<ScorecardCompetency, number> = {
    technical_depth: 0,
    problem_solving: 0,
    architecture: 0,
    communication: 0,
    culture_collaboration: 0,
  };
  const decisionCounts: Record<ScorecardDecision, number> = {
    strong_hire: 0,
    hire: 0,
    no_hire: 0,
    strong_no_hire: 0,
  };

  if (scorecards.length === 0) {
    return {
      count: 0,
      avg_overall: 0,
      avg_decision_score: 0,
      avg_by_competency: zeroByCompetency,
      decision_counts: decisionCounts,
      consensus_label: 'Pending',
      disagreement_detected: false,
      disagreement_reasons: [],
    };
  }

  let decisionRankSum = 0;
  let minDecision: ScorecardDecision = scorecards[0]!.decision;
  let maxDecision: ScorecardDecision = scorecards[0]!.decision;

  for (const card of scorecards) {
    decisionCounts[card.decision] += 1;
    const rank = DECISION_RANK[card.decision];
    decisionRankSum += rank;
    if (rank < DECISION_RANK[minDecision]) minDecision = card.decision;
    if (rank > DECISION_RANK[maxDecision]) maxDecision = card.decision;
  }

  const avgByCompetency: Record<ScorecardCompetency, number> = { ...zeroByCompetency };
  const disagreementReasons: string[] = [];

  if (DECISION_RANK[maxDecision] - DECISION_RANK[minDecision] >= 2) {
    disagreementReasons.push(
      `Decision split: ${DECISION_LABEL[maxDecision]} vs ${DECISION_LABEL[minDecision]}`,
    );
  }

  let overallSum = 0;
  for (const comp of SCORECARD_COMPETENCIES) {
    let compSum = 0;
    let minVal = 5;
    let maxVal = 1;
    for (const card of scorecards) {
      const v = card.ratings[comp];
      compSum += v;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
    const avg = round1(compSum / scorecards.length);
    avgByCompetency[comp] = avg;
    overallSum += avg;

    if (scorecards.length >= 2 && maxVal - minVal >= 3) {
      disagreementReasons.push(
        `${COMPETENCY_LABEL[comp]} spread of ${maxVal - minVal} pts (${minVal} vs ${maxVal})`,
      );
    }
  }

  const avgOverall = round1(overallSum / SCORECARD_COMPETENCIES.length);
  const avgDecisionScore = round1(decisionRankSum / scorecards.length);
  const disagreementDetected = disagreementReasons.length > 0;

  let consensusLabel: ScorecardCalibrationSummary['consensus_label'];
  if (disagreementDetected) {
    consensusLabel = 'Split Panel';
  } else if (avgDecisionScore >= 3.5) {
    consensusLabel = 'Strong Hire';
  } else if (avgDecisionScore >= 2.5) {
    consensusLabel = 'Hire';
  } else if (avgDecisionScore >= 1.5) {
    consensusLabel = 'No Hire';
  } else {
    consensusLabel = 'Strong No Hire';
  }

  return {
    count: scorecards.length,
    avg_overall: avgOverall,
    avg_decision_score: avgDecisionScore,
    avg_by_competency: avgByCompetency,
    decision_counts: decisionCounts,
    consensus_label: consensusLabel,
    disagreement_detected: disagreementDetected,
    disagreement_reasons: disagreementReasons,
  };
}
