# Extending the workspace

Start with a read-only action such as counting supported images. Specify a request containing a project ID and a registered asset ID in [IpcMap](packages/core/src/ipc/contract.ts). Return a count and explicit errors for inaccessible inputs. Do not accept arbitrary shell text.

Register a narrow handler in the Electron main process. Resolve the asset through Works, verify project ownership and expose only the intended preload channel. Put long jobs in the worker and emit progress by task ID. Add tests for an empty folder, cross-project access, cancellation and repeated requests. Rebuild the renderer and main process together.

The skills under portable/customer-windows/core/skills are reference instructions. No dynamic plugin marketplace or stable binary ABI is promised.
