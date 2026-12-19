# Billing

A use case is the living spec for one capability. Extend it in place by adding scenarios; do not
write a new ADR for a behaviour change. Git history is the changelog.

| ID | Use case | Notes |
|---|---|---|
| BIL-1 | A customer can pay an invoice | Replace this row |

Scenarios are optional. Each one is a heading `### <use case>.S<n> Title` followed by Given/When/Then
lines. A test whose title contains `[BIL-1.S1]` proves it, and `STATUS.md` shows which scenarios
have code and a test.

### BIL-1.S1 Pay with a saved card
- Given an open invoice and a saved card
- When the customer confirms payment
- Then the invoice is marked paid and a receipt is sent
