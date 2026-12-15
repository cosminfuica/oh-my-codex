// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
export function normalizeDriverObjective(value) {
    return value.replace(/\s+/g, " ").trim();
}
export function acknowledgedDriverObjectives(plan) {
    return plan.acknowledgedDriverObjectives ?? [];
}
export function acknowledgeDriverObjective(plan, objective) {
    if (objective === undefined) return false;
    const normalized = normalizeDriverObjective(objective);
    if (!normalized || acknowledgedDriverObjectives(plan).includes(normalized)) return false;
    plan.acknowledgedDriverObjectives = [
        ...acknowledgedDriverObjectives(plan),
        normalized
    ];
    return true;
}
