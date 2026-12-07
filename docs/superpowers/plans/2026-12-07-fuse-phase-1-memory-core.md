# FUSE Phase 1 — Memory Core

**Status:** Implementation complete and verified; first indexing of the configured user memory root awaits embedding-role assignment. See [`docs/phase-reports/phase-1.md`](../../phase-reports/phase-1.md).  
**Prerequisite:** Phase 0 foundation  
**Goal:** Make Desktop Markdown the canonical store and provide safe, rebuildable, cited hybrid retrieval.

## Roadmap scope

This phase implements the Phase 1 section of `docs/superpowers/specs/2026-12-07-fuse-design.md`:

- Atomic file store, path policy, frontmatter parser, chunker, hashing and reconciliation.
- Ollama embeddings plus PostgreSQL pgvector and full-text search.
- Hybrid retrieval with citations, project/path awareness, recency and importance.
- Version snapshots, proposals, conflicts, review, restore and Memory Explorer.
- Rebuild-from-files verification.

## Delivery order

1. Harden the file store and parse managed Markdown with validated frontmatter.
2. Add database records and a migration for documents, chunks, versions, proposals, conflicts and retrieval logs.
3. Add stable Markdown chunking and a manifest reconciliation/index rebuild service.
4. Add the 1024-dimensional Ollama embedding path and hybrid full-text/vector retrieval.
5. Add versioned writes, proposal review, conflict reporting, archive and restore operations.
6. Add memory tree/file/search/reindex/proposal/version APIs and an Explorer UI.
7. Verify that deleting derived index rows and rebuilding from files restores equivalent retrieval results.

## Acceptance

- [x] Markdown files remain the canonical source and are readable outside FUSE.
- [x] All managed writes are atomic and path-validated; overwrites create version snapshots first.
- [x] Reconciliation detects file/database drift and can rebuild the index from Markdown alone.
- [x] Secret documents are excluded from embedding and normal retrieval.
- [x] Retrieval combines text and vector results, returns paths/line ranges, and stays within a context budget.
- [x] Memory edits and extracted facts are reviewable proposals with evidence and rollback history.
- [x] Unit, integration and e2e checks pass for this slice; results are recorded in the Phase 1 report.

## Current implementation notes

`packages/memory` now implements the Phase 1 scope above. The live configured memory root has not been indexed yet because Setup currently has no assigned model roles; assign an embedding model and run Reindex memory to populate it.
