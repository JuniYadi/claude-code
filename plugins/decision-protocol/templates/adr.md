---
adr: ADR-0001
decisions:
  D1:
    title: Short statement of the decision
    state: proposed        # proposed | accepted | superseded | rejected. A human accepts it.
    paths: ["src/billing/**"]
    protected: false
    use_cases: [BIL-1]
    # amends: [ADR-0001.D1]       # extends an accepted decision that governs the same code
    # supersedes: [ADR-0001.D1]   # replaces it; mark the old one state: superseded + superseded_by
    # external: true              # depends on a third-party API, library or service
    # research: [docs/research/provider-api.md]   # required when external: true
---

# ADR-0001: Title

One ADR per feature area. When the feature grows, add a decision (D2, D3) here, or amend an
existing one under "Amendments". Open a new ADR only for a separate area or a reversal.

## Context
Why this decision is needed. Link the PRD use case and its scenarios.

## Decision
D1: what we will do, in one or two sentences.

### D1: why this way
The reasoning behind each step or choice, and what was rejected. `dp.mjs why <file or id>` prints
this section, so write it to answer "why is it done like this?" on its own.

## Consequences
What becomes easier or harder. What a test must prove.

## Amendments
- YYYY-MM-DD: what changed in D1 and why (keep the original text above intact).
