# ADR-0001: Enterprise control plane foundation

**Status:** Accepted
**Date:** 2026-08-13
**Deciders:** HIGSGEN Studio Enterprise maintainers

## Context

The current Studio stores one production per directory under `projects/`. Markdown and JSON files are a useful portable production format, but in-memory process maps cannot support durable jobs, organization-level access, or a graph containing multiple sequences, shots, takes, and assets.

Phase 0 must add an enterprise control plane without breaking the existing editor or the `/higsgen` six-phase workflow and its approval and credit gates.

## Decision

Introduce a control-plane module with one versioned state contract and two storage adapters:

- `JsonPlatformStore` is the zero-dependency local default and writes atomically to `state/platform.json`.
- `PostgresPlatformStore` is selected by `DATABASE_URL` and stores the same contract transactionally in PostgreSQL.
- `PlatformService` owns organization membership, RBAC, Production Graph entities, durable jobs, and model-adapter discovery.
- Existing `projects/<slug>` directories remain the media source of truth during Phase 0 and are imported idempotently into a default organization and workspace.
- The graph hierarchy is Organization → Workspace → Production → Sequence → Scene → Shot → Take. Assets, approvals, and jobs attach to graph nodes by ID.

The first PostgreSQL implementation keeps the versioned document as JSONB. This provides transactional durability immediately while the API contract is still changing. Normalized read projections can be added behind the same store interface once query and reporting workloads are measured.

## Options Considered

### Option A: Replace all project files with normalized PostgreSQL tables now

| Dimension | Assessment |
|-----------|------------|
| Complexity | High |
| Migration risk | High |
| Query flexibility | High |
| Editor compatibility | Low without a long dual-write period |

**Pros:** Strong relational constraints and direct analytics.

**Cons:** A large-bang migration would put the working editor, Claude/Codex handoff files, and approval hooks at risk.

### Option B: Versioned control-plane contract with JSON and PostgreSQL adapters

| Dimension | Assessment |
|-----------|------------|
| Complexity | Medium |
| Migration risk | Low |
| Local setup | Zero dependency |
| Future normalization | Supported behind the store boundary |

**Pros:** Preserves current workflows, supports durable server state now, and creates a testable API boundary.

**Cons:** Cross-production analytics over the JSONB document will eventually need projections.

## Consequences

- Existing projects continue to work and can be exported without a database.
- Server restarts preserve job, graph, membership, and approval records.
- Authentication is intentionally not invented in Phase 0: callers identify a user through `x-higsgen-user-id`; local mode bootstraps an owner. SSO/SCIM belongs to the enterprise identity phase.
- PostgreSQL requires installing the optional `pg` package and applying `db/migrations/001_platform_state.sql`.
- Object bytes remain in project storage in Phase 0; assets receive graph records and storage keys so an S3-compatible byte store can replace the local provider later.

## Action Items

1. [x] Add the store boundary and Production Graph domain service.
2. [x] Add RBAC, durable jobs, model adapters, and legacy import.
3. [x] Expose `/api/platform/*` without changing existing API contracts.
4. [ ] Add S3-compatible object bytes and signed uploads.
5. [ ] Add normalized analytics projections after production query patterns are known.
