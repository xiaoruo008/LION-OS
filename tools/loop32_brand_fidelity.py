#!/usr/bin/env python3
"""Generate a dependency-free 1080x1920 RGBA brand-fidelity fixture.

This fixture is deliberately synthetic. It does not represent a customer
product or a real FRP/FRC part. The full-frame meanAbsDiff comparator remains
useful for detecting broad render corruption, but it cannot decide brand
truthfulness by itself. A small logo edit can be diluted by the background,
while a background-only edit can make the full-frame score large.

The output includes full-frame, product-region, logo-region and component-
region metrics so a verifier can route local changes separately from global
render changes. No third-party image library or model is required.
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import zlib
from typing import Iterable

WIDTH = 1080
HEIGHT = 1920
PRODUCT = (300, 420, 780, 1510)
LOGO = (450, 620, 630, 780)
COMPONENT = (350, 1160, 480, 1300)


def png_chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + kind
        + payload
        + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    )


def write_png(path: str, pixels: bytearray) -> None:
    rows = []
    stride = WIDTH * 4
    for y in range(HEIGHT):
        rows.append(b"\x00" + bytes(pixels[y * stride:(y + 1) * stride]))
    raw = b"".join(rows)
    header = struct.pack(">IIBBBBB", WIDTH, HEIGHT, 8, 6, 0, 0, 0)
    payload = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", header)
        + png_chunk(b"IDAT", zlib.compress(raw, 1))
        + png_chunk(b"IEND", b"")
    )
    with open(path, "wb") as handle:
        handle.write(payload)


def index(x: int, y: int) -> int:
    return (y * WIDTH + x) * 4


def fill(pixels: bytearray, box: tuple[int, int, int, int], color: tuple[int, int, int, int]) -> None:
    x0, y0, x1, y1 = box
    for y in range(max(0, y0), min(HEIGHT, y1)):
        for x in range(max(0, x0), min(WIDTH, x1)):
            pos = index(x, y)
            pixels[pos:pos + 4] = bytes(color)


def draw_letter(pixels: bytearray, box: tuple[int, int, int, int], letter: str, color: tuple[int, int, int, int]) -> None:
    # A tiny block font keeps this fixture deterministic and OCR-independent.
    glyphs = {
        "F": ("11111", "10000", "10000", "11110", "10000", "10000", "10000"),
        "C": ("01111", "10000", "10000", "10000", "10000", "10000", "01111"),
        "X": ("10001", "01010", "00100", "00100", "00100", "01010", "10001"),
    }
    glyph = glyphs[letter]
    x0, y0, x1, y1 = box
    cell_w = max(1, (x1 - x0) // len(glyph[0]))
    cell_h = max(1, (y1 - y0) // len(glyph))
    for row, values in enumerate(glyph):
        for col, value in enumerate(values):
            if value == "1":
                fill(pixels, (x0 + col * cell_w, y0 + row * cell_h,
                             x0 + (col + 1) * cell_w, y0 + (row + 1) * cell_h), color)


def base_scene() -> bytearray:
    pixels = bytearray(WIDTH * HEIGHT * 4)
    # Neutral studio background with broad gradients and a small shadow.
    for y in range(HEIGHT):
        v = 235 - int(45 * y / max(1, HEIGHT - 1))
        for x in range(WIDTH):
            u = int(12 * x / max(1, WIDTH - 1))
            pos = index(x, y)
            pixels[pos:pos + 4] = bytes((v - u, v - u, v - u, 255))
    fill(pixels, (260, 1450, 820, 1560), (105, 105, 105, 255))
    # Product shell and two panels.
    fill(pixels, (300, 420, 780, 1460), (38, 54, 66, 255))
    fill(pixels, (340, 470, 740, 880), (60, 86, 96, 255))
    fill(pixels, (340, 910, 740, 1410), (48, 68, 82, 255))
    fill(pixels, (365, 955, 715, 1110), (20, 30, 38, 255))
    # Component details and original logo.
    fill(pixels, (350, 1160, 480, 1300), (178, 42, 38, 255))
    fill(pixels, (600, 1160, 730, 1300), (178, 42, 38, 255))
    fill(pixels, LOGO, (232, 238, 241, 255))
    draw_letter(pixels, (485, 642, 595, 758), "F", (18, 35, 47, 255))
    fill(pixels, (485, 642, 595, 648), (232, 238, 241, 255))
    return pixels


def clone(pixels: bytearray) -> bytearray:
    return bytearray(pixels)


def background_change(pixels: bytearray) -> bytearray:
    result = clone(pixels)
    # Change only outside the product. This is intentionally a large global
    # change with an unchanged product region.
    x0, y0, x1, y1 = PRODUCT
    for y in range(HEIGHT):
        for x in range(WIDTH):
            if x0 <= x < x1 and y0 <= y < y1:
                continue
            pos = index(x, y)
            result[pos:pos + 4] = bytes((0, 0, 0, 255))
    return result


def logo_substitution(pixels: bytearray) -> bytearray:
    result = clone(pixels)
    fill(result, LOGO, (232, 238, 241, 255))
    draw_letter(result, (485, 642, 595, 758), "C", (18, 35, 47, 255))
    fill(result, (485, 642, 595, 648), (232, 238, 241, 255))
    return result


def logo_missing(pixels: bytearray) -> bytearray:
    result = clone(pixels)
    fill(result, LOGO, (60, 86, 96, 255))
    return result


def perspective_shift(pixels: bytearray) -> bytearray:
    result = clone(pixels)
    fill(result, LOGO, (232, 238, 241, 255))
    draw_letter(result, (492, 642, 602, 758), "F", (18, 35, 47, 255))
    fill(result, (492, 642, 602, 648), (232, 238, 241, 255))
    return result


def component_change(pixels: bytearray) -> bytearray:
    result = clone(pixels)
    fill(result, (350, 1160, 480, 1300), (32, 148, 64, 255))
    return result


def color_error(pixels: bytearray) -> bytearray:
    result = clone(pixels)
    fill(result, (300, 420, 780, 1460), (168, 45, 52, 255))
    fill(result, (340, 470, 740, 880), (188, 60, 68, 255))
    return result


def compression_and_motion_blur(pixels: bytearray) -> bytearray:
    result = clone(pixels)
    # Mild quantisation plus a one-pixel horizontal blend approximates a
    # normal delivery compression/motion-blur perturbation without a library.
    for y in range(HEIGHT):
        for x in range(WIDTH):
            pos = index(x, y)
            left = index(max(0, x - 1), y)
            right = index(min(WIDTH - 1, x + 1), y)
            for channel in range(3):
                value = (pixels[left + channel] + 2 * pixels[pos + channel] + pixels[right + channel]) // 4
                result[pos + channel] = (value // 8) * 8
    return result


def read_png(path: str) -> tuple[int, int, bytes]:
    data = open(path, "rb").read()
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("unsupported image format")
    pos = 8
    width = height = None
    bit_depth = color_type = None
    compressed = bytearray()
    while pos < len(data):
        size = struct.unpack(">I", data[pos:pos + 4])[0]
        kind = data[pos + 4:pos + 8]
        payload = data[pos + 8:pos + 8 + size]
        pos += 12 + size
        if kind == b"IHDR":
            width, height, bit_depth, color_type, _, _, _ = struct.unpack(">IIBBBBB", payload)
        elif kind == b"IDAT":
            compressed.extend(payload)
        elif kind == b"IEND":
            break
    if width is None or height is None or bit_depth != 8 or color_type != 6:
        raise ValueError("expected 8-bit RGBA PNG")
    raw = zlib.decompress(bytes(compressed))
    stride = width * 4
    rows = []
    offset = 0
    previous = bytearray(stride)
    for _ in range(height):
        filter_type = raw[offset]
        offset += 1
        current = bytearray(raw[offset:offset + stride])
        offset += stride
        for i in range(stride):
            left = current[i - 4] if i >= 4 else 0
            up = previous[i]
            up_left = previous[i - 4] if i >= 4 else 0
            if filter_type == 1:
                current[i] = (current[i] + left) & 255
            elif filter_type == 2:
                current[i] = (current[i] + up) & 255
            elif filter_type == 3:
                current[i] = (current[i] + ((left + up) // 2)) & 255
            elif filter_type == 4:
                p = left + up - up_left
                pa, pb, pc = abs(p - left), abs(p - up), abs(p - up_left)
                predictor = left if pa <= pb and pa <= pc else (up if pb <= pc else up_left)
                current[i] = (current[i] + predictor) & 255
            elif filter_type != 0:
                raise ValueError(f"unsupported PNG filter {filter_type}")
        rows.append(bytes(current))
        previous = current
    return width, height, b"".join(rows)


def mean_abs_diff(reference: bytes, candidate: bytes, width: int, region: tuple[int, int, int, int] | None = None) -> float:
    if region is None:
        start = 0
        end = len(reference)
        pairs: Iterable[tuple[int, int]] = zip(reference[start:end], candidate[start:end])
    else:
        x0, y0, x1, y1 = region
        values: list[tuple[int, int]] = []
        for y in range(y0, y1):
            row_start = (y * width + x0) * 4
            row_end = (y * width + x1) * 4
            values.extend(zip(reference[row_start:row_end], candidate[row_start:row_end]))
        pairs = values
    total = 0
    count = 0
    for left, right in pairs:
        total += abs(left - right)
        count += 1
    return round(total / max(1, count), 6)


def compare(reference_path: str, candidate_path: str) -> dict[str, object]:
    rw, rh, reference = read_png(reference_path)
    cw, ch, candidate = read_png(candidate_path)
    if (rw, rh) != (cw, ch):
        raise ValueError("image dimensions differ")
    return {
        "globalMeanAbsDiff": mean_abs_diff(reference, candidate, rw),
        "productMeanAbsDiff": mean_abs_diff(reference, candidate, rw, PRODUCT),
        "logoMeanAbsDiff": mean_abs_diff(reference, candidate, rw, LOGO),
        "componentMeanAbsDiff": mean_abs_diff(reference, candidate, rw, COMPONENT),
        "width": rw,
        "height": rh,
    }


def classify(value: float) -> str:
    if value >= 12:
        return "AI_REALITY_DEVIATION"
    if value >= 5:
        return "PRODUCT_VARIATION"
    return "REAL_TRACE"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, help="directory for synthetic PNGs and results.json")
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    reference = base_scene()
    reference_path = os.path.join(args.out, "frp_reference.png")
    write_png(reference_path, reference)
    variants = {
        "frp_to_frp": reference,
        "frp_to_frc": logo_substitution(reference),
        "logo_missing": logo_missing(reference),
        "normal_perspective": perspective_shift(reference),
        "part_change": component_change(reference),
        "color_error": color_error(reference),
        "background_only": background_change(reference),
        "normal_compression_motion_blur": compression_and_motion_blur(reference),
    }
    results: dict[str, object] = {
        "schema": "lion.brand-fidelity.synthetic.v1",
        "synthetic": True,
        "dimensions": {"width": WIDTH, "height": HEIGHT, "format": "RGBA PNG"},
        "regions": {
            "product": PRODUCT,
            "logo": LOGO,
            "component": COMPONENT,
        },
        "thresholds": {"review": 5, "reject": 12},
        "scope": "Global mean is a broad render-corruption signal. Product/logo/component regions are required for brand truth decisions.",
        "cases": {},
    }
    for name, pixels in variants.items():
        path = os.path.join(args.out, f"{name}.png")
        if name != "frp_to_frp":
            write_png(path, pixels)
        else:
            path = reference_path
        metrics = compare(reference_path, path)
        metrics["globalCandidate"] = classify(float(metrics["globalMeanAbsDiff"]))
        metrics["productCandidate"] = classify(float(metrics["productMeanAbsDiff"]))
        metrics["logoCandidate"] = classify(float(metrics["logoMeanAbsDiff"]))
        results["cases"][name] = metrics  # type: ignore[index]
    with open(os.path.join(args.out, "results.json"), "w", encoding="utf-8") as handle:
        json.dump(results, handle, ensure_ascii=False, indent=2)
    print(json.dumps(results, ensure_ascii=False))


if __name__ == "__main__":
    main()
