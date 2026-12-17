// For independent X in [0,1], convexity bounds E exp(tX) by the Bernoulli
// MGF with the same mean. Invert n * KL(observed || mean) <= log(1/tail)
// for each side, keeping the outer endpoint even when no events were seen.
function endpoint(observed, cutoff, outer) {
  let inner = observed
  for (let i = 0; i < 54; i++) {
    const p = (inner + outer) / 2
    if (p === inner || p === outer) break
    const divergence =
      (observed === 0 ? 0 : observed * Math.log(observed / p)) +
      (observed === 1 ? 0 : (1 - observed) * Math.log((1 - observed) / (1 - p)))
    if (divergence > cutoff) outer = p
    else inner = p
  }
  return outer
}

function estimate(gains, losses, tasks, scale, margin, penalty) {
  if (!tasks) return { interval: { delta: null, lower: null, upper: null } }
  const win = gains / tasks / scale
  const loss = losses / tasks / scale
  const delta = (gains - losses) / tasks
  function bounds(n) {
    const cutoff = penalty / n
    return {
      delta,
      lower: scale * (endpoint(win, cutoff, 0) - endpoint(loss, cutoff, 1)),
      upper: scale * (endpoint(win, cutoff, 1) - endpoint(loss, cutoff, 0)),
    }
  }

  // Project the pilot's two directional means unchanged. Find the smallest fresh
  // task count with both errors strictly inside the margin. KL >= 2(x-p)^2
  // bounds the search. This plans precision only, without asserting power or parity.
  let min = 2
  let max = Math.floor(2 * penalty * (scale / margin) ** 2) + 1
  while (min < max) {
    const n = Math.floor((min + max) / 2)
    const { lower, upper } = bounds(n)
    if (delta - lower < margin && upper - delta < margin) max = n
    else min = n + 1
  }
  return { interval: bounds(tasks), magnitude: (gains + losses) / tasks, needed: min }
}

function scored(arm, compareQuality) {
  return (
    typeof arm?.pass === "boolean" &&
    (!compareQuality || (Number.isFinite(arm.quality) && arm.quality >= 0 && arm.quality <= 100))
  )
}

// Equal-weight task mean of candidate minus original. Repeats can be dependent
// within a task. Bonferroni splits 5% across all prespecified endpoint comparisons
// (9 families x 2 strata x 2 metrics per client) and four directional tails each.
export function paired(pairs, comparisons = 36, compareQuality = true) {
  if (!Number.isSafeInteger(comparisons) || comparisons < 1) throw new RangeError("Invalid comparison count")
  if (!Array.isArray(pairs)) throw new TypeError("Expected matched repetitions")
  const clusters = new Map()
  for (const { task, candidate, original } of pairs) {
    if (
      typeof task !== "string" ||
      !task.trim() ||
      !scored(candidate, compareQuality) ||
      !scored(original, compareQuality)
    ) {
      throw new TypeError("Expected a task and two scored arms")
    }
    const group = clusters.get(task) ?? { count: 0, wins: 0, losses: 0, quality: 0 }
    group.count++
    if (candidate.pass && !original.pass) group.wins++
    if (original.pass && !candidate.pass) group.losses++
    if (compareQuality) group.quality += candidate.quality - original.quality
    clusters.set(task, group)
  }

  let wins = 0
  let losses = 0
  let gains = 0
  let drops = 0
  for (const group of clusters.values()) {
    // Keep both binary discordance directions even if they cancel within a task.
    wins += group.wins / group.count
    losses += group.losses / group.count
    const change = group.quality / group.count
    gains += Math.max(change, 0)
    drops += Math.max(-change, 0)
  }
  const tasks = clusters.size
  const penalty = Math.log((4 * comparisons) / 0.05)
  const success = estimate(wins, losses, tasks, 1, 0.05, penalty)
  const quality = estimate(gains, drops, compareQuality ? tasks : 0, 100, 3, penalty)
  return {
    tasks,
    pairs: pairs.length,
    comparisons,
    success: success.interval,
    quality: quality.interval,
    calibration:
      tasks < 2 || !compareQuality
        ? null
        : {
            discordance: success.magnitude,
            meanAbsoluteQualityDifference: quality.magnitude,
            successTasks: success.needed,
            qualityTasks: quality.needed,
            requiredTasks: Math.max(success.needed, quality.needed),
          },
  }
}
