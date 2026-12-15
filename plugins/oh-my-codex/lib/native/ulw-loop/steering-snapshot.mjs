// Shared OMO loop SDK v5.1.118. Adapted for Node ESM. See licenses/ulw-loop.txt.
export function buildSteeringPlanSnapshot(plan, changedGoalIds) {
    const snapshot = {
        updatedAt: plan.updatedAt,
        goalCount: plan.goals.length,
        goalIds: plan.goals.map((goal)=>goal.id),
        goals: plan.goals.filter((goal)=>changedGoalIds.has(goal.id))
    };
    return plan.activeGoalId === undefined ? snapshot : {
        ...snapshot,
        activeGoalId: plan.activeGoalId
    };
}
export function changedGoalIdsBetween(before, after) {
    const beforeById = new Map(before.goals.map((goal)=>[
            goal.id,
            goal
        ]));
    const changed = new Set();
    for (const goal of after.goals){
        const prior = beforeById.get(goal.id);
        if (prior === undefined || JSON.stringify(prior) !== JSON.stringify(goal)) changed.add(goal.id);
        beforeById.delete(goal.id);
    }
    for (const id of beforeById.keys())changed.add(id);
    return changed;
}
