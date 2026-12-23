# Supervised computer use

The verified demo uses Electron window capture and an automated folder selection in a separate test harness. The test drives the normal send and save controls. It does not demonstrate control of arbitrary third-party apps.

Inspect [desktop discovery](apps/desktop/electron/desktop-apps.ts) and [editor handoff](apps/desktop/electron/editor-package.ts). Discovery only identifies candidate applications. Test exports against disposable files, verify the target window, stop when focus changes and confirm the saved output independently. No unattended publishing or verified CapCut session is claimed.
