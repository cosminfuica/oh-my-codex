import type { Rule } from "../rule.ts"
import { COLOR_RULES } from "./color/index.ts"
import { TYPOGRAPHY_RULES } from "./typography/index.ts"
import { LAYOUT_RULES } from "./layout/index.ts"
import { DECORATION_RULES } from "./decoration/index.ts"
import { COPY_RULES } from "./copy/index.ts"
import { SOURCE_RULES } from "./source/index.ts"

export const ALL_RULES: readonly Rule[] = [
  ...COLOR_RULES,
  ...TYPOGRAPHY_RULES,
  ...LAYOUT_RULES,
  ...DECORATION_RULES,
  ...COPY_RULES,
  ...SOURCE_RULES,
]
