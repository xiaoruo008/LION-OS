# Distribution completeness audit

The public repository is a complete source checkout for the verified local catalog workflow. It is not a byte-for-byte copy of the internal portable package, and a clone does not contain the 11.2 GB portable runtime.

The internal package includes Electron and Node binaries, embedded Python, FFmpeg, llama.cpp, Hermes and Pi runtimes, Qwen and Whisper weights, BGE-M3, ComfyUI, CUDA components, acceptance data and release evidence. These are intentionally absent from source Git.

`distribution/install-windows.ps1` downloads the three verified Apache-2.0 Qwen artifacts and the llama.cpp Vulkan runtime. It checks SHA-256 for model files and the GitHub release digest for llama.cpp. It does not claim to install Whisper, ComfyUI, CUDA, Hermes or Pi. Their exact redistributable artifact, license notice, and hardware test must be added before those components can be advertised as part of a complete installer.

The internal package is an evaluation package. Its manifest identifies mixed V15 pilot components, requires an RTX 3060 target and 20 GiB free space, and marks customer release as unapproved. It is not suitable as an unreviewed public download.

The public project cannot be called one-click full local deployment until the remaining runtime bundles are published or downloaded from verified upstream sources and a clean second-machine install passes.
