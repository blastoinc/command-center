# Command Center

This repository contains Command Center Web, the Cloudflare Worker API, the shared control plane and engine, and the client contracts. Command Center lives in `blastoinc/command-center-desktop`. Command Center Mobile and its CarPlay integration live in `blastoinc/command-center-mobile`.

Follow AGENTS.md, README.md, the v5 specs in spec/ and the API contract in contracts/api-v1.json. Keep deterministic work independent of Astra. Treat the three official app names as literals in all locales.

For Trust & Guardrails, follow the v1 contract in blastoinc/core (spec/trust-guardrails.blasto.json). Preserve legacy behavior when discovery lacks support. Keep fleet authorization and remediation gates in shared code, use the caller's Core session and localize error codes in both catalogs. Never expose credentials to models or include them in persisted state.
