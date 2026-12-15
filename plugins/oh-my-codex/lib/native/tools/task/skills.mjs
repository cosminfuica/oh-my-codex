// OMO v5.1.118, senpi-task/src/tools/task/skills.ts. Adapted for Codex, see NOTICE.md.
import { dirname } from "node:path"
export function buildSkillPrepend(skills, prompt) {
    if (skills.length === 0) return prompt;
    const block = skills.map((skill)=>{
        if (skill.location === undefined) return `<skill name="${skill.name}">\n${skill.content}\n</skill>`;
        return [
            `<skill name="${skill.name}" location="${skill.location}">`,
            `References are relative to ${dirname(skill.location)}.`,
            "",
            skill.content,
            "</skill>"
        ].join("\n");
    }).join("\n\n");
    return `${block}\n\n${prompt}`;
}
export function skillBody(raw) {
    const normalized = raw.replace(/\r\n?/g, "\n");
    if (!normalized.startsWith("---\n")) return raw;
    const closing = normalized.indexOf("\n---", 4);
    if (closing < 0) return raw;
    return normalized.slice(closing + 4).replace(/^\n/, "").trim();
}
