export interface SkillLike {
  slug: string;
  name: string;
  description: string;
  instructions: string;
  embedding?: number[] | null;
}

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
}

export function keywordScore(text: string, skill: SkillLike): number {
  const textTokens = tokenize(text);
  if (textTokens.length === 0) return 0;
  const skillTokens = new Set(tokenize(`${skill.name} ${skill.description}`));
  let hits = 0;
  for (const token of textTokens) {
    if (skillTokens.has(token)) hits += 1;
  }
  const fraction = hits / textTokens.length;
  const namesSkill = tokenize(skill.name).some((token) => textTokens.includes(token));
  return namesSkill ? 1 : fraction;
}

export function cosine(a: number[], b: number[]): number {
  if (!a.length || !b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const value = a[i] ?? 0;
    normA += value * value;
  }
  for (let i = 0; i < b.length; i += 1) {
    const value = b[i] ?? 0;
    normB += value * value;
  }
  if (normA === 0 || normB === 0) return 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface ScoreOptions {
  minScore?: number;
  autoMatchLimit?: number;
  requestedSkills?: string[];
  textEmbedding?: number[];
}

export interface ScoredSkill {
  skill: SkillLike;
  score: number;
}

export function scoreSkills(skills: SkillLike[], text: string, options: ScoreOptions = {}): ScoredSkill[] {
  const minScore = options.minScore ?? 0.35;
  const autoMatchLimit = options.autoMatchLimit ?? 3;
  const scored: ScoredSkill[] = skills.map((skill) => {
    let score = 0.25 * keywordScore(text, skill);
    if (skill.embedding && options.textEmbedding && options.textEmbedding.length > 0) {
      score += 0.75 * cosine(skill.embedding, options.textEmbedding);
    }
    return { skill, score };
  });
  const selected = scored.filter((entry) => entry.score >= minScore || keywordScore(text, entry.skill) >= 0.5);
  selected.sort((a, b) => b.score - a.score || a.skill.slug.localeCompare(b.skill.slug));
  const top = selected.slice(0, autoMatchLimit);
  const requested = (options.requestedSkills ?? []).filter((slug) => skills.some((skill) => skill.slug === slug));
  const chosen = new Map<string, ScoredSkill>();
  for (const entry of top) chosen.set(entry.skill.slug, entry);
  for (const slug of requested) {
    if (!chosen.has(slug) && skills.some((skill) => skill.slug === slug)) {
      const entry = scored.find((item) => item.skill.slug === slug);
      if (entry) chosen.set(slug, entry);
    }
  }
  return [...chosen.values()];
}

export interface SkillBlockSkill {
  slug: string;
  name: string;
  instructions: string;
}

export interface SkillBlock {
  skills: SkillBlockSkill[];
  truncated: boolean;
}

export function buildSkillContext(skills: SkillLike[], options: { maxInstructionsChars?: number; tokenBudget?: number } = {}): SkillBlock {
  const maxInstructionsChars = options.maxInstructionsChars ?? 6000;
  const tokenBudget = Math.max(0, options.tokenBudget ?? 2000);
  const blocks: SkillBlockSkill[] = [];
  let usedTokens = 0;
  let truncated = false;
  for (const skill of skills) {
    const remainingTokens = tokenBudget - usedTokens;
    if (remainingTokens <= 0) {
      truncated = true;
      break;
    }
    let instructions = skill.instructions;
    if (instructions.length > maxInstructionsChars) {
      instructions = instructions.slice(0, maxInstructionsChars);
      truncated = true;
    }
    const cost = Math.ceil(instructions.length / 4);
    if (cost > remainingTokens) {
      truncated = true;
      if (usedTokens > 0) break;
      instructions = instructions.slice(0, remainingTokens * 4);
      blocks.push({ slug: skill.slug, name: skill.name, instructions });
      break;
    }
    blocks.push({ slug: skill.slug, name: skill.name, instructions });
    usedTokens += Math.ceil(instructions.length / 4);
  }
  return { skills: blocks, truncated };
}
