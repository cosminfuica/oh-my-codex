// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
import { criteriaFromInput, criterionId } from "./success-criteria-input.mjs";
import { UlwLoopError } from "./types.mjs";
function cleanLine(line) {
    return line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, "").trim();
}
function normalizeObjective(value) {
    return value.replace(/\s+/g, " ").trim();
}
function titleFromObjective(objective, fallback) {
    const firstLine = objective.split(/\r?\n/).map((line)=>line.trim()).find(Boolean) ?? fallback;
    return firstLine.length > 72 ? `${firstLine.slice(0, 69).trimEnd()}...` : firstLine;
}
function normalizeGoalId(title, index) {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36).replace(/-+$/g, "");
    return `G${String(index + 1).padStart(3, "0")}${slug ? `-${slug}` : ""}`;
}
function assertNonEmpty(value, label) {
    const trimmed = value?.trim();
    if (!trimmed) throw new UlwLoopError(`Missing ${label}.`, "ULW_LOOP_ARGUMENT_MISSING");
    return trimmed;
}
function truncateObjective(objective) {
    return objective.length > 80 ? `${objective.slice(0, 77).trimEnd()}...` : objective;
}
function replaceVia(goalId, id, surface) {
    return `Replace via omo_loop({ operation: "steer", kind: "revise_criterion", source: "finding", goalId: "${goalId}", criterionId: "${id}", scenario, expectedEvidence, evidence, rationale }) (or pass successCriteria to add-goal)`;
}
export function seedDefaultSuccessCriteria(goalIndex, objective, options = {}) {
    const subject = truncateObjective(normalizeObjective(objective) || `Goal ${goalIndex + 1}`);
    const goalId = options.goalId ?? `G${String(goalIndex + 1).padStart(3, "0")}`;
    const surface = options.surface ?? "lazycodex";
    const rows = [
        [
            "happy",
            `happy path for: ${subject}`,
            `observable happy-path proof for goal ${goalIndex + 1}`,
            true
        ],
        [
            "edge",
            "edge case (boundary/empty/malformed)",
            `boundary or malformed-input proof for: ${subject}`,
            true
        ],
        [
            "regression",
            "regression: adjacent surface still works",
            `regression proof for neighboring behavior after: ${subject}`,
            false
        ]
    ];
    return rows.map(([userModel, scenario, proof, essential], index)=>{
        const id = criterionId(index);
        return {
            id,
            scenario,
            userModel,
            expectedEvidence: `${replaceVia(goalId, id, surface)} with ${proof}.`,
            essential,
            capturedEvidence: null,
            status: "pending"
        };
    });
}
export function deriveGoalCandidates(brief) {
    const bulletGoals = brief.split(/\r?\n/).map((line)=>({
            original: line,
            cleaned: normalizeObjective(cleanLine(line))
        })).filter(({ cleaned })=>cleaned.length > 0 && cleaned.length <= 1200).filter(({ original, cleaned }, index, all)=>/^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(original) && all.findIndex((candidate)=>candidate.cleaned === cleaned) === index).map(({ cleaned })=>cleaned);
    const paragraphs = brief.split(/\n\s*\n/).map(normalizeObjective).filter((paragraph)=>paragraph.length > 0 && !paragraph.startsWith("#"));
    const selected = (bulletGoals.length > 0 ? bulletGoals : paragraphs).length > 0 ? bulletGoals.length > 0 ? bulletGoals : paragraphs : [
        "Complete the requested project objective."
    ];
    return selected.map((objective, index)=>({
            title: titleFromObjective(objective, `Goal ${index + 1}`),
            objective
        }));
}
export function makeGoal(title, objective, index, now, options = {}) {
    const cleanTitle = assertNonEmpty(title, "title");
    const cleanObjective = assertNonEmpty(objective, "objective");
    const id = normalizeGoalId(cleanTitle, index);
    const successCriteria = options.successCriteria === undefined ? seedDefaultSuccessCriteria(index, cleanObjective, {
        goalId: id,
        ...options.surface === undefined ? {} : {
            surface: options.surface
        }
    }) : criteriaFromInput(options.successCriteria);
    return {
        id,
        title: cleanTitle,
        objective: cleanObjective,
        status: "pending",
        successCriteria,
        attempt: 0,
        createdAt: now,
        updatedAt: now
    };
}
export function appendGoalToPlan(plan, title, objective, now, options = {}) {
    const goal = makeGoal(title, objective, plan.goals.length, now, options);
    plan.goals.push(goal);
    plan.updatedAt = now;
    return goal;
}
