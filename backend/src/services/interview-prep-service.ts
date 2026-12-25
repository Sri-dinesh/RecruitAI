import { z } from 'zod';

import { getConfig, type AppConfig } from '../config/index.js';
import { callLlm } from '../llm/router.js';
import { interviewPrepKitSchema, type InterviewPrepKit } from '../schemas/interviews.js';
import { createLogger } from '../telemetry/logger.js';

const logger = createLogger('recruitai.interview_prep');

export interface InterviewPrepCandidateContext {
  readonly name: string;
  readonly headline?: string | null | undefined;
  readonly experienceYears?: number | undefined;
  readonly matchedSkills: readonly string[];
  readonly gaps: readonly string[];
  readonly redFlags: readonly string[];
  readonly skills: readonly string[];
  readonly workExperience: readonly string[];
  readonly recruiterNotes: readonly string[];
}

export interface InterviewPrepJobContext {
  readonly role?: string | null;
  readonly requiredSkills: readonly string[];
  readonly responsibilities: readonly string[];
}

export interface GeneratePrepKitInput {
  readonly candidate: InterviewPrepCandidateContext;
  readonly job: InterviewPrepJobContext;
  readonly roundTitle: string;
  readonly durationMinutes: number;
  readonly config?: AppConfig;
  readonly callLlmImpl?: typeof callLlm;
  readonly now?: () => Date;
}

const llmPrepPayloadSchema = z.object({
  summary: z.string().trim().min(1),
  focus_areas: z.array(z.string().trim().min(1)).min(1).max(6),
  time_allocation: z
    .array(
      z.object({
        phase: z.string().trim().min(1),
        minutes: z.number().int().min(1).max(240),
        goal: z.string().trim().min(1),
      }),
    )
    .min(1)
    .max(8),
  questions: z
    .array(
      z.object({
        category: z.enum(['technical', 'gap_probe', 'behavioral', 'red_flag']),
        question: z.string().trim().min(1),
        rationale: z.string().trim().min(1),
        strong_signal: z.string().trim().min(1),
        weak_signal: z.string().trim().min(1),
      }),
    )
    .min(1)
    .max(10),
});

function buildTimeAllocation(durationMinutes: number): InterviewPrepKit['time_allocation'] {
  const intro = Math.max(3, Math.round(durationMinutes * 0.1));
  const closing = Math.max(5, Math.round(durationMinutes * 0.12));
  const remaining = Math.max(10, durationMinutes - intro - closing);
  const core = Math.round(remaining * 0.55);
  const probe = Math.max(5, remaining - core);

  return [
    {
      phase: 'Context & Warm-up',
      minutes: intro,
      goal: 'Align on role expectations and candidate background highlights.',
    },
    {
      phase: 'Core Technical / Role Deep-Dive',
      minutes: core,
      goal: 'Validate hands-on depth across primary stack and recent projects.',
    },
    {
      phase: 'Gap & Risk Verification',
      minutes: probe,
      goal: 'Probe missing rubric skills, trade-offs, and ownership boundaries.',
    },
    {
      phase: 'Candidate Q&A & Next Steps',
      minutes: closing,
      goal: 'Answer candidate questions and clarify timeline.',
    },
  ];
}

export function buildFallbackPrepKit(input: GeneratePrepKitInput): InterviewPrepKit {
  const nowIso = (input.now ?? (() => new Date()))().toISOString();
  const role = input.job.role || 'Target Role';
  const { candidate, job, roundTitle, durationMinutes } = input;

  const focusAreas: string[] = [];
  if (candidate.matchedSkills.length > 0) {
    focusAreas.push(`Verify production depth in ${candidate.matchedSkills.slice(0, 3).join(', ')}`);
  }
  if (candidate.gaps.length > 0) {
    focusAreas.push(
      `Assess ramp-up risk on missing skills: ${candidate.gaps.slice(0, 3).join(', ')}`,
    );
  }
  if (candidate.redFlags.length > 0) {
    focusAreas.push(`Clarify risk signal: ${candidate.redFlags[0]}`);
  }
  if (focusAreas.length === 0) {
    focusAreas.push(
      `Validate core competencies for ${role}`,
      'Assess problem-solving, ownership, and communication clarity',
    );
  }

  const questions: InterviewPrepKit['questions'][number][] = [];

  const primarySkill = candidate.matchedSkills[0] ?? job.requiredSkills[0] ?? candidate.skills[0];
  if (primarySkill) {
    questions.push({
      category: 'technical',
      question: `Walk through the most complex system or feature you built using ${primarySkill}. What architectural trade-offs did you make under real production constraints?`,
      rationale: `Validates real-world ownership vs. surface familiarity with ${primarySkill}.`,
      strong_signal:
        'Explains concrete constraints, latency/cost/reliability trade-offs, and measurable outcomes.',
      weak_signal:
        'Describes only high-level buzzwords or cannot explain why alternatives were rejected.',
    });
  }

  const secondarySkill = candidate.matchedSkills[1] ?? job.requiredSkills[1];
  if (secondarySkill) {
    questions.push({
      category: 'technical',
      question: `How have you tested, debugged, or scaled ${secondarySkill} in production? Share a failure or incident you personally resolved.`,
      rationale: `Tests operational maturity and debugging rigor with ${secondarySkill}.`,
      strong_signal:
        'Details root-cause diagnosis, observability signals, and long-term prevention.',
      weak_signal: 'Blames external teams or lacks concrete debugging methodology.',
    });
  }

  for (const gap of candidate.gaps.slice(0, 2)) {
    questions.push({
      category: 'gap_probe',
      question: `The ${role} role relies heavily on ${gap}, which isn't prominent on your resume. What adjacent tools have you used, and how would you approach ramping up in your first 30 days?`,
      rationale: `Directly probes identified skill gap: ${gap}.`,
      strong_signal:
        'Maps transferable fundamentals accurately and outlines a realistic learning plan.',
      weak_signal: 'Claims expertise without specifics or shows unfamiliarity with core concepts.',
    });
  }

  for (const flag of candidate.redFlags.slice(0, 1)) {
    questions.push({
      category: 'red_flag',
      question: `Looking at your background (${flag}), could you share context around that transition or constraint so we understand what environment helps you succeed?`,
      rationale: `Clarifies flagged risk signal fairly before making an evaluation decision.`,
      strong_signal: 'Gives transparent, constructive context and clear career direction.',
      weak_signal: 'Evasive answers or recurring misalignment with role expectations.',
    });
  }

  questions.push({
    category: 'behavioral',
    question: `Tell me about a time you disagreed with a technical or product decision on a team for ${role}-adjacent work. How did you influence the outcome?`,
    rationale: 'Evaluates collaboration, pragmatism, and stakeholder communication.',
    strong_signal: 'Uses data/prototypes to align peers and commits cleanly once decided.',
    weak_signal: 'Overly rigid or unable to articulate another perspective fairly.',
  });

  if (candidate.recruiterNotes.length > 0) {
    questions.push({
      category: 'behavioral',
      question: `Following up on earlier screening notes (${candidate.recruiterNotes[candidate.recruiterNotes.length - 1]?.slice(0, 120)}), can you expand on your direct contribution there?`,
      rationale: 'Connects prior recruiter notes into the live interview panel.',
      strong_signal: 'Consistent narrative with clear personal accountability.',
      weak_signal: 'Contradicts prior details or overstates individual scope.',
    });
  }

  const summary =
    `${roundTitle} (${durationMinutes} min) for ${candidate.name} targeting ${role}. ` +
    (candidate.gaps.length > 0
      ? `Prioritize probing ${candidate.gaps.slice(0, 2).join(' and ')} alongside core strengths.`
      : 'Focus on validating end-to-end ownership and role depth.');

  return {
    summary,
    round_title: roundTitle,
    duration_minutes: durationMinutes,
    focus_areas: focusAreas.slice(0, 6),
    time_allocation: buildTimeAllocation(durationMinutes),
    questions: questions.slice(0, 8),
    generated_with: 'fallback',
    generated_at: nowIso,
  };
}

export async function generateInterviewPrepKit(
  input: GeneratePrepKitInput,
): Promise<InterviewPrepKit> {
  const config = input.config ?? getConfig();
  const nowIso = (input.now ?? (() => new Date()))().toISOString();
  const invoke = input.callLlmImpl ?? callLlm;

  if (!config.llm.geminiApiKey || config.llm.killSwitch) {
    return buildFallbackPrepKit(input);
  }

  const systemInstruction =
    'You are a staff technical interviewer preparing a structured interview guide. ' +
    'Return strict JSON matching keys: summary, focus_areas (string[]), ' +
    'time_allocation ([{phase, minutes, goal}]), and questions ([{category, question, rationale, strong_signal, weak_signal}]). ' +
    'Categories must be one of: technical, gap_probe, behavioral, red_flag. ' +
    'Never invent candidate claims; base every question on the provided profile and job description.';

  const prompt = JSON.stringify({
    round_title: input.roundTitle,
    duration_minutes: input.durationMinutes,
    job: {
      role: input.job.role ?? 'Target Role',
      required_skills: input.job.requiredSkills.slice(0, 12),
      responsibilities: input.job.responsibilities.slice(0, 6),
    },
    candidate: {
      name: input.candidate.name,
      headline: input.candidate.headline ?? null,
      experience_years: input.candidate.experienceYears ?? null,
      matched_skills: input.candidate.matchedSkills.slice(0, 10),
      gaps: input.candidate.gaps.slice(0, 8),
      red_flags: input.candidate.redFlags.slice(0, 5),
      work_experience: input.candidate.workExperience.slice(0, 5),
      recruiter_notes: input.candidate.recruiterNotes.slice(-3),
    },
  });

  try {
    const response = await invoke(prompt, {
      systemInstruction,
      jsonMode: true,
      config,
    });
    const parsedJson = JSON.parse(response.text) as unknown;
    const validated = llmPrepPayloadSchema.parse(parsedJson);

    return interviewPrepKitSchema.parse({
      ...validated,
      round_title: input.roundTitle,
      duration_minutes: input.durationMinutes,
      generated_with: 'llm',
      generated_at: nowIso,
    });
  } catch (error) {
    logger.warn(
      `[interview_prep] LLM prep kit generation failed; using deterministic fallback: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return buildFallbackPrepKit(input);
  }
}
