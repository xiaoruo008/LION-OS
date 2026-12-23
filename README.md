![LION OS](media/banner.png)

# LION OS

**Open-Source AI Workforce for Cross-Border Commerce.** · [简体中文](README.zh-CN.md)

One operator. An entire AI commerce team.

[Watch 30 seconds](media/demo-30.mp4) · [Full 60-second walkthrough](media/demo-60.mp4) · [Actual result](media/result.png)

![Captured desktop workflow](media/workflow.gif)

A supplier sends a folder with repeated images. Ask LION OS to organize it, inspect duplicate counts and prepare a bilingual draft. Edit the titles and return after a restart.

Real Chinese UI with English captions, edited timing and no audio. The test harness selects a folder of original LION artwork and enters example titles. The credit display belongs to a test identity.

## Why use it?

Keep originals intact, see what needs review and reuse corrections only within the same project, product and lead image.

## Quick start

Windows x64, Node 22.23.x and Python 3.12. Activate a virtual environment in the repository root.

```powershell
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

The desktop checks scope. A worker reads files. Pi can contribute tool results and Hermes can advise when configured. You decide what to keep.

[Agents](AGENTS.md) · [Computer use](COMPUTER_USE.md) · [Extensions](PLUGIN_DEVELOPMENT.md)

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

[Apache-2.0](LICENSE) · [NOTICE](NOTICE) · [Third-party review](THIRD_PARTY.md). Private candidate pending rights clearance.
