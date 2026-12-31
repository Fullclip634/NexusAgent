/**
 * `/goal` helpers: a durable objective the agent keeps working toward across
 * automatic checkpoints (modelled on Codex `/goal`). The loop ends only when
 * the model proves the goal is complete, reports itself blocked, the user
 * stops/pauses it, an error occurs, or the checkpoint safety cap is reached.
 */
import type { ChatMessage, ThreadGoal } from '../types';

export const MAX_GOAL_STEPS = 25;
export const GOAL_COMPLETE_LINE = 'GOAL_COMPLETE';
export const GOAL_BLOCKED_PREFIX = 'GOAL_BLOCKED:';

const GOAL_CONTRACT = [
  'Goal contract:',
  '- First, define the verifiable stopping condition (what "done" means) and the evidence that proves it.',
  '- Research before acting: read the relevant files, docs and command output; never guess APIs, versions or behaviour.',
  '- Work in checkpoints. For each checkpoint: make the change with the available tools, then verify it with real commands (tests, typecheck, lint, build, or running the app) and read the output.',
  '- Never claim something is verified without running the check that proves it. If a check fails, fix it and re-run before moving on.',
  '- Keep edits minimal and in scope; do not delete or rewrite unrelated code.',
  '- Give compact progress reports: what you verified since the last report, what remains, and whether you are blocked.',
  '- Do not stop while you can still make verifiable progress.',
  '- Finish your reply with exactly one of these lines:',
  `  ${GOAL_COMPLETE_LINE} — only when every part of the objective is met and proven by evidence.`,
  `  ${GOAL_BLOCKED_PREFIX} <specific reason> — only when you cannot proceed without the user.`,
].join('\n');

/** First prompt sent when a goal is set with `/goal <objective>`. */
export function buildGoalStartPrompt(objective: string): string {
  return [
    `Long-running goal: ${objective.trim()}`,
    '',
    `Work toward this single objective across as many checkpoints as needed. NexusAgent keeps this goal on the thread and automatically continues with a checkpoint prompt after each completed reply until you end a reply with the ${GOAL_COMPLETE_LINE} marker or report ${GOAL_BLOCKED_PREFIX} <reason>.`,
    '',
    GOAL_CONTRACT,
  ].join('\n');
}

/** Automatic follow-up prompt sent after a checkpoint reply that did not finish the goal. */
export function buildGoalContinuationPrompt(
  objective: string,
  step: number,
  maxSteps: number = MAX_GOAL_STEPS,
): string {
  return [
    `Continuing the active goal (automatic checkpoint ${step} of ${maxSteps}).`,
    '',
    `Goal: ${objective.trim()}`,
    '',
    'Re-establish the current state first: inspect the working tree, recent changes and the last verification output. Then choose the next concrete checkpoint and complete it.',
    '',
    GOAL_CONTRACT,
  ].join('\n');
}

function cleanMarkerLine(line: string): string {
  return line
    .replace(/^[\s>*_`#-]+/, '')
    .replace(/[\s*_`.!]+$/, '')
    .trim();
}

export interface GoalOutcome {
  status: 'done' | 'blocked' | 'continue';
  note?: string;
}

/**
 * Reads the goal marker from the end of an assistant reply. Looks at the last
 * few non-empty lines (tolerating bold/backtick formatting and trailing notes).
 */
export function parseGoalOutcome(text: string): GoalOutcome {
  const lines = (text ?? '')
    .split(/\r?\n/)
    .map(cleanMarkerLine)
    .filter(Boolean);
  for (const line of lines.slice(-4)) {
    // The marker must be the last word of its line ("GOAL_COMPLETE", "**GOAL_COMPLETE**.",
    // "Done — GOAL_COMPLETE"), so ordinary prose mentioning it does not stop the goal.
    if (/(^|[^A-Z_])GOAL_COMPLETE$/.test(line)) return { status: 'done' };
    const blocked = /GOAL_BLOCKED\s*[::—-]?\s*(.*)$/.exec(line);
    if (blocked) {
      const reason = blocked[1].trim();
      return { status: 'blocked', ...(reason ? { note: reason } : {}) };
    }
  }
  return { status: 'continue' };
}

export type GoalRunDecision =
  | { action: 'none' }
  | { action: 'continue'; step: number; prompt: string }
  | {
      action: 'finish';
      status: 'done' | 'blocked' | 'paused';
      note?: string;
      toast: string;
      toastKind: 'info' | 'error';
    };

/**
 * Decides what happens to an active goal after a run finished, based on the
 * final assistant message: finish it (done/blocked), pause it (stopped/error/
 * checkpoint cap), or start the next automatic checkpoint.
 */
export function evaluateGoalAfterRun(
  goal: ThreadGoal,
  finalMessage: Pick<ChatMessage, 'content' | 'error' | 'stopped'> | undefined,
  maxSteps: number = MAX_GOAL_STEPS,
): GoalRunDecision {
  if (goal.status !== 'active') return { action: 'none' };
  if (!finalMessage) return { action: 'none' };
  if (finalMessage.stopped) {
    return {
      action: 'finish',
      status: 'paused',
      note: 'Paused because you stopped the run.',
      toast: 'Goal paused because the run was stopped. Use /goal resume to continue.',
      toastKind: 'info',
    };
  }
  if (finalMessage.error) {
    return {
      action: 'finish',
      status: 'paused',
      note: `Paused after an error: ${finalMessage.error}`,
      toast: 'Goal paused after an error. Use /goal resume to retry.',
      toastKind: 'error',
    };
  }
  const outcome = parseGoalOutcome(finalMessage.content);
  if (outcome.status === 'done') {
    return {
      action: 'finish',
      status: 'done',
      toast: `Goal complete: ${goal.objective}`,
      toastKind: 'info',
    };
  }
  if (outcome.status === 'blocked') {
    return {
      action: 'finish',
      status: 'blocked',
      ...(outcome.note ? { note: outcome.note } : {}),
      toast: `Goal blocked${outcome.note ? `: ${outcome.note}` : ''}`,
      toastKind: 'info',
    };
  }
  const nextStep = goal.steps + 1;
  if (nextStep > maxSteps) {
    const note = `Paused after ${maxSteps} automatic checkpoints. Use /goal resume to continue.`;
    return { action: 'finish', status: 'paused', note, toast: note, toastKind: 'info' };
  }
  return {
    action: 'continue',
    step: nextStep,
    prompt: buildGoalContinuationPrompt(goal.objective, nextStep, maxSteps),
  };
}
