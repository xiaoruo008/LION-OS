# Capability audit

This document describes the implementation that is actually in the repository. A feature is marked **verified** only when the public clone installed, built and ran a local test for it.

## Verified in the public clone

### Local catalog workflow

1. The React desktop accepts a Chinese natural-language request.
2. The operator selects a local directory through the native folder chooser.
3. The Electron main process creates a project-scoped task and a control file.
4. `services/worker/catalog_batch.py` reads image files with Pillow, computes digests, groups candidates and writes a checkpoint, JSON results and a local draft.
5. The UI shows progress, counts, duplicate groups and items that need review.
6. The operator edits Chinese and English titles. The correction is stored with project and product scope.
7. The same project can be reopened after a restart.

The clean public-clone exercise read four test images, found one duplicate, saved one bilingual title correction and reopened the draft. It did not publish anything.

### VLM path

The VLM is an optional local worker adapter. The desktop sends an image, a question and optional reference images to the Python worker. The worker builds a labeled comparison sheet with candidate panel A and up to two reference panels. It passes a JSON Schema to the local adapter when supplied. The adapter returns structured text, model, device and latency evidence.

Product identity review samples still frames from a video, runs OCR, and calls the VLM twice on the same comparison sheet. One call checks visible structure. A second call checks physical logo text and separates overlay captions from printed product text. For the dog-ramp-specific contract, five visible checks are normalized as `MATCH`, `MISMATCH` or `UNKNOWN`, and the structural status is derived from those five checks. A malformed or unavailable response becomes `UNKNOWN` or `NEEDS_REVIEW`. This code does not prove physical realism by itself. Human review remains required for motion and action.

The public installer now aligns the model router with `Qwen3-VL-2B-Instruct-Q4_K_M.gguf` and its Q8 projector. The installer downloads these artifacts from the official Qwen Hugging Face repository and checks the recorded hashes. The model runtime still needs the downloaded llama.cpp component and a compatible local machine.

### Model routing

`model-router-service.ts` classifies a task by local rules, then selects a registered model by task category, supported task, execution status and hardware snapshot. It does not grant spending authority. Unknown models remain unknown. Optional routes for ASR, embedding, reranking, TTS, image, video and QA are represented in the source, but their complete external runtime bundles are not part of this public release.

### Memory and review

`WorksRepo` stores human corrections. `learning-reuse-service.ts` filters reusable rules by workspace, customer and SKU scope. Cross-workspace and cross-customer private rules are excluded. Human approval is recorded separately from a successful render. These are source-level contracts with unit coverage. A second-machine tenant-isolation audit is still pending.

### Video and media

The Python worker can call FFmpeg for metadata, audio analysis, silence analysis, MP3 export and timeline rendering when a compatible FFmpeg binary is available. Native finalization checks product identity, render bytes, duration, codec and QA before creating a review draft. The public clone does not ship FFmpeg, Whisper, ComfyUI, CUDA or provider credentials. Full video production is therefore an integration path, not a ready-to-run public feature.

## Not verified as a complete public feature

- Portable one-click deployment with all internal runtimes.
- Whisper ASR and local speech models.
- ComfyUI image generation and CUDA acceleration.
- Hermes and Pi bundled runtimes.
- External video providers and paid jobs.
- CapCut or arbitrary desktop control.
- Second physical computer install.
- Stable installer upgrades and rollback on a fresh machine.

See `DISTRIBUTION_AUDIT.md` for the missing artifacts and `distribution/install-windows.ps1` for the verified subset of downloads.
