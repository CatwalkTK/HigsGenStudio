# ADR-0005: Enterprise Identity, Object Storage, and Analytics

**Status:** Accepted
**Date:** 2026-08-13
**Deciders:** HIGSGEN Studio Enterprise maintainers

## Context

The first control-plane release accepted an identity header, kept media bytes in project directories, and stored
PostgreSQL state as one JSONB document. Those choices preserved local compatibility but were not sufficient for an
externally reachable multi-user deployment, horizontally scaled media transfer, or operational reporting.

The existing portable project format, RBAC matrix, approval gates, and credit guard must remain unchanged.

## Decision

- Add one request-authentication boundary with three explicit identities:
  - `local` always resolves to the configured local owner and ignores caller-supplied identity headers.
  - `oidc` verifies RS256/ES256 JWT signatures from a cached JWKS, plus issuer, audience, expiry, not-before, and a configurable user claim.
- `trusted-proxy` accepts a user header only when a timing-safe shared-secret check succeeds.
- Trusted-proxy writes also require a non-simple CSRF header; Studio sets it on every mutating request.
- Production defaults to OIDC and fails closed when issuer or audience configuration is missing.
- Durable workers may use a separate constant-time verified service bearer token. The service user still passes normal RBAC checks.
- Protect Studio APIs and project-file delivery. Static application files and the non-sensitive health endpoint remain public so a reverse proxy can perform the login flow.
- Add an S3-compatible storage provider that issues scoped AWS SigV4 PUT/GET URLs. An upload remains `uploading` until a server-side HEAD request verifies existence and exact declared size.
- Keep local project storage for portable projects. New enterprise uploads use organization/workspace/production-scoped object keys.
- Materialize Organization, Workspace, Production, Asset, Job, and Cinema Execution analytics tables inside the same PostgreSQL transaction that updates the canonical state document.
- Expose an RBAC-protected organization summary API. The normalized tables remain available for BI and reporting tools.

## Options Considered

### Option A: Vendor-specific identity, AWS SDK, and external ETL

| Dimension | Assessment |
|-----------|------------|
| Initial delivery | Slow |
| Vendor coupling | High |
| Operational features | High |
| Local compatibility | Medium |

**Pros:** Rich provider integrations and mature external analytics tooling.

**Cons:** Adds multiple infrastructure dependencies before deployment patterns are known and makes MinIO-compatible local operation harder.

### Option B: Standards-based boundaries in the existing Node service

| Dimension | Assessment |
|-----------|------------|
| Initial delivery | Moderate |
| Vendor coupling | Low |
| Operational features | Sufficient |
| Local compatibility | High |

**Pros:** Works with standard OIDC providers and S3-compatible services, preserves zero-configuration local mode, and keeps state plus projections atomic.

**Cons:** Interactive browser login remains the responsibility of the trusted proxy, and projection rebuild cost grows with the control-plane document.

## Consequences

- A raw `x-higsgen-user-id` can no longer impersonate another user.
- Direct API clients can use OIDC; browser deployments should use an SSO-aware trusted proxy so media requests receive the same verified identity.
- S3 credentials remain server-side. Clients receive only short-lived, object-scoped URLs.
- Analytics queries no longer need JSONB traversal.
- Projection synchronization currently rebuilds the small singleton projection within the state transaction. It should move to revision-based incremental updates if measured transaction time becomes material.

## Action Items

1. [x] Add OIDC, trusted-proxy, local, and service-token authentication tests and middleware.
2. [x] Enforce authenticated identity through platform APIs, Studio APIs, file delivery, and RBAC.
3. [x] Add S3-compatible signed upload, verification, and download lifecycle.
4. [x] Add PostgreSQL analytics schema, transactional projection, and organization summary API.
5. [x] Add HTTP, restart, PostgreSQL, FFmpeg, and browser CI coverage.
