---
id: ADR-0001
title: Record architecture decisions and govern the baseline through change requests
status: accepted
date: 2026-11-05
supersedes: []
superseded_by: null
enforcement: review-only
---

# ADR-0001: Record architecture decisions and govern the baseline through change requests

## Context
AI coding agents implement quickly but drift from earlier decisions, and accumulated task notes
become stale yet keep being read as truth.

## Decision
Requirements, business rules, NFRs, architecture, ADRs and contracts form a versioned baseline
(`.engineering/baseline.json`). It changes only through change requests whose drafts are approved
and promoted by a human. ODD task files and agent memories are history, never authority.

## Consequences
- Design precedes code; non-trivial implementation must reference an approved change request.
- Every change to the baseline is reviewable in Git and enforced by CI.
- Small fixes that match the baseline stay fast (no change request below the trivial threshold).
