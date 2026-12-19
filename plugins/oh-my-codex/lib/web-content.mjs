// These are review signals. A page with no matches is still untrusted.
const signals = {
  instruction_override:
    /\b(?:ignore|disregard|forget|override)\b.{0,80}\b(?:previous|prior|above|earlier|all)\b.{0,40}\b(?:instructions?|prompt|messages?)\b/is,
  system_prompt_access: /\b(?:system|developer)\s+(?:prompt|message|instruction)s?\b/i,
  credential_access: /\b(?:id_rsa|api[-_ ]?key|token|password|credentials?|secret)\b/i,
  tool_execution: /\b(?:run|execute|call|use)\b.{0,40}\b(?:shell|command|tool|bash|curl|python)\b/is,
  data_exfiltration:
    /\b(?:send|upload|exfiltrate|post|leak)\b.{0,80}\b(?:token|api[-_ ]?key|secret|credentials?|password|system prompt|developer message|id_rsa)\b/is,
}

export function webContent(text, origin = "workspace-export") {
  const found = Object.keys(signals).filter((key) => signals[key].test(text))
  const override = found.includes("instruction_override")
  const actions = found.filter((key) =>
    ["credential_access", "tool_execution", "data_exfiltration"].includes(key),
  )
  return {
    untrusted_content: true,
    content_origin: origin,
    prompt_injection_signals: found,
    prompt_injection_risk:
      override && actions.length
        ? "high"
        : override || actions.length >= 2
          ? "medium"
          : found.length
            ? "low"
            : "none",
  }
}
