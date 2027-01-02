![LION OS](media/banner.png)

<p align="center">
  <a href="https://xiaoruo008.github.io/LION-OS/"><b>Product tour</b></a> ·
  <a href="QUICKSTART.md"><b>Quick start</b></a> ·
  <a href="ARCHITECTURE.md"><b>Architecture</b></a> ·
  <a href="VISION.md"><b>Vision</b></a> ·
  <a href="https://github.com/xiaoruo008/LION-OS/discussions"><b>Discussions</b></a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

**[Try the product price lab](docs/price-lab.html)** — download the raw HTML and open it locally. No setup. Check that the clear cup stays blank, the blue cup keeps 69 and the gift keeps 0. This standalone demo only reads the sample card format.

# LION OS

## The open-source operating system for AI employees

**One operator. An entire AI commerce team.**

We are not building another AI assistant. We are building an open system where AI employees can think, collaborate, execute real work, learn from human experience, and accumulate reusable business intelligence.

LION OS starts with cross-border commerce because it is a demanding, measurable environment. Product research, localization, creative production, storefront operations, marketing, customer support, and reporting are connected workflows. Our long-term goal is a general operating system for AI employees that can take responsibility for complete business work under human control.

> The ambition is large. The current release is deliberately honest. Read the capability audit before treating a roadmap item as shipped.

[30-second demo](https://xiaoruo008.github.io/LION-OS/media/demo-30.mp4) · [60-second walkthrough](https://xiaoruo008.github.io/LION-OS/media/demo-60.mp4) · [Discussions](https://github.com/xiaoruo008/LION-OS/discussions)

![Captured desktop workflow](media/workflow.gif)

## What we are building

LION OS is organized as an AI company rather than a chat window. A human defines the goal and approves consequential decisions. The system decomposes work, assigns specialist roles, calls tools, records evidence, verifies outputs, and preserves approved experience for later work.

### 26 roles across 9 departments

| Department | Roles |
| --- | --- |
| Strategy and operations | CEO strategy analyst, operations analyst, project manager |
| Market intelligence | market researcher, competitor analyst, trend researcher |
| Product and supply chain | sourcing specialist, product analyst, supply-chain specialist |
| Creative and visual | creative director, graphic designer, product visual designer |
| Video and production | video director, video editor, advertising producer |
| Store and operations | store operator, listing specialist, SEO/GEO specialist |
| Growth and marketing | social media operator, ads specialist, creator partnerships specialist |
| Sales and customer success | sales specialist, CRM specialist, customer support specialist |
| Data and enablement | data analyst, finance analyst, training and knowledge specialist |

These are open role definitions and collaboration targets. They are not 26 independent chatbots. Contributors can improve each role's skills, permissions, tools, evaluation sets, and workflows.

## The LION LOOP

```mermaid
flowchart LR
  A[Human goal] --> B[Business understanding]
  B --> C[26 specialist roles]
  C --> D[Intelligent orchestration]
  D --> E[Professional execution]
  E --> F[Verifier and evidence]
  F --> G[Works: real deliverables]
  G --> H[Human approval and correction]
  H --> I[Learning system]
  I --> B
  G --> J[Business outcomes]
  J --> I
```

The loop has six engineering challenges. Execution produces an artifact. Orchestration decides who should act and in what order. Verification keeps uncertainty visible. Human correction becomes scoped experience. Business feedback tells us whether work was useful. Reusable memory makes the next task better without leaking data across customers or projects.

## What the system is intended to cover

The long-term surface includes product and market intelligence, image production, video production, storefront operations, social marketing, sales, customer support, and business analytics. It includes product recognition, multilingual listings, SEO/GEO, creative briefs, storyboards, editing workflows, browser automation, CRM integrations, and local model runtimes where the licenses and hardware permit.

Those are product goals, not claims that every item is complete today. The current source release has a verified local catalog workflow, desktop services, worker and tool boundaries, model metadata, VLM schemas, portable scripts, tests, and a documented Hermes integration. Full video export, production publishing, Whisper, ComfyUI, CUDA bundles, and external provider operations remain optional or unverified. See [CAPABILITY_AUDIT.md](CAPABILITY_AUDIT.md).

## Current verified path

```powershell
git clone https://github.com/xiaoruo008/LION-OS.git
cd LION-OS
python -m pip install -r requirements.txt
npm ci
npm run build
npm test
npm start
```

The verified baseline runs on Windows x64 with Node 22.23.x and Python 3.12. The catalog test can run with CPU and Pillow. Optional Qwen GGUF models and llama.cpp are downloaded by `distribution/install-windows.ps1` after upstream license acceptance and SHA-256 checks.

## Architecture

![System map](media/architecture.png)

- **Desktop and gateway** provide the operator surface and scoped task events.
- **Workers and services** read files, build drafts, persist task state, and expose bounded tools.
- **Gateway, Hermes and Pi adapters** connect agent systems without granting automatic authority.
- **Model routing** selects a local or provider path from task type, model availability, and hardware.
- **VLM and Verifier** return structured evidence and preserve `UNKNOWN` when evidence is insufficient.
- **Works and Memory** keep deliverables and approved corrections scoped to workspace, customer, and product.

Read [ARCHITECTURE.md](ARCHITECTURE.md), [AGENTS.md](AGENTS.md), [WORKFLOWS.md](WORKFLOWS.md), and [MEMORY.md](MEMORY.md).

## Why contribute

This project is a chance to work on a new software category. The hard problems are open:

- multi-agent orchestration with bounded authority
- computer use and browser automation that can be audited
- multimodal evidence, OCR, and product consistency checks
- local model serving across Windows, Linux, macOS, CPU and GPU paths
- memory systems that learn from corrections without mixing customer data
- media pipelines with editable artifacts and measurable quality checks
- business intelligence that connects work to real outcomes
- developer tooling, fixtures, security, documentation, and community operations

You can contribute a specialist skill, a role definition, a provider adapter, a verifier, a benchmark, a workflow fixture, a UI surface, or a small documentation improvement. Start with [COMMUNITY_RECRUITING.md](COMMUNITY_RECRUITING.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Open-source principles

LION first-party architecture, role definitions, skills interfaces, orchestration, memory, verifier, works, tests, and documentation are open for community development under Apache-2.0. Third-party software keeps its own license. API keys, OAuth credentials, customer data, private orders, and artifacts without redistribution rights never belong in this repository.

The clone is a source release, not an 11 GB binary image. See [OPEN_SOURCE_RUNTIME_INVENTORY.md](OPEN_SOURCE_RUNTIME_INVENTORY.md), [NOTICE](NOTICE), and [THIRD_PARTY.md](THIRD_PARTY.md).

## Roadmap

Read [ROADMAP.md](ROADMAP.md). The roadmap is a direction and an engineering queue. It does not turn an unverified capability into a product claim.

## Community and commercial collaboration

Discussions are open for architecture, benchmarks, commerce workflows, and maintainer proposals. We welcome researchers, operators, designers, tool builders, and engineers. Sponsorship and supervised integration proposals are documented in [SPONSORS.md](SPONSORS.md). No sponsor, customer, revenue figure, or partnership is announced unless it is verified.

## License

[Apache-2.0](LICENSE) · [NOTICE](NOTICE) · [Security policy](SECURITY.md)
