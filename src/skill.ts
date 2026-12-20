import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Skill, type Plugin } from "@opencode/plugin";

export const SKILL_ID = "subagent-tools";
export const SKILL_NAME = "Subagent Tools";
export const SKILL_DESCRIPTION =
  "Use the subagent tools to inspect and message OpenCode subagent sessions. " +
  'Use this skill whenever you launch a subagent with the built-in subagent tool, or need to check on, message, or follow up with a child or descendant session — for example when the user asks to send an instruction, correction, or follow-up to an existing subagent, when a child seems stuck, waits on a permission, edits the wrong file, runs expensive background work, or when a <subagent> report arrives with state="running". ' +
  "Covers the list, usage, activity, and send tools, plus read policy, permissions, nested descendants, and token and context usage.";
export const SKILL_PATH = fileURLToPath(new URL("../SKILL.md", import.meta.url));

/** Read the name/description from a SKILL.md frontmatter block and return the body. */
export const parseSkillFile = (
  text: string,
): { name?: string; description?: string; content: string } => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { content: text };
  const meta = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key && value) meta.set(key, value);
  }
  return {
    name: meta.get("name"),
    description: meta.get("description"),
    content: text.slice(match[0].length),
  };
};

/**
 * Register the bundled SKILL.md as a model-facing skill. The tools remain the
 * source of truth; a missing skill file only skips the optional guide.
 */
export const registerSkill = async (skill: Plugin.Context["skill"]) => {
  try {
    const skillText = await readFile(SKILL_PATH, "utf8");
    const parsed = parseSkillFile(skillText);
    return await skill.transform((editor) => {
      editor.add({
        id: Skill.ID.make(SKILL_ID),
        name: Skill.Name.make(parsed.name ?? SKILL_NAME),
        description: parsed.description ?? SKILL_DESCRIPTION,
        path: Skill.Info.fields.path.make(SKILL_PATH),
        content: parsed.content,
      });
    });
  } catch {
    // A missing or unreadable SKILL.md only skips the optional guide.
    return undefined;
  }
};
