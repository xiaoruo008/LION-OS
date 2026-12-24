# Windows source installation

Tested with Node 22.23.x, npm 10.9.9, Python 3.12 and Pillow 13.0.0. Install Node and Python separately and make both visible in PowerShell. Use a clean checkout with a writable local filesystem. The first dependency install and Electron download require network access. No provider credential is required.

```powershell
python -m venv .venv
$env:Path = "$PWD\.venv\Scripts;" + $env:Path
python -m pip install -r requirements.txt
npm ci
npm run build
npm test
npm start
```

The PATH change lasts for this terminal. Repeat it before restarting in a new terminal. Electron may fetch its binary at first start. This run used a machine proxy and pre-fetched the binary using the installed Electron installer. Keep the lockfile. The default launcher sets explicit offline mode, filters inherited variables and stores user data in .local under the checkout. Do not add a root .env.local or copy a production vault.

Stop the application before backing up .local. Retain the old checkout and test a restore on a copy before an upgrade. The portable scripts require a separate manifest, licensed runtimes and signed payloads. They are outside this quickstart.

## Optional local components

The repository clone does not include large runtimes or model weights. Read the upstream licenses and run `./distribution/install-windows.ps1 -AcceptUpstreamLicenses` to download the verified Qwen and llama.cpp components. The script checks SHA-256 before replacing model files. Whisper, ComfyUI, CUDA, Hermes and Pi bundles remain separate until their redistribution terms and artifacts are verified.
