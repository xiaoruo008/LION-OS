# Open-source runtime inventory

This file is the release truth for the Windows package used in the historical acceptance review. It separates LION-owned source from redistributable upstream artifacts and local-only material. It deliberately omits machine-specific paths.

## Included in this repository

| Area | Location | Status |
| --- | --- | --- |
| LION desktop, services, workers and adapters | `apps/`, `services/`, `packages/`, `portable/` | Source included |
| Acceptance, backup, restore and portable launch scripts | `portable/scripts/`, `tools/` | Source included |
| Hermes Agent integration source | `third_party/hermes-agent/` | Included under the upstream MIT license and notice |
| Model routing, VLM schemas and comparison workflow | `services/`, `docs/`, `CAPABILITY_AUDIT.md` | Source and documentation included |
| Build, test, secret scanning and GitHub workflows | `.github/`, `package.json`, `requirements.txt` | Included and verified |

## Downloaded after license acceptance

`distribution/install-windows.ps1` downloads the exact Qwen GGUF artifacts listed in `distribution/runtime-manifest.json` and resolves a Windows Vulkan `llama.cpp` release from its official GitHub release. The installer checks SHA-256 for the Qwen files and the selected upstream release asset before extraction.

## Deliberately excluded from Git history

The C-drive package also contains portable Electron and Python distributions, FFmpeg, CUDA libraries, Whisper and BGE weights, ComfyUI, local model files, generated customer material, order data, private grants, and installation state. These are excluded because their redistribution terms, size, or privacy status are not established for this project. The repository does not claim that those artifacts are part of the public release.

The project can add any excluded artifact later after its upstream license and redistribution right are recorded in `NOTICE` and `distribution/runtime-manifest.json`. Until then, the public installation path remains honest and reproducible with the included source plus the verified downloads.

## Completeness statement

The public clone is a complete source release for the capabilities implemented in this repository. It is not a self-contained 11 GB binary image. A fresh clone can install Python and Node dependencies, build the desktop packages, run the test suite, and install the supported local Qwen/llama.cpp runtime. Whisper, ComfyUI, CUDA, and other optional upstream runtimes remain explicit optional integrations and are marked unverified where the C-drive package did not provide a redistributable license record.
