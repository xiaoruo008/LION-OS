# Architecture

LION OS is built around a supervised execution loop. The layers are intentionally separable so contributors can improve one part without granting hidden authority to another.

```mermaid
flowchart TB
  UI[Desktop operator surface] --> GW[Gateway and task events]
  GW --> ORCH[Orchestration and role routing]
  ORCH --> WORK[Workers and bounded tools]
  WORK --> MODELS[Local models and provider adapters]
  WORK --> ART[Works and artifacts]
  WORK --> VER[Verifier and evidence]
  VER --> UI
  ART --> MEM[Scoped memory and approved corrections]
  MEM --> ORCH
  POL[Policy, permissions, secrets boundary] -.-> GW
  POL -.-> ORCH
  POL -.-> WORK
```

## Layers

- **Desktop and gateway** expose tasks, progress, approvals, and saved works.
- **Orchestration** selects role, workflow, model route, and tool scope. It does not grant spending or publishing authority by itself.
- **Workers** perform bounded file, image, browser, media, and provider operations.
- **Models** are interchangeable local or remote providers. Model availability, hardware, license, and cost are explicit inputs.
- **VLM and Verifier** emit structured results. Insufficient evidence stays `UNKNOWN` rather than becoming a guessed success.
- **Works** stores deliverables and provenance. **Memory** stores approved, scoped corrections by workspace, customer, product, or SKU.
- **Policy** separates credentials, customer data, and irreversible actions from general task planning.

## Current implementation

The current source includes the desktop workspace, services, portable scripts, model router metadata, local catalog workflow, test fixtures, and Hermes Agent source under `third_party/hermes-agent`. Optional Qwen and llama.cpp artifacts are downloaded by the verified installer. Read `CAPABILITY_AUDIT.md` and `OPEN_SOURCE_RUNTIME_INVENTORY.md` for verified boundaries.

## Design rules

1. Every consequential action has an approval boundary.
2. Every generated work should have provenance and a visible state.
3. Unknown evidence is preserved as unknown.
4. Memory is scoped and cannot silently cross customers.
5. Third-party licenses remain attached to their artifacts.
6. Tests and fixtures are part of the feature, not an afterthought.
