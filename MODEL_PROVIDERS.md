# Model integration boundaries

| Route | Source | Preview state |
|---|---|---|
| Catalog | catalog_batch.py | CPU and Pillow verified |
| Local vision | model-router-service.ts, worker.py | Bring a compatible engine, projection and licensed weights. Unknown until probed |
| Director and tools | hermes-adapter-service.ts, catalog-tools.mjs | Separate runtime setup required |
| Image and video | longxiabot-video.ts, comfyui.ts | Adapter code only. No paid validation |

The shipped source launcher requests offline mode and filters inherited provider variables. Offline mode does not sandbox the network. Keep credentials out of the checkout. For an integration test, use a separate profile and a local mock transport first. Check host, model, accepted media fields, quote, budget and explicit consent before any external submission. No prices in source are live quotes. Recover an uncertain submission by task ID. Never resend it blindly.
