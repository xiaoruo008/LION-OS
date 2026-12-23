from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import time


def _active(pid: int) -> bool:
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    handle = kernel.OpenProcess(0x1000, False, pid)
    if not handle:
        return ctypes.get_last_error() != 87
    try:
        status = wintypes.DWORD()
        return not kernel.GetExitCodeProcess(handle, ctypes.byref(status)) or status.value == 259
    finally:
        kernel.CloseHandle(handle)


@contextmanager
def model_lease(action: str):
    lock_name = os.environ.get("LION_PORTABLE_MODEL_LOCK")
    if not lock_name or action not in {"llm", "vlm", "ocr", "asr", "asr_segments", "tts"}:
        yield
        return
    filename = Path(lock_name)
    owner = str(os.getpid())
    deadline = time.monotonic() + 90
    while True:
        try:
            with filename.open("x", encoding="ascii") as slot:
                slot.write(owner)
            break
        except FileExistsError:
            try:
                entry = filename.read_text(encoding="ascii").strip()
                stale = not _active(int(entry)) if entry.isdecimal() else time.time() - filename.stat().st_mtime > 5
                if stale:
                    filename.unlink()
                    continue
            except FileNotFoundError:
                continue
            if time.monotonic() >= deadline:
                raise RuntimeError("The local model is busy. Retry after the current task completes.")
            time.sleep(0.25)
    try:
        yield
    finally:
        if filename.read_text(encoding="ascii").strip() == owner:
            filename.unlink()
