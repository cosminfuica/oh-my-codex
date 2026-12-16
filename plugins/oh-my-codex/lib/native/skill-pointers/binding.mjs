// OMO v5.1.132, skill-pointers/index.ts. Adapted for Codex, see NOTICE.md.
const BIND_LEAD = String.raw`^\s*(?:\[(?:Image|Pasted text)\b[^\]\n]*\]\s*)*`
const BIND_VERB = String.raw`(?:run|start|use|do|execute)`
const NO_QUESTION = String.raw`(?![\s\S]*[?\uFF1F])`
const BIND_FOLLOW = String.raw`(?=\s*(?:$|[,!:;\n\0]|\.(?:\s|$)|(?:to|on|for|with|and|now|here)\b))${NO_QUESTION}`
const KOREAN_VERB = String.raw`\s*(?:(?:으로|로|를|을)\s*)?(?:돌려줘|실행해줘|써줘|해줘|돌려|실행해)(?=\s*(?:[.!\n]|$))${NO_QUESTION}`
const bindingForms = (command, keyword) =>
  new RegExp(
    [
      String.raw`${BIND_LEAD}\/(?:skill:)?${command}(?=\s|$)${NO_QUESTION}`,
      String.raw`${BIND_LEAD}${BIND_VERB}\s+${keyword}${BIND_FOLLOW}`,
      String.raw`${BIND_LEAD}${keyword}${KOREAN_VERB}`,
    ].join("|"),
    "i",
  )
const MASS_KEYWORD = String.raw`(?:mass[\s-]*ulw|ulw[\s-]*mass|mulw)`
export const mass = bindingForms(
  String.raw`(?:mass-ulw|mulw)`,
  String.raw`${MASS_KEYWORD}(?:[\s-]*research)?`,
)
export const research = bindingForms(
  String.raw`(?:ulw-research|(?:mass-ulw|mulw)\s+research)`,
  String.raw`(?:ulw|${MASS_KEYWORD})[\s-]*research`,
)
