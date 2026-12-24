![LION OS](media/banner.png)

<p align="center">
  <a href="https://xiaoruo008.github.io/LION-OS/"><b>Product tour</b></a> · <a href="QUICKSTART.md">Quick start</a> · <a href="ARCHITECTURE.md">Architecture</a> · <a href="https://github.com/xiaoruo008/LION-OS/discussions">Discussions</a> · <a href="SPONSORS.md">Sponsor</a>
</p>

# LION OS

**Open-Source AI Workforce for Cross-Border Commerce.** · [简体中文](README.zh-CN.md)

One operator. An entire AI commerce team.

> **Windows source preview** · Chinese UI · Local catalog workflow · Apache-2.0

[Watch 30 seconds](https://xiaoruo008.github.io/LION-OS/media/demo-30.mp4) · [Full 60-second walkthrough](https://xiaoruo008.github.io/LION-OS/media/demo-60.mp4) · [Actual result](media/result.png)

![Captured desktop workflow](media/workflow.gif)

A supplier sends a folder with repeated images. Ask LION OS to organize it, inspect duplicate counts and prepare a bilingual draft. Edit the titles and return after a restart.

Real Chinese UI with English captions, edited timing and no audio. The test harness selects a folder of original LION artwork and enters example titles. The credit display belongs to a test identity.

## Why use it?

Keep originals intact, see what needs review and reuse corrections only within the same project, product and lead image.

## Quick start

Windows x64, Node 22.23.x and Python 3.12. Use an active Python virtual environment and Git.

```powershell
git clone https://github.com/xiaoruo008/LION-OS.git
cd LION-OS
python -m pip install -r requirements.txt
npm ci
npm run build
npm test
npm start
```

Enter **整理商品图片，去重并生成本地草稿** and select a dedicated image folder. [Walkthrough](QUICKSTART.md) · [Installation](INSTALLATION.md)

## What runs

| Task | Evidence |
|---|---|
| Catalog | Four files read, one duplicate, one draft saved and reopened. Review required. |
| Storyboards and editing | Source included. Full export unverified. |
| Vision and automation | Optional integrations. No live agent or paid runs. |

## Architecture

![System map](media/architecture.png)

[Architecture](ARCHITECTURE.md) · [Workflows](WORKFLOWS.md) · [Memory](MEMORY.md) · [Vision](VISION.md)

## How roles work

<img align="right" src="media/agents.gif" width="140" alt="Concept animation of agent roles">

The desktop checks scope. A worker reads files. Pi can contribute tool results and Hermes can advise when configured. You decide what to keep.

[Agents](AGENTS.md) · [Computer use](COMPUTER_USE.md) · [Extensions](PLUGIN_DEVELOPMENT.md)

<br clear="right">

## Models and hardware

The catalog test uses CPU and Pillow. No GPU or API key required for this task. Minimum memory unmeasured. [Providers](MODEL_PROVIDERS.md)

## Preview limits

Chinese interface, test identity, local drafts. Production authentication, publishing and binary upgrades are unverified. [Troubleshooting](TROUBLESHOOTING.md)

## Roadmap and community

[Roadmap](ROADMAP.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md)

## Sponsors

[Support testing, hardware access or translation](SPONSORS.md). No sponsors announced.

## Commercial collaboration

Propose a supervised pilot, integration or training. No hosted service or SLA is offered. [Terms](SPONSORS.md)

## License

[Apache-2.0](LICENSE) · [NOTICE](NOTICE) · [Third-party review](THIRD_PARTY.md). See [release evidence](AUDIT.md) and [community guidelines](COMMUNITY.md).

## What a clone contains

The clone contains the LION source, tests, documentation, the Hermes Agent source under `third_party/hermes-agent`, and the verified local catalog workflow. It does not contain portable binaries, model weights, Electron, Python, FFmpeg, Whisper, ComfyUI or CUDA bundles. Use `distribution/install-windows.ps1` for the verified Qwen and llama.cpp downloads. Read `DISTRIBUTION_AUDIT.md` and `OPEN_SOURCE_RUNTIME_INVENTORY.md` before treating this as a full deployment.

> **Build the open commerce workforce.** A local-first AI team for the people who move products across borders.

We are building toward a global contributor community. The numbers will come from real users, real pull requests and real reproductions. [Read the partnership invitation](SPONSORS.md).

[Capability audit](CAPABILITY_AUDIT.md) explains the VLM, model routing, memory and media paths with verified boundaries.

