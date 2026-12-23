#!/usr/bin/env python3
"""LION OS local worker (protocol v2).

定位：确定性执行器。被 Electron 主进程 spawn，stdin/stdout 单行 JSON 通信。

刻意不做（ADR-002 D1）：
  - 不轮询任务目录、不维护任务队列、不推进任务状态
  - 不假装自己是 Agent

协议：
  请求: {"request_id": "...", "action": "...", "payload": {...}, "version": 2}
  响应: {"request_id": "...", "status": "OK"|"ERROR", "result": {...}|null,
         "error": null|{"code": "...", "message": "..."}, "duration_ms": 123}

并发：主线程只负责读 stdin 与派发；长操作在工作线程执行，因此 `cancel`
可以在长操作进行中实时到达并终止其子进程。
"""

from __future__ import annotations

import hashlib
import array
import math
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import tempfile
import time
import wave
from typing import Any

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from portable_model_gate import model_lease

PROTOCOL_VERSION = 2
APP_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BUNDLED_STACK = os.path.join(APP_ROOT, "runtime", "local-stack")
LOCAL_STACK = os.environ.get("LION_LOCAL_STACK") or (
    BUNDLED_STACK if os.path.isdir(BUNDLED_STACK) else os.path.join(os.path.dirname(APP_ROOT), "LOCAL_MODEL_STACK")
)
ADAPTER_SCRIPT = os.path.join(LOCAL_STACK, "adapters", "local_adapters.py")
ADAPTER_PYTHON = os.path.join(LOCAL_STACK, "venv", "Scripts", "python.exe")
FFMPEG_BIN = os.path.join(
    LOCAL_STACK, "runtimes", "ffmpeg", "ffmpeg-9.1-essentials_build", "bin"
)

_write_lock = threading.Lock()
_active_lock = threading.Lock()
_active: dict[str, subprocess.Popen] = {}
_cancelled: set[str] = set()
_inflight = 0
_cuda_dll_handles = []


class WorkerError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def emit(obj: dict) -> None:
    with _write_lock:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def tool(name: str) -> str | None:
    explicit = os.environ.get(f"LION_{name.upper()}")
    if explicit and os.path.isfile(explicit):
        return explicit
    candidate = os.path.join(FFMPEG_BIN, f"{name}.exe")
    if os.path.isfile(candidate):
        return candidate
    return shutil.which(name)


def run_tool(cmd: list[str], timeout: int, request_id: str) -> subprocess.CompletedProcess:
    """执行子进程，注册到 active 表以便 cancel 能杀掉它。"""
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    with _active_lock:
        _active[request_id] = proc
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        out, err = proc.communicate()
        raise WorkerError("TIMEOUT", f"外部工具超时（{timeout}s）")
    finally:
        with _active_lock:
            _active.pop(request_id, None)
    if request_id in _cancelled:
        raise WorkerError("CANCELLED", "操作已被取消")
    return subprocess.CompletedProcess(cmd, proc.returncode, out, err)


# --------------------------------------------------------------------- actions
def a_ping(_payload: dict, _rid: str) -> dict:
    return {
        "pong": True,
        "protocol": PROTOCOL_VERSION,
        "python": sys.version.split()[0],
        "pid": os.getpid(),
        "adapterPython": os.path.isfile(ADAPTER_PYTHON),
        "ffmpeg": tool("ffmpeg") is not None,
    }


def a_capabilities(_payload: dict, _rid: str) -> dict:
    return {
        "cancel": True,
        "concurrent": True,
        "ffmpeg": tool("ffmpeg") is not None,
        "ffprobe": tool("ffprobe") is not None,
        "audioAnalyze": True,
        "audioExportMp3": tool("ffmpeg") is not None,
        "timelinePreflight": True,
        "modelAdapters": os.path.isfile(ADAPTER_SCRIPT),
        "adapters": ["llm", "vlm", "ocr", "asr", "tts"],
    }


def a_sha256(payload: dict, _rid: str) -> dict:
    path = payload.get("path")
    if not isinstance(path, str) or not path:
        raise WorkerError("BAD_REQUEST", "缺少 path")
    if not os.path.isfile(path):
        raise WorkerError("NOT_FOUND", f"文件不存在：{path}")
    h = hashlib.sha256()
    size = 0
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
            size += len(chunk)
    return {"digest": f"sha256-{h.hexdigest()}", "bytes": size}


def a_stat(payload: dict, _rid: str) -> dict:
    path = payload.get("path")
    if not isinstance(path, str) or not os.path.exists(path):
        raise WorkerError("NOT_FOUND", f"路径不存在：{path}")
    st = os.stat(path)
    return {
        "path": path,
        "isFile": os.path.isfile(path),
        "bytes": st.st_size,
        "mtimeMs": int(st.st_mtime * 1000),
    }


def _ffprobe_json(path: str, rid: str) -> dict:
    ffprobe = tool("ffprobe")
    if not ffprobe:
        raise WorkerError("TOOL_UNAVAILABLE", "未找到 ffprobe")
    proc = run_tool(
        [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
        60,
        rid,
    )
    if proc.returncode != 0:
        raise WorkerError("PROBE_FAILED", (proc.stderr or "").strip()[:400])
    try:
        return json.loads(proc.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise WorkerError("PROBE_FAILED", f"ffprobe 输出非 JSON：{exc}") from exc


def a_probe_media(payload: dict, rid: str) -> dict:
    path = payload.get("path")
    if not isinstance(path, str) or not os.path.isfile(path):
        raise WorkerError("NOT_FOUND", f"文件不存在：{path}")
    raw = _ffprobe_json(path, rid)
    fmt = raw.get("format", {})
    streams = raw.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    return {
        "durationSec": float(fmt.get("duration", 0) or 0),
        "formatName": fmt.get("format_name"),
        "bitrate": int(float(fmt.get("bit_rate", 0) or 0)),
        "video": None
        if not video
        else {
            "codec": video.get("codec_name"),
            "width": video.get("width"),
            "height": video.get("height"),
            "fps": video.get("r_frame_rate"),
        },
        "audio": None
        if not audio
        else {
            "codec": audio.get("codec_name"),
            "sampleRate": audio.get("sample_rate"),
            "channels": audio.get("channels"),
        },
    }


def a_extract_frames(payload: dict, rid: str) -> dict:
    """按时点抽帧，供 VLM/OCR 分析镜头。"""
    path = payload.get("path")
    out_dir = payload.get("outDir")
    times = payload.get("timesMs") or []
    if not isinstance(path, str) or not os.path.isfile(path):
        raise WorkerError("NOT_FOUND", f"文件不存在：{path}")
    if not isinstance(out_dir, str) or not out_dir:
        raise WorkerError("BAD_REQUEST", "缺少 outDir")
    ffmpeg = tool("ffmpeg")
    if not ffmpeg:
        raise WorkerError("TOOL_UNAVAILABLE", "未找到 ffmpeg")
    os.makedirs(out_dir, exist_ok=True)

    frames = []
    for i, t_ms in enumerate(times):
        out_path = os.path.join(out_dir, f"frame_{i:03d}.jpg")
        cmd = [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
            "-ss", f"{max(0, int(t_ms)) / 1000:.3f}", "-i", path,
            "-frames:v", "1", "-q:v", "3", out_path,
        ]
        proc = run_tool(cmd, 60, rid)
        if proc.returncode == 0 and os.path.isfile(out_path):
            frames.append({"timeMs": int(t_ms), "path": out_path, "bytes": os.path.getsize(out_path)})
        else:
            frames.append({"timeMs": int(t_ms), "path": None, "error": (proc.stderr or "")[-200:]})
    return {"frames": frames, "count": len([f for f in frames if f["path"]])}


def a_detect_scenes(payload: dict, rid: str) -> dict:
    """场景切换检测。阈值由调用方给出，返回真实 pts 时间点。"""
    path = payload.get("path")
    if not isinstance(path, str) or not os.path.isfile(path):
        raise WorkerError("NOT_FOUND", f"文件不存在：{path}")
    raw_threshold = payload.get("threshold")
    threshold = float(raw_threshold) if isinstance(raw_threshold, (int, float)) else 0.30
    threshold = min(max(threshold, 0.05), 0.9)

    ffmpeg = tool("ffmpeg")
    if not ffmpeg:
        raise WorkerError("TOOL_UNAVAILABLE", "未找到 ffmpeg")

    # showinfo 把 pts_time 打到 stderr，返回码非 0 时也不影响解析
    cmd = [
        ffmpeg, "-hide_banner", "-nostats", "-i", path,
        "-filter:v", f"select='gt(scene,{threshold})',showinfo",
        "-an", "-f", "null", "-",
    ]
    proc = run_tool(cmd, 300, rid)
    text = (proc.stdout or "") + (proc.stderr or "")
    times_ms = sorted(
        {int(round(float(m) * 1000)) for m in re.findall(r"pts_time:([0-9.]+)", text)}
    )
    return {
        "threshold": threshold,
        "count": len(times_ms),
        "cutsMs": times_ms,
        "method": "ffmpeg scene score",
    }


def a_extract_audio(payload: dict, rid: str) -> dict:
    """抽取单声道 16k wav，供 ASR 使用。"""
    path = payload.get("path")
    out_path = payload.get("outPath")
    if not isinstance(path, str) or not os.path.isfile(path):
        raise WorkerError("NOT_FOUND", f"文件不存在：{path}")
    if not isinstance(out_path, str) or not out_path:
        raise WorkerError("BAD_REQUEST", "缺少 outPath")
    ffmpeg = tool("ffmpeg")
    if not ffmpeg:
        raise WorkerError("TOOL_UNAVAILABLE", "未找到 ffmpeg")
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)

    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-i", path, "-vn", "-ac", "1", "-ar", "16000",
        "-c:a", "pcm_s16le", out_path,
    ]
    proc = run_tool(cmd, 300, rid)
    if proc.returncode != 0 or not os.path.isfile(out_path):
        raise WorkerError("FFMPEG_FAILED", f"抽音频失败：{(proc.stderr or '')[-300:]}")
    result = {
        "path": out_path,
        "bytes": os.path.getsize(out_path),
        "sampleRate": 16000,
        "channels": 1,
    }
    if payload.get("energyProfile") is True:
        with wave.open(out_path, "rb") as audio:
            window = max(4000, (audio.getnframes() + 239) // 240)
            energy = []
            for start in range(0, audio.getnframes(), window):
                samples = array.array("h", audio.readframes(window))
                if sys.byteorder != "little":
                    samples.byteswap()
                if samples:
                    rms = math.sqrt(sum(sample * sample for sample in samples) / len(samples)) / 32768
                    energy.append({"timeMs": round(start * 1000 / audio.getframerate()), "rms": round(rms, 5)})
            result["energy"] = energy
    return result


def a_has_audio(payload: dict, rid: str) -> dict:
    """探测是否存在音频流，避免对无声视频白白跑 ASR。"""
    path = payload.get("path")
    if not isinstance(path, str) or not os.path.isfile(path):
        raise WorkerError("NOT_FOUND", f"文件不存在：{path}")
    info = _ffprobe_json(path, rid)
    streams = info.get("streams") or []
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    video = [s for s in streams if s.get("codec_type") == "video"]
    return {
        "hasAudio": len(audio) > 0,
        "audioStreams": len(audio),
        "videoStreams": len(video),
    }


def _parse_volumedetect(text: str) -> dict:
    """解析 ffmpeg volumedetect 的真实解码电平；解析不到返回 None，不推断。"""
    mean = re.search(r"mean_volume:\s*(-?[0-9.]+)\s*dB", text)
    maximum = re.search(r"max_volume:\s*(-?[0-9.]+)\s*dB", text)
    return {
        "meanVolumeDb": float(mean.group(1)) if mean else None,
        "maxVolumeDb": float(maximum.group(1)) if maximum else None,
    }


def _parse_silencedetect(text: str, duration_sec: float) -> list[dict]:
    """按输出顺序配对 silence_start / silence_end；尾部未闭合段延伸到媒体结尾。"""
    marks: list[tuple[int, str, float]] = []
    for match in re.finditer(r"silence_(start|end):\s*([0-9.]+)", text):
        marks.append((match.start(), match.group(1), float(match.group(2))))
    ranges: list[dict] = []
    pending: float | None = None
    for _pos, kind, value in marks:
        if kind == "start":
            if pending is None:
                pending = value
        elif pending is not None:
            end = max(pending, value)
            ranges.append({
                "startSec": round(pending, 3),
                "endSec": round(end, 3),
                "durationSec": round(end - pending, 3),
            })
            pending = None
    if pending is not None:
        end = max(pending, duration_sec)
        ranges.append({
            "startSec": round(pending, 3),
            "endSec": round(end, 3),
            "durationSec": round(end - pending, 3),
        })
    return ranges


def a_analyze_audio(payload: dict, rid: str) -> dict:
    """审计真实音轨内容：流数量、解码电平、静音区间。不凭 AAC 格式推断人声。"""
    path = payload.get("path")
    if not isinstance(path, str) or not os.path.isfile(path):
        raise WorkerError("NOT_FOUND", f"文件不存在：{path}")
    info = _ffprobe_json(path, rid)
    streams = info.get("streams") or []
    audio_streams = [s for s in streams if s.get("codec_type") == "audio"]
    duration = float((info.get("format") or {}).get("duration", 0) or 0)
    result: dict = {
        "hasAudio": len(audio_streams) > 0,
        "audioStreamCount": len(audio_streams),
        "videoStreamCount": len([s for s in streams if s.get("codec_type") == "video"]),
        "durationSec": round(duration, 3),
        "streams": [
            {
                "index": s.get("index"),
                "codec": s.get("codec_name"),
                "sampleRate": s.get("sample_rate"),
                "channels": s.get("channels"),
                "channelLayout": s.get("channel_layout"),
                "bitRate": s.get("bit_rate"),
                "tags": s.get("tags") or {},
            }
            for s in audio_streams
        ],
        "analysisMethod": None,
    }
    if not audio_streams:
        result.update({
            "meanVolumeDb": None,
            "maxVolumeDb": None,
            "silenceRangesSec": [],
            "silentSec": 0.0,
            "silentRatio": None,
            "effectivelySilent": True,
        })
        return result

    ffmpeg = tool("ffmpeg")
    if not ffmpeg:
        raise WorkerError("TOOL_UNAVAILABLE", "未找到 ffmpeg")
    noise = str(payload.get("noiseDb") or "-50dB")
    if not re.fullmatch(r"-?\d+(?:\.\d+)?dB", noise):
        raise WorkerError("BAD_REQUEST", f"noiseDb 格式非法：{noise}")
    raw_min = payload.get("silenceMinSec")
    min_dur = float(raw_min) if isinstance(raw_min, (int, float)) else 0.3
    min_dur = min(max(min_dur, 0.05), 30.0)

    vol_cmd = [ffmpeg, "-hide_banner", "-nostats", "-i", path,
               "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"]
    vol_proc = run_tool(vol_cmd, 180, rid)
    levels = _parse_volumedetect((vol_proc.stdout or "") + (vol_proc.stderr or ""))
    if levels["meanVolumeDb"] is None and levels["maxVolumeDb"] is None:
        raise WorkerError(
            "ANALYSIS_FAILED",
            f"volumedetect 未返回电平：{(vol_proc.stderr or '')[-300:]}",
        )

    sil_cmd = [ffmpeg, "-hide_banner", "-nostats", "-i", path, "-map", "0:a:0",
               "-af", f"silencedetect=noise={noise}:d={min_dur}", "-f", "null", "-"]
    sil_proc = run_tool(sil_cmd, 180, rid)
    ranges = _parse_silencedetect(
        (sil_proc.stdout or "") + (sil_proc.stderr or ""), duration
    )
    silent_sec = round(sum(r["durationSec"] for r in ranges), 3)
    ratio = round(silent_sec / duration, 4) if duration > 0 else None
    peak = levels["maxVolumeDb"]
    result.update({
        "meanVolumeDb": levels["meanVolumeDb"],
        "maxVolumeDb": peak,
        "silenceThresholdDb": noise,
        "silenceMinSec": min_dur,
        "silenceRangesSec": ranges,
        "silentSec": silent_sec,
        "silentRatio": ratio,
        "effectivelySilent": (
            levels["meanVolumeDb"] is None
            or (peak is not None and peak <= -60.0)
            or (ratio is not None and ratio >= 0.98)
        ),
        "analysisMethod": "ffmpeg volumedetect + silencedetect (real decoded audio)",
    })
    return result


def a_export_audio_mp3(payload: dict, rid: str) -> dict:
    """从源视频音轨导出手机可播放 MP3；ffmpeg 仍由 worker 独占调用。"""
    path = payload.get("path")
    out_path = payload.get("outPath")
    if not isinstance(path, str) or not os.path.isfile(path):
        raise WorkerError("NOT_FOUND", f"文件不存在：{path}")
    if not isinstance(out_path, str) or not out_path:
        raise WorkerError("BAD_REQUEST", "缺少 outPath")
    ffmpeg = tool("ffmpeg")
    if not ffmpeg:
        raise WorkerError("TOOL_UNAVAILABLE", "未找到 ffmpeg")

    bitrate = str(payload.get("bitrate") or "192k")
    if not re.fullmatch(r"(?:8|16|24|32|40|48|56|64|80|96|112|128|160|192|224|256|320)k", bitrate):
        raise WorkerError("BAD_REQUEST", f"非法 bitrate：{bitrate}")
    raw_channels = payload.get("channels", 2)
    channels = int(raw_channels) if isinstance(raw_channels, (int, str)) else 2
    if channels not in (1, 2):
        raise WorkerError("BAD_REQUEST", f"channels 仅支持 1 或 2：{channels}")
    raw_rate = payload.get("sampleRate", 48000)
    sample_rate = int(raw_rate) if isinstance(raw_rate, (int, str)) else 48000
    if sample_rate not in (8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 96000):
        raise WorkerError("BAD_REQUEST", f"非法 sampleRate：{sample_rate}")

    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-i", path, "-vn", "-map", "0:a:0",
        "-c:a", "libmp3lame", "-b:a", bitrate,
        "-ar", str(sample_rate), "-ac", str(channels), out_path,
    ]
    proc = run_tool(cmd, 300, rid)
    if proc.returncode != 0 or not os.path.isfile(out_path):
        raise WorkerError("FFMPEG_FAILED", f"MP3 导出失败：{(proc.stderr or '')[-300:]}")

    decode_cmd = [ffmpeg, "-v", "error", "-i", out_path, "-f", "null", "-"]
    decode_proc = run_tool(decode_cmd, 180, rid)
    if decode_proc.returncode != 0:
        raise WorkerError("DECODE_FAILED", f"MP3 完整解码失败：{(decode_proc.stderr or '')[-300:]}")

    probe = _ffprobe_json(out_path, rid)
    audio = next((s for s in (probe.get("streams") or []) if s.get("codec_type") == "audio"), None)
    if not audio:
        raise WorkerError("PROBE_FAILED", "MP3 输出缺少音频流")
    digest = hashlib.sha256()
    with open(out_path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return {
        "path": out_path,
        "bytes": os.path.getsize(out_path),
        "codec": audio.get("codec_name"),
        "sampleRate": int(audio.get("sample_rate", 0) or 0),
        "channels": int(audio.get("channels", 0) or 0),
        "durationSec": round(float((probe.get("format") or {}).get("duration", 0) or 0), 3),
        "sha256": f"sha256-{digest.hexdigest()}",
        "decodeVerified": True,
        "decodeMethod": "ffmpeg -v error -i <mp3> -f null -",
        "method": "worker ffmpeg libmp3lame",
    }


def _as_float(value: Any, label: str) -> float:
    try:
        out = float(value)
    except (TypeError, ValueError) as exc:
        raise WorkerError("BAD_REQUEST", f"{label} 不是有效数字") from exc
    if out != out or out in (float("inf"), float("-inf")):
        raise WorkerError("BAD_REQUEST", f"{label} 不是有限数字")
    return out


def _measure_text_width(text: str, font_name: str, font_size: int) -> tuple[float, str]:
    """返回文本像素宽度与测量方式。Windows 用 GDI 真字体测量，失败则回退估算。"""
    if not text:
        return 0.0, "GDI" if sys.platform == "win32" else "HEURISTIC"
    if sys.platform == "win32":
        try:
            import ctypes

            gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            gdi32.CreateFontW.argtypes = [ctypes.c_int] * 13 + [ctypes.c_wchar_p]
            gdi32.CreateFontW.restype = ctypes.c_void_p
            gdi32.GetTextExtentPoint32W.argtypes = [
                ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int, ctypes.c_void_p
            ]
            gdi32.GetTextExtentPoint32W.restype = ctypes.c_int
            gdi32.SelectObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            gdi32.SelectObject.restype = ctypes.c_void_p
            gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
            user32.GetDC.argtypes = [ctypes.c_void_p]
            user32.GetDC.restype = ctypes.c_void_p
            user32.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]

            class SIZE(ctypes.Structure):
                _fields_ = [("cx", ctypes.c_long), ("cy", ctypes.c_long)]

            dc = user32.GetDC(0)
            if dc:
                font = gdi32.CreateFontW(
                    max(1, int(font_size)), 0, 0, 0, 400, 0, 0, 0,
                    1, 0, 0, 0, 0, font_name or "Arial"
                )
                if font:
                    try:
                        old = gdi32.SelectObject(dc, font)
                        size = SIZE()
                        ok = gdi32.GetTextExtentPoint32W(dc, text, len(text), ctypes.byref(size))
                        gdi32.SelectObject(dc, old)
                        if ok:
                            return float(size.cx), "GDI"
                    finally:
                        gdi32.DeleteObject(font)
                user32.ReleaseDC(0, dc)
        except Exception:
            pass

    width = 0.0
    for ch in text:
        code = ord(ch)
        if code >= 0x2E80:
            width += 1.0
        elif ch == " ":
            width += 0.28
        elif ch.isupper() or ch.isdigit():
            width += 0.68
        elif ch.islower():
            width += 0.55
        else:
            width += 0.45
    return width * max(1, int(font_size)), "HEURISTIC"


def _has_cjk(text: str) -> bool:
    return any(ord(ch) >= 0x2E80 for ch in text)


def _wrap_paragraph(paragraph: str, font_name: str, font_size: int, safe_width: float) -> list[str]:
    paragraph = paragraph.strip()
    if not paragraph:
        return []
    if _measure_text_width(paragraph, font_name, font_size)[0] <= safe_width:
        return [paragraph]
    tokens = list(paragraph) if _has_cjk(paragraph) else re.findall(r"\s+|[^\s]+", paragraph)
    lines: list[str] = []
    current = ""
    for token in tokens:
        candidate = current + token
        if _measure_text_width(candidate, font_name, font_size)[0] <= safe_width or not current:
            current = candidate
        else:
            lines.append(current.rstrip())
            current = token.lstrip() if token.strip() else ""
    if current.strip():
        lines.append(current.rstrip())

    # 单个超长英文单词仍可能超宽，按字符二次拆行。
    fixed: list[str] = []
    for line in lines:
        if _measure_text_width(line, font_name, font_size)[0] <= safe_width or len(line) <= 1:
            fixed.append(line)
            continue
        buf = ""
        for ch in line:
            if _measure_text_width(buf + ch, font_name, font_size)[0] > safe_width and buf:
                fixed.append(buf)
                buf = ch
            else:
                buf += ch
        if buf:
            fixed.append(buf)
    return [line for line in fixed if line]


def _wrap_cue_text(text: Any, font_name: str, font_size: int, safe_width: float, max_lines: int) -> tuple[str, str]:
    raw = str(text or "")
    lines: list[str] = []
    method = "GDI" if sys.platform == "win32" else "HEURISTIC"
    for paragraph in raw.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        for line in _wrap_paragraph(paragraph, font_name, font_size, safe_width):
            lines.append(line)
            _, m = _measure_text_width(line, font_name, font_size)
            if m == "HEURISTIC":
                method = "HEURISTIC"
    if len(lines) > max_lines:
        raise WorkerError(
            "SUBTITLE_OVERFLOW",
            f"字幕 {len(lines)} 行超过上限 {max_lines} 行，需缩短文案或降低字号",
        )
    return "\n".join(lines), method


def preflight_timeline(payload: dict, rid: str = "preflight") -> tuple[dict, dict]:
    """正式渲染前的确定性闸门。返回规范化 payload 与审计 report。"""
    clips = payload.get("clips") or []
    if not isinstance(clips, list) or not clips:
        raise WorkerError("BAD_REQUEST", "时间线为空")
    width = int(payload.get("width") or 1080)
    height = int(payload.get("height") or 1920)
    style = payload.get("style") if isinstance(payload.get("style"), dict) else {}
    font_name = str(style.get("fontName") or "Arial")
    font_size = int(style.get("fontSize") or 46)
    margin_l = int(style.get("marginL") or 60)
    margin_r = int(style.get("marginR") or 60)
    max_lines = max(1, min(int(style.get("maxLines") or 2), 4))
    safe_width = max(120.0, float(width - margin_l - margin_r - 8))

    norm_clips: list[dict] = []
    probe_cache: dict[str, dict] = {}
    warnings: list[str] = []
    total_ms = 0.0

    for i, clip in enumerate(clips):
        if not isinstance(clip, dict):
            raise WorkerError("BAD_REQUEST", f"clips[{i}] 不是对象")
        item = dict(clip)
        dur_ms = _as_float(item.get("durationMs", 1000), f"clips[{i}].durationMs")
        in_ms = _as_float(item.get("inMs", 0), f"clips[{i}].inMs")
        if dur_ms <= 0:
            raise WorkerError("BAD_REQUEST", f"clips[{i}].durationMs 必须大于 0")
        if in_ms < 0:
            raise WorkerError("BAD_REQUEST", f"clips[{i}].inMs 不能为负数")
        if str(item.get("trackKind")) == "image":
            item["durationMs"] = int(round(dur_ms))
            item["inMs"] = int(round(in_ms))
            total_ms += dur_ms
            norm_clips.append(item)
            continue

        src = item.get("path")
        if not isinstance(src, str) or not os.path.isfile(src):
            raise WorkerError("NOT_FOUND", f"片段 {i} 文件不存在：{src}")
        key = str(i)
        source_ms: float
        if key in probe_cache:
            raw = probe_cache[key]
            source_ms = float(raw.get("format", {}).get("duration", 0) or 0) * 1000
        elif item.get("sourceDurationMs") is not None:
            source_ms = _as_float(item.get("sourceDurationMs"), f"clips[{i}].sourceDurationMs")
        else:
            raw = _ffprobe_json(src, rid)
            source_ms = float(raw.get("format", {}).get("duration", 0) or 0) * 1000
            if source_ms <= 0:
                for stream in raw.get("streams", []):
                    if stream.get("codec_type") == "video" and stream.get("duration"):
                        source_ms = float(stream.get("duration")) * 1000
                        break
            probe_cache[key] = raw
        if source_ms <= 0:
            raise WorkerError("PROBE_FAILED", f"片段 {i} 无法取得源时长：{src}")

        overrun_ms = in_ms + dur_ms - source_ms
        if overrun_ms > 50:
            strategy = str(item.get("overrunStrategy") or "REJECT").upper()
            if strategy == "TRIM":
                trimmed = source_ms - in_ms
                if trimmed <= 0:
                    raise WorkerError(
                        "SOURCE_DURATION_EXCEEDED",
                        f"片段 {i} inMs={int(in_ms)} 已超出源时长 {int(source_ms)}ms",
                    )
                warnings.append(
                    f"clips[{i}] 源时长越界 {int(overrun_ms)}ms，按 TRIM 裁剪到 {int(trimmed)}ms"
                )
                dur_ms = trimmed
            elif strategy in ("FREEZE", "LOOP"):
                raise WorkerError(
                    "UNSUPPORTED_STRATEGY",
                    f"片段 {i} 声明 {strategy}，但该策略尚未在 Worker 实现，禁止静默降级",
                )
            else:
                raise WorkerError(
                    "SOURCE_DURATION_EXCEEDED",
                    f"片段 {i} inMs + durationMs={int(in_ms + dur_ms)}ms 超出源时长 {int(source_ms)}ms；"
                    "请缩短时长或显式设置 overrunStrategy=TRIM",
                )
        item["durationMs"] = int(round(dur_ms))
        item["inMs"] = int(round(in_ms))
        total_ms += dur_ms
        norm_clips.append(item)

    raw_cues = payload.get("cues") or []
    if not isinstance(raw_cues, list):
        raise WorkerError("BAD_REQUEST", "cues 必须是数组")
    norm_cues: list[dict] = []
    previous_end = -1.0
    measurement_method = "GDI" if sys.platform == "win32" else "HEURISTIC"
    for j, cue in enumerate(raw_cues):
        if not isinstance(cue, dict):
            raise WorkerError("BAD_REQUEST", f"cues[{j}] 不是对象")
        item = dict(cue)
        start = _as_float(item.get("startMs", 0), f"cues[{j}].startMs")
        end = _as_float(item.get("endMs", 0), f"cues[{j}].endMs")
        if start < 0 or end <= start:
            raise WorkerError("BAD_CUE", f"cues[{j}] 时间边界无效：{start} -> {end}")
        if end > total_ms + 100:
            raise WorkerError("CUE_OUT_OF_RANGE", f"cues[{j}] 结束时间超出时间线 {int(total_ms)}ms")
        if start < previous_end - 50:
            raise WorkerError("SUBTITLE_OVERLAP", f"cues[{j}] 与前一条字幕重叠")
        wrapped, method = _wrap_cue_text(
            item.get("text", ""), font_name, font_size, safe_width, max_lines
        )
        if method == "HEURISTIC":
            measurement_method = "HEURISTIC"
        item["text"] = wrapped
        item["startMs"] = int(round(start))
        item["endMs"] = int(round(end))
        norm_cues.append(item)
        previous_end = max(previous_end, end)

    report = {
        "status": "PASS",
        "clips": len(norm_clips),
        "cues": len(norm_cues),
        "timelineDurationMs": int(round(total_ms)),
        "fontName": font_name,
        "fontSizePx": font_size,
        "safeSubtitleWidthPx": int(safe_width),
        "maxSubtitleLines": max_lines,
        "fontMeasurement": measurement_method,
        "warnings": warnings,
    }
    normalized = dict(payload)
    normalized["clips"] = norm_clips
    normalized["cues"] = norm_cues
    normalized["_preflightProbes"] = probe_cache
    normalized["_preflightReport"] = report
    return normalized, report


def a_preflight_timeline(payload: dict, rid: str) -> dict:
    _normalized, report = preflight_timeline(payload, rid)
    return report


def _ass_time(ms: int) -> str:
    ms = max(0, int(ms))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, milli = divmod(rem, 1000)
    return f"{h:d}:{m:02d}:{s:02d}.{milli // 10:02d}"


def _ass_colour(argb: str) -> str:
    """#RRGGBB + alpha -> &HAABBGGRR"""
    h = argb.lstrip("#")
    if len(h) == 8:
        aa, rr, gg, bb = h[0:2], h[2:4], h[4:6], h[6:8]
    else:
        aa, rr, gg, bb = "00", h[0:2], h[2:4], h[4:6]
    return f"&H{aa}{bb}{gg}{rr}".upper()


def _ass_style_line(name: str, s: dict) -> str:
    """按 ASS 23 字段格式生成一条 Style；未知项沿用旧默认值（向后兼容）。"""
    font = s.get("fontName") or "Arial"
    size = int(s.get("fontSize") or 46)
    primary = _ass_colour(s.get("primaryColour") or "#FFFFFF")
    outline_c = _ass_colour(s.get("outlineColour") or "#000000")
    back = _ass_colour(s.get("backColour") or "#00000000")
    bold = 1 if int(s.get("bold") or 0) else 0
    outline = int(s.get("outline") or 1)
    shadow = int(s.get("shadow") or 0)
    margin_v = int(s.get("marginV") or 180)
    margin_l = int(s.get("marginL") or 60)
    margin_r = int(s.get("marginR") or 60)
    alignment = int(s.get("alignment") or 2)
    border_style = int(s.get("borderStyle") or 1)
    return (
        f"Style: {name},{font},{size},{primary},&H000000FF,{outline_c},{back},"
        f"{bold},0,0,0,100,100,0,0,{border_style},{outline},{shadow},{alignment},"
        f"{margin_l},{margin_r},{margin_v},1"
    )


def _capture_titles(cues, chapters, clips, width, height, overhead=False):
    """Keep licensed demonstration footage and both hands clear of text."""
    import textwrap
    def safe(value):
        return " ".join(str(value).translate(str.maketrans({"\\": " ", "{": " ", "}": " "})).split())
    def lines(value, limit):
        return r"\N".join(textwrap.wrap(value, width=limit))
    base = build_ass([], {"fontSize": 62}, width, height).split("[Events]")[0]
    base += ("Style: Chapter,Segoe UI,88,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,4,80,150,0,1\n"
             "Style: Words,Segoe UI,65,&H00FFFFFF,&H00FFFFFF,&H00101820,&H00000000,-1,0,0,0,100,100,0,0,1,1.5,0,8,80,150,0,1\n"
             "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
    def emit(start, end, name, words):
        return f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},{name},,0,0,0,,{words}\n"
    # Adjacent trims with identical titles share a single title envelope.
    t = 0
    chapter_start = 0
    for idx, clip in enumerate(clips):
        end = t + clip["durationMs"]
        title = safe(chapters[idx]) if idx < len(chapters) else ""
        if idx + 1 < min(len(clips), len(chapters)) and title and title == safe(chapters[idx + 1]):
            t = end
            continue
        if title:
            t = chapter_start
            mark, _, headline = title.partition("|")
            if not headline:
                mark, headline = "", title
            if mark:
                base += emit(t, end, "Chapter", r"{\an7\pos(84,318)\fs39\fsp4\c&H54ACFF&\fad(70,65)}" + mark.strip().upper())
            base += emit(t, end, "Chapter", r"{\an7\pos(81,383)\fad(85,65)}" + lines(headline.strip(), 18))
        t = end
        chapter_start = end
    for c in cues:
        words = safe(c["text"])
        size = 59 if len(words) > 50 else 65
        base += emit(c["startMs"], c["endMs"], "Words", r"{\an8\pos(510,1330)\fad(60,60)\fs" + str(size) + "}" + lines(words, 25))
    if overhead:
        return (base.replace("84,318", "97,137").replace("81,383", "94,189")
                .replace("510,1330", "503,1518").replace("fs39", "fs34")
                .replace("Segoe UI,88,", "Segoe UI,74,").replace("fsp4", "fsp3")
                .replace("fs65", "fs60").replace("fs59", "fs54"))
    return base


def build_ass(cues: list[dict], style: dict, width: int = 1080, height: int = 1920) -> str:
    # 字幕样式：无 sticker 配置时行为与旧版完全一致。
    subtitle = {k: v for k, v in style.items() if k != "sticker"}
    sticker = style.get("sticker") if isinstance(style.get("sticker"), dict) else None

    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        # 不写 PlayRes 时 libass 按 384x288 换算，1080x1920 上字号会被放大约 6 倍。
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "YCbCr Matrix: TV.709",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, "
        "Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        _ass_style_line("UGC", subtitle),
    ]
    if sticker is not None:
        # 标语贴纸：BorderStyle=3 + BackColour 半透明色 + 大 Outline 作为内边距。
        lines.append(_ass_style_line("UGC_STICKER", sticker))
    lines.extend(["", "[Events]",
                  "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"])
    for cue in cues:
        text = str(cue.get("text", "")).replace("\n", "\\N")
        style_name = str(cue.get("styleName") or "UGC")
        if style_name == "UGC_STICKER" and sticker is None:
            style_name = "UGC"
        lines.append(
            f"Dialogue: 0,{_ass_time(cue.get('startMs', 0))},{_ass_time(cue.get('endMs', 0))},"
            f"{style_name},,0,0,0,,{text}"
        )
    return "\n".join(lines) + "\n"


def a_write_subtitles(payload: dict, _rid: str) -> dict:
    cues = payload.get("cues") or []
    style = payload.get("style") or {}
    out_path = payload.get("outPath")
    if not isinstance(out_path, str) or not out_path:
        raise WorkerError("BAD_REQUEST", "缺少 outPath")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    content = build_ass(cues, style, int(payload.get("width") or 1080), int(payload.get("height") or 1920))
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write(content)
    return {"path": out_path, "bytes": len(content.encode("utf-8")), "cues": len(cues)}


def _escape_filter_path(p: str) -> str:
    # ffmpeg filter 参数中的 Windows 路径需要转义盘符冒号与反斜杠
    return p.replace("\\", "/").replace(":", "\\:")


def _ken_burns(fp: str, dur: float, fps: int, W: int, H: int, motion: str, bg: str = "black", background_mode: str = "solid") -> str:
    """图片片段的运动镜头 filter 链（LOOP24）。

    与 ffmpeg-adapter.renderKenBurnsShot 同一套表达式，理由相同：
      - 透明底商品图不能走 pad，必须 lavfi color 底 + overlay 做真 alpha 合成；
      - zoompan 按帧计数（d=1 逐帧），窗口平均放大比 = 1 + 0.06*(n-1)/2。
    """
    n = max(1, int(round(dur * fps)))
    mid = (n - 1) / 2.0 if n > 1 else 0.0
    zoom_end = 1.06
    if motion == "ZOOM_IN":
        z = f"1+({zoom_end}-1)*on/{max(n - 1, 1)}"
        x, y = "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    elif motion == "ZOOM_OUT":
        z = f"{zoom_end}-({zoom_end}-1)*on/{max(n - 1, 1)}"
        x, y = "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    elif motion == "PAN_LEFT":
        z = "1.06"
        x = f"(iw-iw/zoom)*(1-on/{max(n - 1, 1)})"
        y = "ih/2-(ih/zoom/2)"
    elif motion == "PAN_RIGHT":
        z = "1.06"
        x = f"(iw-iw/zoom)*on/{max(n - 1, 1)}"
        y = "ih/2-(ih/zoom/2)"
    else:
        z = "1"
        x, y = "0", "0"
    del mid
    # fp 是片段在 filter_complex 里的输入序号
    background = (
        f"[{fp}:v]split=2[front{fp}][back{fp}];"
        f"[front{fp}]scale={W}:{H}:force_original_aspect_ratio=decrease,format=rgba[fg{fp}];"
        f"[back{fp}]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},boxblur=20:2,format=rgba[bg{fp}];"
        if background_mode == "blur" else
        f"[{fp}:v]scale={W}:{H}:force_original_aspect_ratio=decrease,format=rgba[fg{fp}];"
        f"color=c={bg}:s={W}x{H}:r={fps}:d={dur:.3f},format=rgba[bg{fp}];"
    )
    return (
        background +
        f"[bg{fp}][fg{fp}]overlay=(W-w)/2:(H-h)/2:format=auto:shortest=1[lay{fp}];"
        f"[lay{fp}]setsar=1,zoompan=z='{z}':x='{x}':y='{y}':d=1:s={W}x{H}:fps={fps},"
        f"trim=duration={dur:.3f},setpts=PTS-STARTPTS,format=yuv420p[v{fp}]"
    )


def a_render_timeline(payload: dict, rid: str) -> dict:
    """把时间线渲染成 MP4。真实 ffmpeg filter_complex，不是图片轮播演示。"""
    # P0-B 强制闸门：源时长越界、字幕重叠/超宽必须在此 fail closed。
    payload, _preflight = preflight_timeline(payload, rid)
    probe_cache = payload.get("_preflightProbes") or {}
    clips = payload.get("clips") or []
    width = int(payload.get("width") or 1080)
    height = int(payload.get("height") or 1920)
    fps = int(payload.get("fps") or 30)
    out_path = payload.get("outPath")
    cues = payload.get("cues") or []
    style = payload.get("style") or {}
    burn = bool(payload.get("burnSubtitles", True))
    pad_colour = str(payload.get("padColour") or "black")
    background_mode = str(payload.get("backgroundMode") or "solid")
    if background_mode not in ("solid", "blur"):
        raise WorkerError("BAD_REQUEST", "无效的图片背景模式")

    if not isinstance(out_path, str) or not out_path:
        raise WorkerError("BAD_REQUEST", "缺少 outPath")
    if not clips:
        raise WorkerError("BAD_REQUEST", "时间线为空")

    ffmpeg = tool("ffmpeg")
    if not ffmpeg:
        raise WorkerError("TOOL_UNAVAILABLE", "未找到 ffmpeg")

    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    inputs: list[str] = []
    filters: list[str] = []
    concat_labels: list[str] = []
    has_audio_any = False
    audio_clip_idx: list[int] = []

    for i, clip in enumerate(clips):
        src = clip.get("path")
        if not isinstance(src, str) or not os.path.isfile(src):
            raise WorkerError("NOT_FOUND", f"片段 {i} 文件不存在：{src}")
        dur = max(0.2, float(clip.get("durationMs", 1000)) / 1000)
        in_s = max(0.0, float(clip.get("inMs", 0)) / 1000)
        is_image = str(clip.get("trackKind")) == "image"

        if is_image:
            inputs += ["-loop", "1", "-framerate", str(fps), "-t", f"{dur:.3f}", "-i", src]
        else:
            inputs += ["-ss", f"{in_s:.3f}", "-t", f"{dur:.3f}", "-i", src]

        if is_image:
            motion = str(clip.get("motion") or "STATIC").upper()
            if motion in ("ZOOM_IN", "ZOOM_OUT", "PAN_LEFT", "PAN_RIGHT"):
                # LOOP24：运动镜头。片段输入序号是 i，链内各自命名独立。
                filters.append(_ken_burns(str(i), dur, fps, width, height, motion, pad_colour, background_mode))
            else:
                # 商品图多为透明底：pad 黑边会让黑色商品和背景糊在一起，
                # 因此改成「先铺底色，再按 alpha 居中叠加」。
                filters.append(f"color=c={pad_colour}:s={width}x{height}:r={fps}:d={dur:.3f},format=rgba[bg{i}]")
                filters.append(
                    f"[{i}:v]format=rgba,scale={width}:{height}:force_original_aspect_ratio=decrease[fg{i}]"
                )
                filters.append(
                    f"[bg{i}][fg{i}]overlay=(W-w)/2:(H-h)/2:format=auto,setsar=1,fps={fps},format=yuv420p[v{i}]"
                )
        elif payload.get("captureLayout") and payload.get("overhead"):
            # Opt-in overhead footage only. No perspective warp, no generated frames.
            filters.append(
                f"[{i}:v]transpose=clock,hqdn3d=1.4:1.1:0.25:0.2,"
                f"colorbalance=rs=-0.016:bs=0.012:rm=-0.018:bm=0.018,"
                f"eq=contrast=1.083:gamma=1.03:saturation=0.72,"
                f"unsharp=5:5:0.46:3:3:0,"
                f"scale={width}:1200:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,"
                f"pad={width}:{height}:(ow-iw)/2:300:color=0x10191f,"
                f"setsar=1,fps={fps},format=yuv420p[v{i}]"
            )
        else:
            filters.append(
                f"[{i}:v]hqdn3d=1.1:0.8:0.5:0.4,eq=contrast=1.045:saturation=0.96:brightness=0.008,"
                f"unsharp=5:5:0.34:3:3:0,split=2[raw{i}][base{i}];"
                f"[base{i}]scale=144:256:force_original_aspect_ratio=increase,crop=144:256,gblur=sigma=18,"
                f"eq=brightness=-0.16:saturation=0.44,scale={width}:{height},drawbox=c=0x101921@0.82:t=fill[bg{i}];"
                f"[raw{i}]scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos[fg{i}];"
                f"[bg{i}][fg{i}]overlay=(W-w)/2:(H-h)/2,setsar=1,fps={fps},format=yuv420p[v{i}]"
                if payload.get("captureLayout") else
                f"[{i}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,"
                f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color={pad_colour},setsar=1,fps={fps},"
                f"format=yuv420p[v{i}]"
            )
        concat_labels.append(f"[v{i}]")

        probe = probe_cache.get(str(i)) or _ffprobe_json(src, rid)
        if (not payload.get("stripLocationAudio") or ((payload.get("captureLayout") or payload.get("illustration")) and i in (payload.get("liveIndices") or []))) and any(s.get("codec_type") == "audio" for s in probe.get("streams", [])):
            has_audio_any = True
            audio_clip_idx.append(i)

    n = len(clips)
    filters.append("".join(concat_labels) + f"concat=n={n}:v=1:a=0[vcat]")
    video_label = "[vcat]"

    if burn and cues:
        ass_path = os.path.join(os.path.dirname(out_path), os.path.basename(out_path) + ".ass" if payload.get("captureLayout") else "subtitles.ass")
        with open(ass_path, "w", encoding="utf-8") as fh:
            fh.write(_capture_titles(cues, payload.get("chapters") or [], clips, width, height, payload.get("overhead"))
                     if payload.get("captureLayout") else build_ass(cues, style, width, height))
        filters.append(f"{video_label}subtitles='{_escape_filter_path(ass_path)}'[vsub]")
        video_label = "[vsub]"

    total_s = sum(max(0.2, float(c.get("durationMs", 1000)) / 1000) for c in clips)
    # 源镜头 24fps 转 30fps 时每段少 1 帧，六镜累计比时间线短约 200ms；
    # 下游动作覆盖审计按时间线窗口取样，会把最后一镜判成 MISSING。
    # 这里在视频链末端补齐并裁到时间线长度，保证 CFR 帧数与时间线严格一致。
    filters.append(
        f"{video_label}tpad=stop_mode=clone:stop_duration=1,fps={fps},"
        f"trim=0:{total_s:.3f},setpts=PTS-STARTPTS[vlen]"
    )
    video_label = "[vlen]"
    voiceovers = payload.get("voiceovers") or []
    voiceover = payload.get("voiceoverPath")
    if isinstance(voiceovers, list) and voiceovers:
        # LOOP24：逐镜配音。每段按 startMs 延迟，混成一条，再补齐/裁剪到总长。
        labels = []
        base = len(clips)
        for k, vo in enumerate(voiceovers):
            p = vo.get("path") if isinstance(vo, dict) else None
            if not isinstance(p, str) or not os.path.isfile(p):
                raise WorkerError("NOT_FOUND", f"配音片段 {k} 文件不存在：{p}")
            delay = max(0, int(round(float(vo.get("startMs") or 0))))
            inputs += ["-i", p]
            filters.append(
                f"[{base + k}:a]aresample=48000,aformat=channel_layouts=stereo,"
                f"adelay={delay}|{delay}[vo{k}]"
            )
            labels.append(f"[vo{k}]")
        filters.append(
            "".join(labels) + f"amix=inputs={len(labels)}:duration=longest:normalize=0[vomix]"
        )
        # LOOP25：AI 生成镜头自带现场音（环境声/动作声）。UGC 成片需要「配音 + 底噪」，
        # 不能把现场音整条丢掉，否则画面有动作但静得像棚拍。
        if has_audio_any:
            amb = []
            for k, i in enumerate(audio_clip_idx):
                d = max(0.2, float(clips[i].get("durationMs", 1000)) / 1000)
                filters.append(
                    f"[{i}:a]aresample=48000,aformat=channel_layouts=stereo,"
                    f"apad,atrim=0:{d:.3f}[amb{k}]"
                )
                amb.append(f"[amb{k}]")
            gain = float(payload.get("ambienceGain") or 0.32)
            filters.append("".join(amb) + f"concat=n={len(amb)}:v=0:a=1,volume={gain:.3f}[ambmix]")
            filters.append(
                f"[vomix][ambmix]amix=inputs=2:duration=longest:normalize=0,"
                f"apad,atrim=0:{total_s:.3f},asetpts=N/SR/TB[aout]"
            )
        else:
            filters.append(f"[vomix]apad,atrim=0:{total_s:.3f},asetpts=N/SR/TB[aout]")
    elif isinstance(voiceover, str) and voiceover and os.path.isfile(voiceover):
        # LOOP24：配音轨。放在所有片段之后作为独立输入，apad 补静音到总长，
        # atrim 截断超长，保证音轨长度与时间线严格一致。
        inputs += ["-i", voiceover]
        vo_index = len(clips)
        filters.append(
            f"[{vo_index}:a]aresample=48000,aformat=channel_layouts=stereo,"
            f"apad,atrim=0:{total_s:.3f},asetpts=N/SR/TB[aout]"
        )
        if (payload.get("captureLayout") or payload.get("illustration")) and has_audio_any and payload.get("liveIndices"):
            filters[-1] = filters[-1].replace("[aout]", "[speech]")
            beds = []
            start_ms = 0
            for i, clip in enumerate(clips):
                if i in audio_clip_idx:
                    d = clip["durationMs"]/1000
                    filters.append(
                        f"[{i}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:{d:.3f},asetpts=PTS-STARTPTS,"
                        f"highpass=f=85,afade=t=in:d=0.04,afade=t=out:st={d-.055:.3f}:d=0.05,"
                        f"volume=0.22,adelay={start_ms}|{start_ms}[contact{i}]"
                    )
                    beds.append(f"[contact{i}]")
                start_ms += int(clip["durationMs"])
            filters.append("[speech]"+"".join(beds)+f"amix=inputs={1+len(beds)}:duration=first:normalize=0[aout]")
    elif not has_audio_any:
        inputs += ["-f", "lavfi", "-t", f"{total_s:.3f}", "-i", "anullsrc=r=48000:cl=mono"]
        audio_index = len(clips)
        filters.append(f"[{audio_index}:a]aresample=48000,aformat=channel_layouts=mono[aout]")
    else:
        # 有音频的片段拼接；缺音频的片段用静音补齐
        # clean-review 审片版需要保留原始双声道（源镜头为 32k/44.1kHz stereo），
        # 不能像旧默认那样降成 mono。默认仍为 mono，既有渲染行为完全不变。
        audio_layout = str(payload.get("audioChannelLayout") or "mono")
        if audio_layout not in ("mono", "stereo"):
            raise WorkerError("BAD_REQUEST", f"不支持的 audioChannelLayout：{audio_layout}")
        audio_labels = []
        audio_idx_set = set(audio_clip_idx)
        silent_inputs = 0
        for i, clip in enumerate(clips):
            dur = max(0.2, float(clip.get("durationMs", 1000)) / 1000)
            if i in audio_idx_set:
                filters.append(
                    f"[{i}:a]aresample=48000,aformat=channel_layouts={audio_layout},apad,atrim=0:{dur:.3f}[a{i}]"
                )
            else:
                # P0-B：图片片段没有音轨；引用 [i:a] 会让整个 filtergraph 绑定失败。
                # 为无音轨片段补一条等长静音输入，而不是伪造源视频音频。
                silent_index = n + silent_inputs
                inputs += [
                    "-f", "lavfi", "-t", f"{dur:.3f}",
                    "-i", f"anullsrc=r=48000:cl={audio_layout}",
                ]
                filters.append(
                    f"[{silent_index}:a]aresample=48000,aformat=channel_layouts={audio_layout}[a{i}]"
                )
                silent_inputs += 1
            audio_labels.append(f"[a{i}]")
        filters.append("".join(audio_labels) + f"concat=n={n}:v=0:a=1[aout]")

    # LOOP03：可选 BGM 轨。把已授权/本地生成的音乐床压低后混到 aout 之下，
    # 不掩盖人声；未传 bgmPath 时行为与旧版完全一致（向后兼容）。
    audio_label = "[aout]"
    bgm_path = payload.get("bgmPath")
    if isinstance(bgm_path, str) and bgm_path and os.path.isfile(bgm_path):
        # ffmpeg filter 图按 "-i" 出现序号寻址，不是按 inputs token 数。
        bgm_index = inputs.count("-i")
        inputs += ["-i", bgm_path]
        bgm_gain = float(payload.get("bgmGain") or 0.12)
        filters.append(
            f"[{bgm_index}:a]aresample=48000,aformat=channel_layouts=stereo,"
            f"volume={bgm_gain:.3f},apad,atrim=0:{total_s:.3f},asetpts=N/SR/TB[bgm]"
        )
        filters.append(
            f"[aout][bgm]amix=inputs=2:duration=first:normalize=0[abgm]"
        )
        audio_label = "[abgm]"

    # LOOP25：成片响度归一。手机竖屏 UGC 素材 + 本地 TTS 叠加后均值只有 -21 dB，
    # 平台端会二次压，交付前先归到 -16 LUFS（BS.1770）更像正常创作者视频。
    if payload.get("loudnorm", True) is not False:
        filters.append(f"{audio_label}loudnorm=I=-16:TP=-1.5:LRA=11[aoutn]")
        audio_label = "[aoutn]"

    filter_complex = ";".join(filters)
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        *inputs,
        "-filter_complex", filter_complex,
        "-map", video_label, "-map", audio_label,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        "-pix_fmt", "yuv420p", "-r", str(fps),
        "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
        "-movflags", "+faststart",
        out_path,
    ]

    gpu_ffmpeg = os.environ.get("LION_FFMPEG_NVENC")
    encoder = "libx264"
    gpu_failure = None
    if gpu_ffmpeg and os.path.isfile(gpu_ffmpeg) and width >= 256 and height >= 144:
        gpu_cmd = list(cmd)
        gpu_cmd[0] = gpu_ffmpeg
        codec_index = gpu_cmd.index("-c:v") + 1
        gpu_cmd[codec_index:codec_index + 5] = ["h264_nvenc", "-preset", "p4", "-cq", "20"]
        proc = run_tool(gpu_cmd, 900, rid)
        if proc.returncode == 0:
            cmd = gpu_cmd
            encoder = "h264_nvenc"
        else:
            gpu_failure = (proc.stderr or "")[-350:]
    if encoder == "libx264" and rid not in _cancelled:
        proc = run_tool(cmd, 900, rid)
    if rid in _cancelled:
        raise WorkerError("CANCELLED", "操作已被取消")
    ok = proc.returncode == 0 and os.path.isfile(out_path) and os.path.getsize(out_path) > 0
    if not ok:
        return {
            "ok": False,
            "command": " ".join(cmd),
            "stderrTail": (proc.stderr or "")[-1500:],
            "exitCode": proc.returncode,
        }

    probe = _ffprobe_json(out_path, rid)
    streams = {s.get("codec_type"): s for s in probe.get("streams", [])}
    video_duration = float(streams.get("video", {}).get("duration") or 0)
    audio_duration = float(streams.get("audio", {}).get("duration") or 0)
    duration_ms = int(float(probe.get("format", {}).get("duration") or 0) * 1000)
    tolerance = max(0.25, 2 / fps)
    if (duration_ms <= 0 or video_duration <= 0 or audio_duration <= 0
            or abs(video_duration - total_s) > tolerance
            or abs(audio_duration - total_s) > tolerance):
        raise WorkerError(
            "RENDER_STREAM_DURATION_MISMATCH",
            f"时间线 {total_s:.3f}s，视频 {video_duration:.3f}s，音频 {audio_duration:.3f}s",
        )
    with open(out_path, "rb") as fh:
        digest = hashlib.file_digest(fh, "sha256").hexdigest()
    return {
        "ok": True,
        "absPath": out_path,
        "digest": f"sha256-{digest}",
        "bytes": os.path.getsize(out_path),
        "durationMs": duration_ms,
        "videoEncoder": encoder,
        "hardwareFallback": gpu_failure,
        "stderrTail": (proc.stderr or "")[-500:],
        "command": " ".join(cmd),
        "filterGraph": filter_complex,
    }


def _adapter(capability: str, argv: list[str], rid: str, timeout: int) -> dict:
    """调用 LOOP03 已验收的本地 adapter（只读复用，不修改其代码）。"""
    if not os.path.isfile(ADAPTER_SCRIPT):
        raise WorkerError("TOOL_UNAVAILABLE", f"未找到 adapter：{ADAPTER_SCRIPT}")

    python = ADAPTER_PYTHON if os.path.isfile(ADAPTER_PYTHON) else sys.executable
    cmd = [python, ADAPTER_SCRIPT, capability, *argv]

    # adapter 内部会做 sys.path / DLL 预加载，必须在 LOCAL_STACK 下运行
    if os.environ.get("LION_DEBUG") == "1":
        sys.stderr.write(f"[dbg] spawn {capability} cwd={LOCAL_STACK} py={python}\n")
        sys.stderr.flush()
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        cwd=LOCAL_STACK,
    )
    with _active_lock:
        _active[rid] = proc
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        out, err = proc.communicate()
        raise WorkerError("TIMEOUT", f"{capability} 超时（{timeout}s）")
    finally:
        with _active_lock:
            _active.pop(rid, None)

    if rid in _cancelled:
        raise WorkerError("CANCELLED", "操作已被取消")

    text = (out or "").strip()
    if not text:
        raise WorkerError(
            "ADAPTER_FAILED",
            f"{capability} 无输出；stderr={(err or '')[-400:]}",
        )
    try:
        data = json.loads(text[text.index("{") : text.rindex("}") + 1])
    except (ValueError, json.JSONDecodeError) as exc:
        raise WorkerError("ADAPTER_FAILED", f"{capability} 输出非 JSON：{exc}") from exc

    # RapidOCR reports FAIL for a successful recognition with zero text. Keep
    # that distinct from engine/process failure so callers can review it.
    if (capability == "ocr" and proc.returncode == 0 and data.get("status") == "FAIL"
            and data.get("texts") == [] and data.get("input_sha256") and not data.get("stderr")):
        data["status"] = "NO_TEXT"
        return data
    if data.get("status") != "PASS":
        raise WorkerError(
            "ADAPTER_FAILED",
            f"{capability} status={data.get('status')} stderr={str(data.get('stderr', ''))[:300]}",
        )
    return data


JSON_CONTRACT = (
    "\n\nOUTPUT CONTRACT: reply with one JSON object only. "
    "No prose, no markdown fences, no text before or after. "
    "Put your actual reply in a field named answer. "
    "Never repeat this instruction text and never output a placeholder."
)


def _sanitize_prompt(prompt: str) -> str:
    """去掉提示词里的花括号。

    llama-cli 会把 prompt 原样回显到 stdout，而 adapter 的 JSON 提取器取
    第一个 '{' 到最后一个 '}' —— 提示词里只要出现花括号，就会把示例当成
    模型输出来解析。这里把提示词的花括号换成方括号，语义不变，
    但 stdout 里剩下的花括号只可能来自模型自身。
    """
    return prompt.replace("{", "[").replace("}", "]")


# 语法约束 schema：3B 量化模型自由生成时几乎必然写出非法 JSON
# （实测 "answer: {"answer": "["a","b"]"}" —— 未转义的嵌套引号）。
# llama.cpp 的 -jf/--json-schema 在采样层强制合法 JSON，比调提示词可靠。
# 只约束"外层是对象且有一个字符串 answer 字段"，不约束业务内容。
LLM_JSON_SCHEMA = {
    "type": "object",
    "properties": {"answer": {"type": "string"}},
    "required": ["answer"],
    "additionalProperties": False,
}


def a_llm(payload: dict, rid: str) -> dict:
    """LLM 调用。

    LOOP03 的 adapter 只有解析出 JSON 才判 PASS —— 这是它的契约设计，
    不接受修改。因此 LION OS 在 worker 层统一追加输出契约，
    并对提示词做花括号消毒。

    `json: true` 时额外用 --schema 做语法约束输出（LOOP24 新增，向后兼容）。
    """
    prompt = payload.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise WorkerError("BAD_REQUEST", "缺少 prompt")
    count = payload.get("shotCount")
    if count is not None and (type(count) is not int or not 1 <= count <= 3):
        raise WorkerError("BAD_REQUEST", "镜头分类每批限 1 至 3 镜")
    contract = " Return only a JSON object containing shots." if count else JSON_CONTRACT
    argv = ["--prompt", _sanitize_prompt(prompt) + contract]
    schema_file = None
    if payload.get("json"):
        import tempfile

        fd, schema_file = tempfile.mkstemp(suffix=".schema.json", prefix="lion-llm-")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            schema = LLM_JSON_SCHEMA
            if not count and payload.get("englishOnly") is True:
                schema = {**LLM_JSON_SCHEMA, "properties": {"answer": {"type": "string", "pattern": "^[A-Za-z][A-Za-z,' -]{4,76}[!.?]$"}}}
            if count:
                keys = ["shot_type", "product_visibility", "hook_role", "tone"]
                shot = {"type": "object", "properties": {k: {"type": "string"} for k in keys},
                        "required": keys, "additionalProperties": False}
                schema = {"type": "object", "required": ["shots"], "additionalProperties": False,
                          "properties": {"shots": {"type": "array", "items": shot,
                                                   "minItems": count, "maxItems": count}}}
            json.dump(schema, f)
        argv += ["--schema", schema_file]
    if payload.get("cpu"):
        argv.append("--cpu")
    try:
        data = _adapter("llm", argv, rid, 600)
    finally:
        if schema_file:
            try:
                os.unlink(schema_file)
            except OSError:
                pass

    parsed = data.get("parsed_json")
    text = None
    if isinstance(parsed, dict):
        for key in ("answer", "response", "text", "result"):
            v = parsed.get(key)
            if isinstance(v, str) and v.strip():
                text = v.strip()
                break
    elif isinstance(parsed, list):
        text = json.dumps(parsed, ensure_ascii=False)
    return {
        "adapter": "llm",
        "model": data.get("model"),
        "device": data.get("device"),
        "parsed_json": parsed,
        "response": text,
        "raw_json": json.dumps(parsed, ensure_ascii=False) if parsed is not None else "",
        "latency_s": data.get("latency_s"),
    }


VLM_LOG_PREFIXES = (
    "main:", "load_", "llama_", "clip_", "mtmd_", "ggml_", "build:", "system_info:",
    "sampling:", "generate:", "print_info:", "encode_", "init:", "warning:",
    "encoding image", "image slice", "decoding image", "image decoded", "chat template", "eval time", "batch 1/1",
    "total time", "tokens per second", "llama_perf",
)


def _clean_vlm_text(text: str) -> str:
    """剔掉 llama-mtmd-cli 打到 stdout 的加载日志，只保留真正的回答。

    adapter 用 stdout.split("\\n\\n")[-1] 取答案，但最后一段往往仍是
    "main: loading model: ..." 这类日志，会把模型输出整体污染成路径字符串。
    """
    keep = []
    for line in (text or "").splitlines():
        low = line.strip().lower()
        if not low:
            continue
        if any(low.startswith(p) for p in VLM_LOG_PREFIXES):
            continue
        if low.startswith("loading model") or "\\models\\" in low or "/models/" in low:
            continue
        keep.append(line.strip())
    return " ".join(keep).strip()


def a_vlm(payload: dict, rid: str) -> dict:
    image = payload.get("image")
    question = payload.get("question")
    if not isinstance(image, str) or not isinstance(question, str):
        raise WorkerError("BAD_REQUEST", "缺少 image / question")
    panels = payload.get("referenceImages") or payload.get("sequenceImages") or []
    if not isinstance(panels, list) or len(panels) > 2 or any(not isinstance(p, str) for p in panels):
        raise WorkerError("BAD_REQUEST", "最多支持两个对照图像")
    with tempfile.TemporaryDirectory(prefix="lion-vlm-") as temp:
        if panels:
            from PIL import Image, ImageDraw, ImageOps

            width, height = 420, 448
            sheet = Image.new("RGB", (width * (len(panels) + 1), height), "#eeeeee")
            draw = ImageDraw.Draw(sheet)
            for index, source in enumerate([image, *panels]):
                with Image.open(source) as original:
                    rgba = original.convert("RGBA")
                    matte = Image.new("RGBA", rgba.size, "#eeeeee")
                    matte.alpha_composite(rgba)
                    panel = ImageOps.contain(matte.convert("RGB"), (width, height - 24))
                    left = index * width + (width - panel.width) // 2
                    sheet.paste(panel, (left, 24))
                    draw.text((index * width + 8, 5), chr(65 + index), fill="black")
            image = os.path.join(temp, "comparison.jpg")
            sheet.save(image, quality=94)
        argv = ["--image", image, "--question", question]
        schema = payload.get("jsonSchema")
        if isinstance(schema, dict):
            import json as _json

            schema_path = os.path.join(temp, "schema.json")
            with open(schema_path, "w", encoding="utf-8") as handle:
                _json.dump(schema, handle, ensure_ascii=False)
            argv += ["--schema", schema_path]
        if payload.get("cpu"):
            argv.append("--cpu")
        data = _adapter("vlm", argv, rid, 600)
    raw = str(data.get("response") or "")
    cleaned = _clean_vlm_text(raw)
    return {
        "adapter": "vlm",
        "model": data.get("model"),
        "device": data.get("device"),
        "response": cleaned or None,
        "raw_response": raw[:2000],
        "latency_s": data.get("latency_s"),
    }


def a_product_composite(payload: dict, rid: str) -> dict:
    """Composite only the matching SKU mask. Measure opaque pixels against source."""
    import hashlib
    from PIL import Image, ImageOps, ImageChops, ImageStat
    from pathlib import Path
    import io
    def verified(name):
        raw = Path(payload[name]).read_bytes()
        if hashlib.sha256(raw).hexdigest() != payload[name + "Hash"]:
            raise WorkerError("BAD_REQUEST", "原图或遮罩指纹有变化，已暂停合成")
        return ImageOps.exif_transpose(Image.open(io.BytesIO(raw)))
    src = verified("source").convert("RGB")
    mask = verified("mask").convert("L")
    if mask.size != src.size:
        raise WorkerError("BAD_REQUEST", "遮罩与原图尺寸不一致")
    bounds = mask.point(lambda x: 255 if x > 8 else 0).getbbox()
    coverage = ImageStat.Stat(mask).mean[0] / 255
    if not bounds or not .01 < coverage < .97:
        raise WorkerError("BAD_REQUEST", "抠图未识别到独立商品，请换用干净的单品图")
    bg = Image.open(payload["background"]).convert("RGB")
    if bg.size != (576, 1024):
        raise WorkerError("BAD_REQUEST", "背景尺寸不符合竖图要求")
    subject = ImageOps.contain(src.crop(bounds), (510, 745), Image.Resampling.LANCZOS)
    alpha = mask.crop(bounds).resize(subject.size, Image.Resampling.LANCZOS)
    core = alpha.point(lambda v: 255 if v >= 250 else 0)
    if not core.getbbox():
        raise WorkerError("BAD_REQUEST", "抠图主体不完整")
    x, y = (576-subject.width)//2, (1024-subject.height)//2
    bg.paste(subject, (x,y), alpha)
    with open(payload["dest"], "xb") as f:
        bg.save(f, "PNG")
    out = Path(payload["dest"]).read_bytes()
    region = Image.open(io.BytesIO(out)).crop((x,y,x+subject.width,y+subject.height))
    diff = ImageStat.Stat(ImageChops.difference(region, subject), core).mean
    return {"sha256":hashlib.sha256(out).hexdigest(),"bytes":len(out),"bounds":list(bounds),
            "placement":[x,y,subject.width,subject.height],"coverage":coverage,
            "channelDiff":diff,"meanAbsDiff":sum(diff)/3}


def a_ocr(payload: dict, rid: str) -> dict:
    image = payload.get("image")
    if not isinstance(image, str):
        raise WorkerError("BAD_REQUEST", "缺少 image")
    region = payload.get("region")
    if region is None and not image.lower().endswith(".webp"):
        return _adapter("ocr", ["--image", image], rid, 300)
    if region is None:
        region = [0, 0, 1, 1]
    if (not isinstance(region, list) or len(region) != 4
            or any(not isinstance(n, (int, float)) or not 0 <= n <= 1 for n in region)
            or region[0] >= region[2] or region[1] >= region[3]):
        raise WorkerError("BAD_REQUEST", "无效的 OCR 区域")
    from PIL import Image

    with tempfile.TemporaryDirectory(prefix="lion-ocr-") as temp, Image.open(image) as source:
        left, top, right, bottom = region
        pixels = (int(left * source.width), int(top * source.height),
                  min(source.width, int(right * source.width) + 1),
                  min(source.height, int(bottom * source.height) + 1))
        crop = source.crop(pixels).convert("RGBA")
        matte = Image.new("RGBA", crop.size, "#eeeeee")
        matte.alpha_composite(crop)
        crop = matte.convert("RGB")
        scale = min(3, max(1, 280 / crop.width))
        if scale > 1:
            crop = crop.resize((round(crop.width * scale), round(crop.height * scale)), Image.Resampling.LANCZOS)
        region_path = os.path.join(temp, "logo.png")
        crop.save(region_path)
        return _adapter("ocr", ["--image", region_path], rid, 300)


def a_asr(payload: dict, rid: str) -> dict:
    audio = payload.get("audio")
    if not isinstance(audio, str):
        raise WorkerError("BAD_REQUEST", "缺少 audio")
    argv = ["--audio", audio, "--lang", str(payload.get("lang") or "en")]
    if payload.get("gpu"):
        argv.append("--gpu")
    return _adapter("asr", argv, rid, 900)


def a_tts(payload: dict, rid: str) -> dict:
    text = payload.get("text")
    if not isinstance(text, str) or not text.strip():
        raise WorkerError("BAD_REQUEST", "缺少 text")
    return _adapter(
        "tts", ["--text", text, "--lang", str(payload.get("lang") or "en")], rid, 300
    )


def a_asr_segments(payload: dict, rid: str) -> dict:
    """分段 ASR：返回每句文本与时间戳，供把对白归属到具体镜头。

    复用 LOCAL_MODEL_STACK 已验收的 whisper-large-v3 权重，但由本 worker
    直接驱动 faster-whisper，以便拿到 segment 级文本。
    不修改模型工作区任何文件。
    """
    audio = payload.get("audio")
    if not isinstance(audio, str) or not os.path.isfile(audio):
        raise WorkerError("NOT_FOUND", f"音频不存在：{audio}")
    lang = str(payload.get("lang") or "en")
    cuda_runtime = os.environ.get("LION_CTRANSLATE2_CUDA")
    gpu = bool(payload.get("gpu")) or (bool(cuda_runtime) and payload.get("cpu") is not True)

    site = os.path.join(LOCAL_STACK, "venv", "Lib", "site-packages")
    model_dir = os.path.join(LOCAL_STACK, "models", "asr", "whisper-large-v3")
    if not os.path.isdir(model_dir):
        raise WorkerError("TOOL_UNAVAILABLE", f"未找到 ASR 模型：{model_dir}")
    if site not in sys.path:
        sys.path.insert(0, site)

    if gpu:
        import ctypes

        cuda_folder = cuda_runtime or os.path.join(site, "nvidia", "cublas", "bin")
        try:
            if os.path.isdir(cuda_folder) and not _cuda_dll_handles:
                _cuda_dll_handles.append(os.add_dll_directory(cuda_folder))
                ctypes.CDLL(os.path.join(cuda_folder, "cublas64_12.dll"))
        except (AttributeError, OSError):
            gpu = False

    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise WorkerError("TOOL_UNAVAILABLE", f"faster_whisper 不可用：{exc}") from exc

    def _dbg(msg: str) -> None:
        if os.environ.get("LION_DEBUG") == "1":
            sys.stderr.write(f"[asr] {msg}\n")
            sys.stderr.flush()

    _dbg("import ok")
    t0 = time.time()
    # 关闭跨段上下文传播并使用标准阈值，抑制纯音乐/环境声上的 Whisper 幻觉。
    condition_on_previous_text = bool(payload.get("conditionOnPreviousText", False))
    raw_no_speech = payload.get("noSpeechThreshold")
    no_speech_threshold = float(raw_no_speech) if isinstance(raw_no_speech, (int, float)) else 0.6
    raw_logprob = payload.get("logprobThreshold")
    logprob_threshold = float(raw_logprob) if isinstance(raw_logprob, (int, float)) else -1.0
    def transcribe(use_gpu):
        model = WhisperModel(
            model_dir, device="cuda" if use_gpu else "cpu", compute_type="float16" if use_gpu else "int8"
        )
        observations, info = model.transcribe(
            audio, beam_size=5, language=lang, condition_on_previous_text=condition_on_previous_text,
            no_speech_threshold=no_speech_threshold, log_prob_threshold=logprob_threshold,
        )
        return list(observations), info

    fallback = None
    try:
        segs, info = transcribe(gpu)
    except (RuntimeError, OSError, ValueError) as exc:
        if not gpu:
            raise
        fallback = str(exc)[-250:]
        gpu = False
        segs, info = transcribe(False)
    _dbg("transcribe generator created")
    segments = []
    for s in segs:
        text = (s.text or "").strip()
        if not text:
            continue
        segments.append(
            {
                "startMs": int(round(s.start * 1000)),
                "endMs": int(round(s.end * 1000)),
                "text": text,
                "noSpeechProb": round(float(getattr(s, "no_speech_prob", 0.0)), 4),
                "avgLogprob": round(float(getattr(s, "avg_logprob", 0.0)), 4),
            }
        )
    _dbg(f"decoded {len(segments)} segments")
    if rid in _cancelled:
        raise WorkerError("CANCELLED", "操作已被取消")

    return {
        "adapter": "asr_segments",
        "model": "Whisper large-v3 CTranslate2",
        "device": "cuda:0" if gpu else "cpu/int8",
        "hardwareFallback": fallback,
        "language": getattr(info, "language", lang),
        "segmentCount": len(segments),
        "segments": segments,
        "transcript": " ".join(s["text"] for s in segments),
        "decodeOptions": {
            "conditionOnPreviousText": condition_on_previous_text,
            "noSpeechThreshold": no_speech_threshold,
            "logprobThreshold": logprob_threshold,
        },
        "latency_s": round(time.time() - t0, 2),
    }


def a_cancel(payload: dict, _rid: str) -> dict:
    target = payload.get("request_id")
    if not isinstance(target, str):
        raise WorkerError("BAD_REQUEST", "缺少 request_id")
    _cancelled.add(target)
    with _active_lock:
        proc = _active.get(target)
    if proc and proc.poll() is None:
        proc.kill()
        return {"cancelled": True, "requestId": target, "killed": True}
    return {"cancelled": True, "requestId": target, "killed": False}


ACTIONS = {
    "ping": a_ping,
    "capabilities": a_capabilities,
    "sha256": a_sha256,
    "stat": a_stat,
    "probe_media": a_probe_media,
    "extract_frames": a_extract_frames,
    "detect_scenes": a_detect_scenes,
    "extract_audio": a_extract_audio,
    "has_audio": a_has_audio,
    "analyze_audio": a_analyze_audio,
    "export_audio_mp3": a_export_audio_mp3,
    "write_subtitles": a_write_subtitles,
    "preflight_timeline": a_preflight_timeline,
    "render_timeline": a_render_timeline,
    "llm": a_llm,
    "vlm": a_vlm,
    "product_composite": a_product_composite,
    "ocr": a_ocr,
    "asr": a_asr,
    "asr_segments": a_asr_segments,
    "tts": a_tts,
    "cancel": a_cancel,
}


def handle(req: dict) -> dict:
    rid = req.get("request_id")
    action = req.get("action")
    payload = req.get("payload") or {}
    t0 = time.time()

    if not isinstance(action, str):
        return _err(rid, "BAD_REQUEST", "缺少 action", t0)
    fn = ACTIONS.get(action)
    if fn is None:
        return _err(rid, "UNKNOWN_ACTION", f"未知 action：{action}", t0)

    try:
        with model_lease(action):
            result = fn(payload if isinstance(payload, dict) else {}, str(rid))
        return {
            "request_id": rid,
            "status": "OK",
            "result": result,
            "error": None,
            "duration_ms": int((time.time() - t0) * 1000),
        }
    except WorkerError as exc:
        return _err(rid, exc.code, exc.message, t0)
    except Exception as exc:  # noqa: BLE001
        return _err(rid, "INTERNAL", f"{type(exc).__name__}: {exc}", t0)


def _err(rid: Any, code: str, message: str, t0: float) -> dict:
    return {
        "request_id": rid,
        "status": "ERROR",
        "result": None,
        "error": {"code": code, "message": message},
        "duration_ms": int((time.time() - t0) * 1000),
    }


def _serve(req: dict) -> None:
    global _inflight
    with _active_lock:
        _inflight += 1
    try:
        emit(handle(req))
    finally:
        with _active_lock:
            _inflight -= 1



def _stdin_pipe_ready() -> bool:
    """Windows 上判断 stdin 管道是否有数据，避免阻塞式读取。

    为什么必须这样：在 Windows 上对管道调用 os.read / readline 会阻塞在 CRT 层
    且**不释放 GIL**。一旦主线程卡在那里，其他工作线程连调度机会都没有 ——
    实测表现为 ctranslate2 加载 whisper 模型时永久卡死（线程连 import 都没跑完）。
    用 PeekNamedPipe 先探一下有没有数据，没有就 sleep（sleep 会释放 GIL）。
    """
    if os.name != "nt":
        return True
    try:
        import ctypes
        from ctypes import wintypes

        handle = ctypes.windll.kernel32.GetStdHandle(-10)  # STD_INPUT_HANDLE
        avail = wintypes.DWORD(0)
        ok = ctypes.windll.kernel32.PeekNamedPipe(
            handle, None, 0, None, ctypes.byref(avail), None
        )
        if not ok:
            return True  # 不是管道（控制台/重定向文件），退化为直接读
        return avail.value > 0
    except Exception:
        return True


def main() -> int:
    """协议主循环。

    刻意不用 `for line in sys.stdin` / `readline()`：缓冲式读取会让主线程
    长时间阻塞在管道读取上，实测会导致 ctranslate2 在子线程里加载模型时死锁
    （whisper-large-v3 卡在 WhisperModel(...) 数分钟不返回）。
    这里用 os.read 直接读原始字节，主循环保持纯粹的非缓冲状态。
    """
    buf = b""
    stopping = False

    while not stopping:
        if not _stdin_pipe_ready():
            time.sleep(0.02)  # 释放 GIL，让工作线程正常调度
            continue
        try:
            chunk = os.read(0, 65536)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
        while b"\n" in buf:
            raw, buf = buf.split(b"\n", 1)
            text = raw.decode("utf-8", "replace").strip()
            if not text:
                continue
            try:
                req = json.loads(text)
            except json.JSONDecodeError as exc:
                emit(_err(None, "BAD_JSON", str(exc), time.time()))
                continue

            action = req.get("action")
            if action == "__shutdown__":
                stopping = True
                break
            if action == "cancel":
                emit(handle(req))
                continue
            threading.Thread(target=_serve, args=(req,), daemon=True).start()

    # 等待在途任务结束。默认 120s：ASR/LLM 这类长操作不能被 5s 宽限打断，
    # 否则结果会在客户端已关闭时才产出，被静默丢弃。
    grace = float(os.environ.get("LION_SHUTDOWN_GRACE", "120"))
    deadline = time.time() + grace
    while time.time() < deadline:
        with _active_lock:
            if _inflight == 0 and not _active:
                break
        time.sleep(0.02)
    with _active_lock:
        abandoned = _inflight
    if abandoned:
        emit(
            {
                "request_id": None,
                "status": "ERROR",
                "result": None,
                "error": {
                    "code": "SHUTDOWN_INFLIGHT",
                    "message": f"关闭时有 {abandoned} 个在途任务未完成（宽限 {grace}s 已用尽）",
                },
                "duration_ms": 0,
            }
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
