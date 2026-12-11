# Phase 0 — Design & decisions

**Status:** DONE

## Goal
Settle the market, regulatory and architecture questions before any code, so no later phase has to
re-derive them.

## Done
- `docs/decisions.md` -> 14 recorded decisions (D-01..D-14) with the rejected alternative and the reason.
- `docs/architecture.md` -> target folder structure, module wiring, request boundary.
- `progress.md` -> stack, conventions, phase table, rules for the next session.
- `CLAUDE.md` -> context budget rules (read progress.md first, never read the whole repo).

## Findings that constrain later phases
- GST live in Bhutan at 5% since 1 Jan 2026; Nu 5m threshold is **per business**, so it applies to
  client shops, not to us. Drives the Phase 5 invoice work and `shops.gst_registered`.
- GST Rules 2026 require a serially numbered tax invoice carrying the words "TAX INVOICE", an invoice
  number and a date. No e-invoicing mandate — no government integration needed.
- Both international internet gateways route through the Siliguri corridor; the country can go offline.
  Drives D-02 (same-origin menu) and the Phase 4 offline queue.
- Carrier NAT on B-Mobile / TashiCell makes per-IP rate limiting unusable. Drives D-06.
- QR payment literacy is already near-universal (100k+ registered QR merchants), so the table QR must be
  visually distinct from a Bhutan QR payment code. Drives the Phase 7 QR print spec.
- Competitors already sell QR menu + POS locally (aBit, TI Restro, StorePOS). Differentiator is the
  owner trust/reconciliation view, not feature breadth. Drives Phase 6 priority.
- RMA licensing bars unlicensed payment services. Drives D-01.

## Remaining
- [ ] Nothing. Phase closed.

## Gotchas
- `docs/decisions.md` is append-only in spirit: if a decision is reversed, add a new D-number that
  supersedes it rather than editing history.
