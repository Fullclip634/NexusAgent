import { describe, expect, it } from 'vitest';
import {
  filterEnabledSkills,
  isSkillDisabled,
  skillSourceLabel,
  type SkillInfo,
} from '../lib/projectContext';

const SKILLS: SkillInfo[] = [
  {
    name: 'deploy-staging',
    description: 'Deploy to staging',
    path: '/ws/.claude/skills/deploy-staging/SKILL.md',
    relativePath: '.claude/skills/deploy-staging/SKILL.md',
    source: 'claude',
  },
  {
    name: 'pdf-tools',
    description: 'Read PDFs',
    path: '/home/u/.agents/skills/pdf-tools/SKILL.md',
    relativePath: null,
    source: 'agents',
  },
];

describe('skill helpers', () => {
  it('keeps every skill when none are disabled', () => {
    expect(filterEnabledSkills(SKILLS, undefined)).toEqual(SKILLS);
    expect(filterEnabledSkills(SKILLS, [])).toEqual(SKILLS);
    expect(isSkillDisabled(SKILLS[0], undefined)).toBe(false);
  });

  it('filters by exact SKILL.md path and only affects the matching skill', () => {
    const disabled = ['/ws/.claude/skills/deploy-staging/SKILL.md'];
    expect(isSkillDisabled(SKILLS[0], disabled)).toBe(true);
    expect(isSkillDisabled(SKILLS[1], disabled)).toBe(false);
    expect(filterEnabledSkills(SKILLS, disabled)).toEqual([SKILLS[1]]);
  });

  it('labels project and user source folders', () => {
    expect(skillSourceLabel(SKILLS[0])).toBe('.claude/skills');
    expect(skillSourceLabel(SKILLS[1])).toBe('~/.agents/skills');
  });
});
