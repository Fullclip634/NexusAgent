import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime, readWorkspaceFileByRelative } from './tauriBridge';

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  relativePath: string | null;
  source: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const rulesCache = new Map<string, CacheEntry<string>>();
const skillsCache = new Map<string, CacheEntry<SkillInfo[]>>();
const CACHE_TTL_MS = 20_000;

/** True when the user switched this skill off in Settings (keyed by the SKILL.md path). */
export function isSkillDisabled(
  skill: SkillInfo,
  disabledPaths: string[] | undefined,
): boolean {
  return Array.isArray(disabledPaths) && disabledPaths.includes(skill.path);
}

/** Keeps only the skills that are not disabled, preserving discovery order. */
export function filterEnabledSkills(
  skills: SkillInfo[],
  disabledPaths: string[] | undefined,
): SkillInfo[] {
  if (!Array.isArray(disabledPaths) || disabledPaths.length === 0) return skills;
  const disabled = new Set(disabledPaths);
  return skills.filter((skill) => !disabled.has(skill.path));
}

/** Human label for the folder a skill came from (e.g. `.claude/skills`, `~/.agents/skills`). */
export function skillSourceLabel(skill: SkillInfo): string {
  const base = `.${skill.source || 'agents'}/skills`;
  return skill.relativePath ? base : `~/${base}`;
}

export function buildProjectRulesBlock(rulesText: string): string {
  if (!rulesText.trim()) return '';
  return `Workspace rules and conventions (from AGENTS.md / CLAUDE.md — follow these):\n\n${rulesText}`;
}

export function buildSkillsCatalogBlock(skills: SkillInfo[]): string {
  if (skills.length === 0) return '';
  const lines = skills.slice(0, 60).map((s) => {
    const ref = s.relativePath
      ? `Read with read_file path="${s.relativePath}"`
      : `User skill — read with read_file path="${s.path}"`;
    return `- ${s.name}: ${s.description || 'Custom agent skill'} (${ref})`;
  });
  return [
    'Available agent skills (SKILL.md workflows). When the user request matches a skill, read its SKILL.md with read_file (or when invoked via /skill-name, follow the skill instructions provided) before acting:',
    ...lines,
  ].join('\n');
}

export async function loadProjectRules(workspacePath: string): Promise<string> {
  if (!isTauriRuntime()) return '';
  const cached = rulesCache.get(workspacePath);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const names = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'];
  const parts: string[] = [];
  let total = 0;
  for (const name of names) {
    if (total >= 24_000) break;
    const text = await readWorkspaceFileByRelative(workspacePath, name).catch(() => null);
    if (text && text.trim()) {
      const clipped = text.slice(0, Math.min(12_000, 24_000 - total));
      total += clipped.length;
      parts.push(`--- ${name} ---\n${clipped}`);
    }
  }
  const value = parts.join('\n\n');
  rulesCache.set(workspacePath, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

export async function loadWorkspaceSkills(workspacePath: string): Promise<SkillInfo[]> {
  if (!isTauriRuntime()) return [];
  const cached = skillsCache.get(workspacePath);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  try {
    const skills = await invoke<SkillInfo[]>('list_workspace_skills', {
      workspacePath,
    });
    skillsCache.set(workspacePath, {
      value: skills ?? [],
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return skills ?? [];
  } catch {
    return [];
  }
}

export async function loadSkillContent(skill: SkillInfo): Promise<string> {
  if (!isTauriRuntime()) return '';
  const text = await invoke<string>('read_skill_file_safe', { path: skill.path }).catch(() => '');
  return (text ?? '').slice(0, 40_000);
}

export function invalidateProjectContextCache() {
  rulesCache.clear();
  skillsCache.clear();
}
