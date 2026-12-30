#!/usr/bin/env python3
"""Small dependency-free full-frame PNG comparator for public QA.

This utility deliberately reports only a full-frame RGBA meanAbsDiff. It is a
broad render-corruption signal, not an independent brand or product-truth
decision. Use ``loop32_brand_fidelity.py`` for product/logo/component ROIs.
"""
import json
import struct
import sys
import zlib


def read_png(path):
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


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: loop32_reality_delta.py reference.png output.png")
    rw, rh, ref = read_png(sys.argv[1])
    ow, oh, out = read_png(sys.argv[2])
    if (rw, rh) != (ow, oh) or len(ref) != len(out):
        print(json.dumps({"ok": False, "error": "image dimensions differ"}))
        return
    diff = sum(abs(a - b) for a, b in zip(ref, out)) / len(ref)
    candidate = "REAL_TRACE" if diff < 1 else ("PRODUCT_VARIATION" if diff < 12 else "AI_REALITY_DEVIATION")
    print(json.dumps({"ok": True, "meanAbsDiff": round(diff, 6), "candidate": candidate}))


if __name__ == "__main__":
    main()
