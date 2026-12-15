// OMO v5.1.118, senpi-task/src/category/openai-categories.ts. Adapted for Codex, see NOTICE.md.
function modelNameOf(model) {
    const modelName = model.includes("/") ? model.split("/").pop() ?? model : model;
    return modelName.toLowerCase();
}
function isGpt5_5Or5_6Model(model) {
    const normalized = modelNameOf(model);
    return normalized.includes("gpt-5.5") || normalized.includes("gpt-5-5") || normalized.includes("gpt-5.6") || normalized.includes("gpt-5-6");
}
export function isGpt6Model(model) {
    return modelNameOf(model).includes("gpt-6");
}
function isGptDeepLaneModel(model) {
    return model !== undefined && (isGpt6Model(model) || isGpt5_5Or5_6Model(model));
}
export function resolveUltrabrainCategoryPromptAppend(model) {
    if (model && isGpt6Model(model)) {
        return "ultrabrain";
    }
    return "ultrabrain-classic";
}
export function resolveDeepCategoryPromptAppend(model) {
    return isGptDeepLaneModel(model) ? "deep" : "deep-classic";
}
export function resolveUnspecifiedHighCategoryPromptAppend(model) {
    if (model && isGpt6Model(model)) {
        return "unspecified-high";
    }
    return "unspecified-high-classic";
}
