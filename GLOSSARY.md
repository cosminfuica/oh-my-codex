# Oh My Codex

Oh My Codex coordinates work across Codex agents and tracks how they
verify the result.

## Language

**Run**:
A coordinated effort toward one objective, made up of one or more **Tasks**.

**Task**:
A unit of work in a **Run** with its own acceptance criteria.
A **Task** keeps its identity across retries.
_Avoid_: Ticket, attempt

**Attempt**:
One try at completing a **Task**, beginning with a **Claim**.

**Claim**:
A reservation of a ready **Task** for a new **Attempt**.
A **Claim** can exist before a **Worker** is assigned.
_Avoid_: Worker launch

**Lead**:
The agent responsible for coordinating a **Run** and recording its outcomes.

**Worker**:
A Codex agent launched to carry out work delegated by the **Lead**.

**Role**:
The responsibility a **Worker** takes on, such as exploration or review.

**Category**:
A classification of the work by its nature or difficulty, such as
a mechanical edit or a complex investigation.
