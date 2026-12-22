# Check event order

Use this when a second caller, retry, timeout, cancellation, close or reconnect can arrive between two steps of an operation. State the property the user depends on. For example, two callers retiring the same session should receive at most one first-retirement receipt.

## Model the boundary

List the shared state and the actions that can change it. Name the real function behind each action. Split at every await, callback or gap between lock acquisitions. A synchronized section can be one step. Include the actor that cancels, transfers ownership or retries. Bound IDs, queues and counters explicitly.

With an existing TLA-ts setup, use the project's version and conventions. A minimal model for `specs/tla/retirement.tla.ts` follows.

```ts
type Caller = "a" | "b"
let retired = false
let phase = { a: 0, b: 0 }
let observed = { a: false, b: false }
let first = 0

export function inspect(id: Caller) {
  if (phase[id] !== 0) return
  observed[id] = retired
  phase[id] = 1
}

export function retire(id: Caller) {
  if (phase[id] !== 1) return
  if (!observed[id]) first++
  retired = true
  phase[id] = 2
}

export const atMostOneFirst = () => first <= 1
```

Run the installed checker with `tla specs/tla/retirement.tla.ts -noTE` on Node 24 or newer. Inspect the result, exit status, explored states and bounds. An unsupported construct, timeout or parse failure leaves the property unverified. When the repository tracks models in a manifest, register the model with the relevant source paths.

Without a checker, enumerate the bounded schedules with the project's test runner. For this example, interleave the two ordered pairs of calls in every possible order. Each caller must inspect before retiring, which gives six schedules. For each one, start fresh, apply each action and check the invariant after every step. Report the exact bounds and any excluded behavior.

## Connect the model to the implementation

Both inspections can read `false` before either caller retires. Force that order in the actual implementation with controlled promises or lock barriers. Check that the old implementation fails. Move the decision under the lock that writes the new state and check both the model and the real path again.

For new behavior, remove the guard in a disposable copy to prove the check catches it. For a refactor, preserve the original invariant and coverage. Record a failing order, the observed effect, the corrected result and remaining limits. A bounded model cannot establish that the real transport delivered a message.
