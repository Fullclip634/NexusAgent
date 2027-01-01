import { describe, expect, it, vi } from 'vitest';

vi.mock('../store/storeSupport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/storeSupport')>();
  return { ...actual, persistThreads: vi.fn() };
});

import {
  buildGoalContinuationPrompt,
  buildGoalStartPrompt,
  evaluateGoalAfterRun,
  MAX_GOAL_STEPS,
  parseGoalOutcome,
} from '../lib/goals';
import { createGoalActions } from '../store/slices/goalActions';
import type { AppState } from '../store/storeSupport';
import type { Thread, ThreadGoal } from '../types';

const goal = (overrides: Partial<ThreadGoal> = {}): ThreadGoal => ({
  objective: 'Make no mistakes and release',
  status: 'active',
  steps: 0,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

describe('goal prompts', () => {
  it('starts with the objective, the loop contract and the completion markers', () => {
    const prompt = buildGoalStartPrompt('  Ship v0.21.21 without mistakes  ');
    expect(prompt).toContain('Long-running goal: Ship v0.21.21 without mistakes');
    expect(prompt).toContain('verifiable stopping condition');
    expect(prompt).toContain('Research before acting');
    expect(prompt).toContain('Never claim something is verified without running the check');
    expect(prompt).toContain('GOAL_COMPLETE');
    expect(prompt).toContain('GOAL_BLOCKED:');
  });

  it('numbers automatic checkpoints and includes the objective', () => {
    const prompt = buildGoalContinuationPrompt('Make no mistakes', 3);
    expect(prompt).toContain('automatic checkpoint 3 of 25');
    expect(prompt).toContain('Goal: Make no mistakes');
    expect(prompt).toContain('Re-establish the current state first');
  });
});

describe('parseGoalOutcome', () => {
  it('detects the completion marker, including common markdown formatting', () => {
    expect(parseGoalOutcome('All checks pass.\n\nGOAL_COMPLETE').status).toBe('done');
    expect(parseGoalOutcome('Done **GOAL_COMPLETE**.').status).toBe('done');
    expect(parseGoalOutcome('Finished.\n\n`GOAL_COMPLETE`\n').status).toBe('done');
  });

  it('detects blocked markers and keeps the reason', () => {
    expect(parseGoalOutcome('Tests cannot run.\nGOAL_BLOCKED: missing API key')).toEqual({
      status: 'blocked',
      note: 'missing API key',
    });
    expect(parseGoalOutcome('GOAL_BLOCKED - needs product decision')).toEqual({
      status: 'blocked',
      note: 'needs product decision',
    });
    expect(parseGoalOutcome('GOAL_BLOCKED:')).toEqual({ status: 'blocked' });
  });

  it('ignores prose that merely mentions a marker, and markers inside code fences', () => {
    expect(
      parseGoalOutcome('I will print GOAL_COMPLETE once the tests pass.').status,
    ).toBe('continue');
    expect(
      parseGoalOutcome('Do not write GOAL_COMPLETE until every check is green').status,
    ).toBe('continue');
    expect(
      parseGoalOutcome('Contract: emit GOAL_BLOCKED: <reason> only when stuck.').status,
    ).toBe('continue');
    expect(
      parseGoalOutcome('Example:\n```\nGOAL_COMPLETE\n```\nStill running the suite.').status,
    ).toBe('continue');
    // Explicit labels still count.
    expect(parseGoalOutcome('Status: GOAL_COMPLETE').status).toBe('done');
    expect(parseGoalOutcome('Final — GOAL_COMPLETE').status).toBe('done');
  });

  it('continues when no marker ends the reply', () => {
    expect(parseGoalOutcome('Checkpoint 1 done, next I will run the build.').status).toBe(
      'continue',
    );
    expect(parseGoalOutcome('').status).toBe('continue');
    // A marker buried far earlier in the reply is not a stopping signal.
    expect(
      parseGoalOutcome('GOAL_COMPLETE\nline 2\nline 3\nline 4\nline 5\nstill working').status,
    ).toBe('continue');
  });
});

describe('evaluateGoalAfterRun', () => {
  it('ignores goals that are not active or runs without a final message', () => {
    expect(evaluateGoalAfterRun(goal({ status: 'paused' }), { content: '' }).action).toBe('none');
    expect(evaluateGoalAfterRun(goal({ status: 'done' }), { content: '' }).action).toBe('none');
    expect(evaluateGoalAfterRun(goal(), undefined).action).toBe('none');
  });

  it('pauses when the run was stopped by the user or errored', () => {
    const stopped = evaluateGoalAfterRun(goal(), { content: 'partial', stopped: true });
    expect(stopped).toMatchObject({ action: 'finish', status: 'paused', toastKind: 'info' });
    const errored = evaluateGoalAfterRun(goal(), { content: '', error: 'network down' });
    expect(errored).toMatchObject({ action: 'finish', status: 'paused', toastKind: 'error' });
    if (errored.action === 'finish') expect(errored.note).toContain('network down');
  });

  it('finishes as done or blocked when the model emits a marker', () => {
    expect(evaluateGoalAfterRun(goal(), { content: 'Verified.\nGOAL_COMPLETE' })).toMatchObject({
      action: 'finish',
      status: 'done',
    });
    const blocked = evaluateGoalAfterRun(goal(), {
      content: 'Need credentials.\nGOAL_BLOCKED: missing OPENAI_API_KEY',
    });
    expect(blocked).toMatchObject({
      action: 'finish',
      status: 'blocked',
      note: 'missing OPENAI_API_KEY',
    });
  });

  it('schedules the next checkpoint with a numbered continuation prompt', () => {
    const decision = evaluateGoalAfterRun(goal({ steps: 2 }), {
      content: 'Checkpoint done, more to do.',
    });
    expect(decision.action).toBe('continue');
    if (decision.action === 'continue') {
      expect(decision.step).toBe(3);
      expect(decision.prompt).toContain('automatic checkpoint 3 of 25');
    }
  });

  it('pauses at the safety cap instead of looping forever', () => {
    const decision = evaluateGoalAfterRun(goal({ steps: MAX_GOAL_STEPS }), {
      content: 'Still working.',
    });
    expect(decision).toMatchObject({ action: 'finish', status: 'paused' });
    if (decision.action === 'finish') expect(decision.note).toContain(`after ${MAX_GOAL_STEPS}`);
  });
});

describe('goal store actions', () => {
  function harness() {
    let state = {
      threads: [
        {
          id: 't1',
          title: 'Thread',
          providerId: 'openai-compatible:deepseek',
          model: 'deepseek-flash',
          messages: [],
          workspacePath: null,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 't2',
          title: 'Other',
          providerId: 'openai-compatible:deepseek',
          model: 'deepseek-flash',
          messages: [],
          workspacePath: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ] as Thread[],
      activeThreadId: 't1',
    } as unknown as AppState;
    const set = (patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => {
      const partial = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...partial };
    };
    const get = () => state;
    const actions = createGoalActions(set as never, get as never);
    return { actions, get };
  }

  it('sets, patches and clears goals only on the target thread', () => {
    const { actions, get } = harness();
    actions.setThreadGoal('t1', '  Make no mistakes  ');
    const t1 = get().threads.find((t) => t.id === 't1');
    const t2 = get().threads.find((t) => t.id === 't2');
    expect(t1?.goal).toMatchObject({
      objective: 'Make no mistakes',
      status: 'active',
      steps: 0,
    });
    expect(t2?.goal).toBeUndefined();

    actions.updateThreadGoal('t1', { steps: 2, status: 'paused', note: 'Paused by you.' });
    expect(get().threads.find((t) => t.id === 't1')?.goal).toMatchObject({
      steps: 2,
      status: 'paused',
      note: 'Paused by you.',
    });

    // Resuming clears the note.
    actions.updateThreadGoal('t1', { status: 'active', steps: 0, note: undefined });
    const resumed = get().threads.find((t) => t.id === 't1')?.goal;
    expect(resumed?.status).toBe('active');
    expect(resumed?.note).toBeUndefined();

    // Unknown thread ids are ignored.
    actions.setThreadGoal('missing', 'Nope');
    expect(get().threads.every((t) => t.goal?.objective !== 'Nope')).toBe(true);

    actions.clearThreadGoal('t1');
    expect(get().threads.find((t) => t.id === 't1')?.goal).toBeUndefined();
    expect(get().threads.find((t) => t.id === 't2')?.goal).toBeUndefined();
  });
});
