#!/usr/bin/env python3
"""Bounded, resumable asset processing inside an existing LION task.

No external network. The optional HTML adapter requires a separate explicit
loopback test session. A catalog file cannot select a host or enable uploading.
Output is a private task directory, never shared by different jobs.
"""
from __future__ import annotations

import argparse
import base64
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from contextlib import contextmanager
import hashlib
from html import escape
from html.parser import HTMLParser
import http.client
import io
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import sys
import threading
import time
from typing import Any

from PIL import Image, ImageStat

try:
    import psutil
except ImportError:
    psutil = None

MAX_BYTES = 32 * 1024 * 1024
MAX_PIXELS = 32_000_000
MAX_ITEMS = 5000
FORMATS = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp"}
EXT = {".jpeg", ".jpg", ".png", ".webp"}
SKU = re.compile(r"[\w][\w .-]{0,79}")
DIGEST = re.compile(r"[0-9a-f]{64}")
IMAGE = re.compile(r"/media/[A-Za-z0-9_-]{1,64}\.(?:png|jpg|jpeg|webp)")


class Stop(Exception):
    pass


def encoded(data: Any) -> bytes:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf8")


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write(path: Path, data: bytes):
    tmp = path.with_name("." + path.name + "." + secrets.token_hex(6))
    try:
        with tmp.open("xb") as f:
            f.write(data)
            f.flush()
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def jsonfile(path: Path, limit=12_000_000):
    if path.is_symlink() or path.stat().st_size > limit:
        raise ValueError("bad-manifest")
    return json.loads(path.read_text(encoding="utf-8-sig"))


@contextmanager
def exclusive(out: Path):
    # Process death releases the OS lock. No persistent second job queue.
    with (out / "catalog.lock").open("a+b") as guard:
        guard.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(guard.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(guard.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise ValueError("task-busy") from None
        yield


def local_path(root: Path, raw: str) -> Path:
    if (not isinstance(raw, str) or not raw or len(raw) > 1024
            or raw.startswith(("/", "\\")) or ":" in raw or "\0" in raw):
        raise ValueError("invalid-source")
    parts = raw.replace("\\", "/").split("/")
    if any(piece in ("", ".", "..") for piece in parts):
        raise ValueError("invalid-source")
    cur = root
    for part in parts:
        cur = cur / part
        if cur.is_symlink() or getattr(cur, "is_junction", lambda: False)():
            raise ValueError("link-not-allowed")
    if cur.suffix.lower() not in EXT or not cur.resolve().is_relative_to(root):
        raise ValueError("invalid-source")
    return cur


def clean(x, limit=180):
    if not isinstance(x, str):
        return ""
    return " ".join(x.split())[:limit]


def record(item, n, *, site=False):
    if not isinstance(item, dict):
        raise ValueError("invalid-item")
    raw = item.get("path")
    if not isinstance(raw, str):
        raise ValueError("invalid-source")
    rel = raw.replace("\\", "/")
    file = Path(rel)
    role = item.get("role")
    if role not in ("main", "detail"):
        role = "main" if re.search(r"主图|封面|(?:^|[-_ ])(?:cover|main|hero|front)(?:$|[-_ ])", file.stem, re.I) else "detail"
    sku = item.get("sku")
    source = "provided"
    if not sku:
        source = "folder" if len(file.parts) > 1 else "filename"
        sku = file.parent.name if source == "folder" else re.split(
            r"(?:[-_ ](?:detail|main|hero|front|cover|主图|详情|细节)(?:$|[-_ ]))",
            file.stem, flags=re.I)[0]
    if not isinstance(sku, str) or not SKU.fullmatch(sku) or sku != sku.strip():
        if source == "provided":
            raise ValueError("invalid-sku")
        sku, source = f"REVIEW-{n+1:04d}", "unresolved"
    category = clean(item.get("category"), 70) or (file.parent.parent.name if len(file.parts) > 2 else "未分类")
    data = dict(index=n, path=rel, sku=sku, title=clean(item.get("title")) or sku,
                role=role, category=category, origin=source)
    if not site:
        for key in ("variant","titleEn","titleZh"):
            value=clean(item.get(key))
            if value:
                data[key]=value
    if site:
        if not IMAGE.fullmatch(rel) or not DIGEST.fullmatch(item.get("sha256", "")) or source != "provided":
            raise ValueError("invalid-page")
        data["expected"] = item["sha256"]
    return data


def local_catalog(src: Path, out: Path):
    if src.is_dir() and (src / "catalog.json").is_file():
        src = src / "catalog.json"
    if src.is_file() and src.suffix.lower() == ".json":
        root = src.parent
        items = jsonfile(src)
        items = items.get("items") if isinstance(items, dict) else items
    elif src.is_dir():
        root, items = src, []
        visited = 0
        for folder, dirs, names in os.walk(src, followlinks=False):
            path = Path(folder)
            visited += len(dirs) + len(names)
            if visited > 50_000:
                raise ValueError("directory-too-large")
            dirs[:] = sorted(d for d in dirs if not d.startswith(".")
                              and not (path / d).is_symlink()
                              and not getattr(path / d, "is_junction", lambda: False)()
                              and (path / d) != out)
            for f in sorted(names):
                if not f.startswith(".") and Path(f).suffix.lower() in EXT:
                    items.append({"path": (path / f).relative_to(root).as_posix()})
    else:
        raise ValueError("manifest-or-folder-required")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        raise ValueError("invalid-count")
    entries = []
    for n, x in enumerate(items):
        row = record(x, n)
        file = local_path(root, row["path"])
        if file.is_relative_to(out):
            raise ValueError("output-in-manifest")
        if file.is_file():
            st = file.stat()
            row["stamp"] = [st.st_size, st.st_mtime_ns]
        entries.append(row)
    return root, entries


class ProductHTML(HTMLParser):
    """A scoped adapter for the test store's product collection pages."""
    def __init__(self):
        super().__init__()
        self.items = []
        self.product = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "article" and a.get("data-sku"):
            self.product = dict(sku=a["data-sku"], category=a.get("data-category"), title=a.get("data-title"))
        if tag == "img" and self.product:
            self.items.append(dict(self.product, path=a.get("src"), role=a.get("data-role"), sha256=a.get("data-sha256")))

    def handle_endtag(self, tag):
        if tag == "article":
            self.product = None


class LocalStore:
    """A fixed-origin preview protocol. No redirects, proxies, credentials or local-file uploads."""
    def __init__(self, port: int, out: Path):
        self.port = port
        self.scope = os.environ.get("LION_PREVIEW_SESSION", "")
        if not 1024 <= port <= 65535 or not re.fullmatch(r"[a-f0-9]{32}", self.scope):
            raise ValueError("local-authorization-required")
        self.out = out
        self.stats = Counter()
        self.lock = threading.Lock()

    def request(self, path, payload=None, *, partial=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=6)
        try:
            headers = {"X-Preview-Session": self.scope, "Connection": "close"}
            offset = partial.stat().st_size if partial and partial.exists() else 0
            if offset:
                headers["Range"] = f"bytes={offset}-"
            if payload is not None:
                headers["Content-Type"] = "application/json"
                headers["Idempotency-Key"] = sha(payload)
            conn.request("POST" if payload is not None else "GET", path, body=payload, headers=headers)
            res = conn.getresponse()
            if res.status in (408, 429, 500, 502, 503, 504):
                raise ConnectionError("store-busy")
            if res.status != 200 and not (res.status == 206 and offset):
                raise ValueError("store-rejected")
            if res.status == 206:
                if not res.getheader("Content-Range", "").startswith(f"bytes {offset}-"):
                    raise ValueError("range-invalid")
                with self.lock:
                    self.stats["rangeResumedBytes"] += offset
            else:
                offset = 0
            length = int(res.getheader("Content-Length", "-1"))
            if not 0 < length <= MAX_BYTES - offset:
                raise ValueError("bad-size")
            if partial:
                with partial.open("ab" if offset else "wb") as f:
                    while data := res.read(64 * 1024):
                        f.write(data)
                if partial.stat().st_size != offset + length:
                    raise ConnectionError("partial-download")
                data = partial.read_bytes()
            else:
                data = res.read(length)
                if len(data) != length:
                    raise ConnectionError("partial-response")
            with self.lock:
                self.stats["post" if payload is not None else "get"] += 1
                self.stats["bytesDownloaded"] += length
                self.stats["bytesUploaded"] += len(payload or b"")
            return data
        finally:
            conn.close()

    def retry(self, path, payload=None, *, partial=None):
        for i in range(3):
            try:
                return self.request(path, payload, partial=partial)
            except (OSError, http.client.HTTPException):
                if i == 2:
                    raise ConnectionError("store-offline") from None
                with self.lock:
                    self.stats["retries"] += 1
                time.sleep(.3 * 2**i)

    def catalog(self, src):
        manifest = jsonfile(src)
        count, pages = manifest["count"], manifest["pages"]
        if not isinstance(count, int) or not 1 <= count <= MAX_ITEMS or pages != math.ceil(count / 100):
            raise ValueError("invalid-page-count")
        items = []
        for n in range(pages):
            parser = ProductHTML()
            parser.feed(self.retry(f"/catalog/{n+1}").decode("utf8"))
            parser.close()
            if not 1 <= len(parser.items) <= 100:
                raise ValueError("invalid-page")
            items.extend(parser.items)
        if len(items) != count:
            raise ValueError("page-count-mismatch")
        return [record(x, n, site=True) for n, x in enumerate(items)]

    def fetch(self, item):
        tmp = self.out / (item["expected"] + "_" + str(item["index"]) + ".part")
        if tmp.is_symlink():
            raise ValueError("invalid-partial")
        raw = self.retry(item["path"], partial=tmp)
        tmp.unlink(missing_ok=True)
        if sha(raw) != item["expected"]:
            raise ValueError("checksum-mismatch")
        return raw

    def submit(self, products):
        for p in products:
            # Only assets whose bytes match the same store's catalog can return to it.
            path = "/drafts/" + sha(encoded(p))
            for im in p["images"]:
                raw = (self.out / im["media"]).read_bytes()
                if sha(raw) != im["sha256"]:
                    raise ValueError("modified-media")
                body = encoded(dict(content=base64.b64encode(raw).decode(), sha256=im["sha256"]))
                receipt = self.retry("/assets/" + im["sha256"], body)
                if json.loads(receipt)["sha256"] != im["sha256"]:
                    raise ValueError("media-rejected")
            self.retry(path, encoded(p))
            if json.loads(self.retry(path)) != p:
                raise ValueError("draft-readback-mismatch")
            self.stats["verifiedDrafts"] += 1


def inspect(raw):
    if not 0 < len(raw) <= MAX_BYTES:
        raise ValueError("bad-size")
    with Image.open(io.BytesIO(raw), formats=list(FORMATS)) as im:
        w, h = im.size
        if w*h > MAX_PIXELS or min(w, h) < 16 or getattr(im, "is_animated", False):
            raise ValueError("unsupported-dimensions")
        fmt = im.format
        im.verify()
    with Image.open(io.BytesIO(raw), formats=[fmt]) as im:
        im.load()
        view = im.convert("L")
        gray = view.resize((9, 8))
        values = list(gray.get_flattened_data() if hasattr(gray, "get_flattened_data") else gray.getdata())
        dhash = sum((values[y*9+x] < values[y*9+x+1]) << (y*8+x) for y in range(8) for x in range(8))
        contrast = ImageStat.Stat(view.resize((48, 48))).stddev[0]
    issues = []
    if min(w, h) < 250:
        issues.append("low-resolution")
    if contrast < 8:
        issues.append("low-contrast")
    return dict(sha256=sha(raw), width=w, height=h, bytes=len(raw), visualHash=f"{dhash:016x}",
                quality=issues, format=FORMATS[fmt])


# Several duplicate inputs may converge on one content-addressed output.
# The task lock covers other processes; stripes serialize repair within this worker.
_media_locks = tuple(threading.Lock() for _ in range(16))


def media_matches(path: Path, digest: str) -> bool:
    if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
        raise ValueError("link-not-allowed")
    if not path.is_file() or path.stat().st_size > MAX_BYTES:
        return False
    with path.open("rb") as stream:
        return sha(stream.read(MAX_BYTES + 1)) == digest


def store_media(out: Path, target: Path, data: bytes, digest: str):
    with _media_locks[int(digest[0], 16)]:
        if media_matches(target, digest):
            return
        if target.exists():
            if not target.is_file():
                raise ValueError("invalid-media")
            quarantine = out / ".quarantine"
            quarantine.mkdir(exist_ok=True)
            if (quarantine.is_symlink() or getattr(quarantine, "is_junction", lambda: False)()
                    or quarantine.resolve() != quarantine):
                raise ValueError("link-not-allowed")
            # Retain original bytes privately. Never serve or upload this file.
            target.rename(quarantine / (digest + "." + secrets.token_hex(12) + ".damaged"))
        write(target, data)


def image_job(root, out, site, item):
    if site:
        raw = site.fetch(item)
    else:
        file = local_path(root, item["path"])
        if not file.is_file() or file.stat().st_size > MAX_BYTES:
            raise ValueError("missing-or-oversize")
        with file.open("rb") as f:
            raw = f.read(MAX_BYTES+1)
    image = inspect(raw)
    image["media"] = "media/" + image["sha256"] + "." + image["format"]
    media = out / image["media"]
    store_media(out, media, raw, image["sha256"])
    return image



def reference_rows(root, src, out):
    """Only the selected local catalog may provide a digest-pinned reference library."""
    path = src / "catalog.json" if src.is_dir() else src
    if not path.is_file():
        return []
    obj = jsonfile(path)
    refs = obj.get("references", []) if isinstance(obj, dict) else []
    if not isinstance(refs, list) or len(refs) > MAX_ITEMS:
        raise ValueError("invalid-reference-count")
    rows = []
    for i, item in enumerate(refs):
        row = record(item, i)
        ref_file = local_path(root, row["path"])
        if (row["origin"] != "provided" or not DIGEST.fullmatch(str(item.get("sha256", "")))
                or ref_file.is_relative_to(out)):
            raise ValueError("invalid-reference")
        row["sha256"] = item["sha256"]
        rows.append(row)
    return rows


def visual_key(raw):
    """Exact displayed RGBA pixels for reuse, small spatial colour vector for suggestions."""
    from PIL import ImageOps
    import numpy as np
    with Image.open(io.BytesIO(raw), formats=list(FORMATS)) as source:
        if (source.width*source.height > MAX_PIXELS or min(source.size) < 16
                or getattr(source, "is_animated", False)):
            raise ValueError("unsupported-dimensions")
        upright = ImageOps.exif_transpose(source)
        rgba = upright.convert("RGBA")
        key = hashlib.sha256(encoded([rgba.size, sha(source.info.get("icc_profile") or b"")]))
        key.update(rgba.tobytes())
        pixels = np.asarray(rgba.resize((16, 16)), dtype=np.float32)
        vector = pixels.reshape(-1) - 127.5
        return key.hexdigest(), vector / max(float(np.linalg.norm(vector)), 1.0)


def match_references(task, root, refs, items):
    """No external service, no shared cache. Never infer identity from proximity alone."""
    import numpy as np
    exact = defaultdict(list)
    vectors = []
    for ref in refs:
        task.gate("draft")
        file = local_path(root, ref["path"])
        if not file.is_file() or file.stat().st_size > MAX_BYTES:
            raise ValueError("reference-missing-or-oversize")
        with file.open("rb") as f:
            raw = f.read(MAX_BYTES+1)
        if len(raw) > MAX_BYTES or sha(raw) != ref["sha256"]:
            raise ValueError("reference-changed")
        key, v = visual_key(raw)
        exact[key].append(ref)
        vectors.append(v)
    matrix = np.stack(vectors)
    cache, counts, unique = {}, Counter(), {}
    taken = {r["sku"] for r in refs+items}
    review_ids = {}
    for item in items:
        task.gate("draft")
        row = task.rows[str(item["index"])]
        if "sha256" not in row:
            continue
        digest = row["sha256"]
        if digest not in cache:
            file = local_path(task.out, row["media"])
            with file.open("rb") as f:
                raw = f.read(MAX_BYTES+1)
            if sha(raw) != digest:
                raise ValueError("media-readback-mismatch")
            key, v = visual_key(raw)
            matches = exact.get(key, [])
            options = {(m["sku"], m["category"], m["title"]) for m in matches}
            evidence = dict(pixelSha256=key, referenceCount=len(matches))
            assigned = None
            if len(options) == 1 and "low-contrast" not in row["quality"]:
                assigned = matches[0]
                evidence.update(method="same-bytes" if assigned["sha256"] == digest else "same-pixels",
                                refSha256=assigned["sha256"], sku=assigned["sku"])
            elif matches:
                evidence["method"] = "ambiguous-or-low-contrast"
            else:
                scores = np.einsum("ij,j->i", matrix, v)
                index = int(np.argmax(scores))
                best = refs[index]
                other = max((float(s) for s, ref in zip(scores, refs)
                             if ref["sku"] != best["sku"]), default=-1.0)
                score = float(scores[index])
                evidence.update(method="unknown", cosine=round(score, 6), margin=round(score-other, 6))
                if score >= .97 and score-other >= .02 and "low-contrast" not in row["quality"]:
                    evidence.update(method="suggest-only", sku=best["sku"], refSha256=best["sha256"])
            cache[digest] = assigned, evidence
        match, facts = cache[digest]
        decision = "review"
        if item["origin"] in ("filename", "unresolved"):
            if match:
                item.update(sku=match["sku"], title=match["title"], category=match["category"],
                            origin="exact-reference")
                decision = "reused"
            else:
                # An anonymous name cannot serve as an internal SKU or silently merge into one.
                if digest not in review_ids:
                    handle = "REVIEW-" + digest[:16]
                    while handle in taken:
                        handle += "X"
                    taken.add(handle)
                    review_ids[digest] = handle
                item.update(origin="unresolved", sku=review_ids[digest], title="商品待核对")
        elif match and match["sku"] != item["sku"]:
            decision = "conflict"
        elif facts["method"] == "ambiguous-or-low-contrast":
            decision = "conflict"
        elif match:
            decision = "corroborated"
        item["referenceCheck"] = dict(facts, decision=decision)
        counts[decision] += 1
        # Never let a repeated hash inflate coverage. A disagreement always needs review.
        if digest in unique and decision != unique[digest]:
            unique[digest] = "conflict"
        else:
            unique[digest] = decision
    return dict(decisionsByImage=dict(Counter(unique.values())), references=len(refs), distinctQueries=len(cache), decisionsByRow=dict(counts),
                method="exact RGBA + profile + size, 16x16 RGBA cosine suggestions only",
                threshold=.97, margin=.02)



def build_products(entries, rows):
    declared = {e["sku"] for e in entries if e.get("origin") == "provided"}
    conflicts = set()
    for e in entries:
        folder = e["path"].replace(chr(92), "/").split("/")[-2:-1]
        if folder and folder[0] in declared and e["sku"] != folder[0]:
            conflicts.update((e["sku"], folder[0]))
    groups = defaultdict(dict)
    owners, candidates = defaultdict(set), defaultdict(list)
    for e in entries:
        r = rows.get(str(e["index"]))
        if not r or "sha256" not in r:
            continue
        sku, digest = e["sku"], r["sha256"]
        if e.get("referenceCheck", {}).get("decision") == "conflict":
            conflicts.add(sku)
        if digest not in groups[sku]:
            groups[sku][digest] = {**r, **e}
            owners[digest].add(sku)
            candidates[r["visualHash"]].append(digest)
    products = []
    for sku, assets in sorted(groups.items()):
        ordered = sorted(assets.values(), key=lambda x: (
            x["role"] != "main", len(x["quality"]), -x["width"]*x["height"], x["index"]))
        main = ordered[0]
        issues = set()
        if main["origin"] not in ("provided", "exact-reference"):
            issues.add("confirm-sku")
        if any(im.get("referenceCheck", {}).get("decision") == "conflict" for im in ordered):
            issues.add("reference-conflict")
        if sku in conflicts or len({(im["category"], im["title"]) for im in ordered}) > 1:
            issues.add("metadata-conflict")
        images = []
        for i, im in enumerate(ordered):
            if len(owners[im["sha256"]]) > 1:
                issues.add("shared-across-skus")
            if len(set(candidates[im["visualHash"]])) > 1:
                issues.add("check-near-duplicate")
            issues.update(im["quality"])
            images.append({k:im[k] for k in ("sha256", "visualHash", "width", "height", "media", "quality")})
            images[-1]["role"] = "main" if i == 0 else "detail"
        if len(images)==1:
            issues.add("missing-detail")
        if len({x["variant"] for x in ordered if x.get("variant")})>1:
            issues.add("variant-conflict")
        category = main["category"]
        title = main["title"] + (" · " + category if category != "未分类" else "")
        description = f"{main['title']}。商品编码 {sku}。共 {len(images)} 张不同图片，主图 {main['width']} × {main['height']}。"
        products.append(dict(sku=sku, title=title, category=category, description=description,
                             images=images, review=sorted(issues), status="draft",
                             titleEn=main.get("titleEn",""), titleZh=main.get("titleZh",""),
                             variant=main.get("variant",""), source=main["path"]))
    return products


def make_html(products, stats):
    cards = []
    labels = {"missing-detail":"待补详情图", "variant-conflict":"变体标注冲突", "reference-conflict":"参考图冲突", "low-resolution":"清晰度待核", "low-contrast":"对比度低", "confirm-sku":"核实编号",
              "metadata-conflict":"资料冲突", "shared-across-skus":"跨商品共图", "check-near-duplicate":"近似图待核"}
    for p in sorted(products, key=lambda p:(p["category"], p["sku"])):
        hero, *detail = p["images"]
        extras = "".join('<a href="'+i["media"]+'">详情图 '+str(j+1)+'</a> ' for j,i in enumerate(detail))
        flags = " · ".join(labels.get(x, x) for x in p["review"])
        if stats.get("reference_summary"):
            matching = stats["reference_details"][p["sku"]]
            if any(f["decision"]=="reused" for f in matching):
                flags = " · ".join(filter(None, (flags, "由同图参考档案匹配")))
            for f in matching:
                if f["method"] == "suggest-only" and f["decision"] == "review":
                    flags = " · ".join(filter(None, (flags, "外观相似，待核对 " + f["sku"])))
                    break
        cards.append(f"""<article><a href="{hero['media']}"><img loading="lazy" alt="{escape(p['title'])}" src="{hero['media']}"></a>
        <div><small>{escape(p['category'])}　/　{escape(p['sku'])}</small><h2 contenteditable="plaintext-only">{escape(p.get('titleZh') or p['title'])}</h2>
        <p contenteditable="plaintext-only">{escape(p['description'])}</p>
        <p lang="en" contenteditable="plaintext-only">{escape(p.get("titleEn") or p['title'])} · SKU {escape(p['sku'])} · {len(p['images'])} image(s)</p>
        <small>变体　{escape(p.get("variant") or "待确认")}<br>来源　{escape(p.get("source",""))}</small><br>{extras}<b>{escape(flags)}</b></div></article>""")
    return ("""<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>LION OS  ·  商品草稿</title><style>
    *{box-sizing:border-box}body{background:#101519;color:#edf2f3;max-width:1480px;margin:auto;padding:4vw;font:16px/1.6 system-ui,'Microsoft YaHei',sans-serif}
    h1{font-size:clamp(28px,5vw,50px);margin:10px 0}small,a{color:#88d2cb}small{letter-spacing:1.3px}
    main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,255px),1fr));gap:22px}
    article{background:#192128;border-radius:14px;overflow:hidden;overflow-wrap:anywhere}article div{padding:18px}
    img{width:100%;height:264px;object-fit:contain;display:block;padding:18px;background:#e8e6e2}h2{font-size:18px;margin:7px 0}
    p{color:#a6bac2;font-size:14px}b{display:block;color:#f5bd8d;font:14px system-ui}header{margin-bottom:30px}</style>
    <header><small>L I O N　 /　 本地预览　 ·　 未发布</small><h1>商品草稿</h1><p>点击标题或文案可试改。页面改字仅供预览，持久修改请在项目中保存。英文名缺失时沿用原名。</p>"""
            + f"{len(products)} 件商品　·　{stats['total']} 个图片条目　·　{stats['duplicates']} 个重复　·　{stats['failed']} 个失败"
            + ("<p>只有同一画面的唯一参考可补入编号。外观相似仅作建议。发布前请核对商品、图片与授权。</p></header><main>"
               if stats.get("reference_summary") else "<p>按来源元数据和文件目录整理，主图依标签或尺寸择优。请核对商品、图片与授权后再使用。</p></header><main>")
            + "".join(cards) + "</main></html>").encode("utf8")


class Batch:
    def __init__(self, src, out, workers, port):
        self.src, self.out = src, out
        self.start, self.cpu = time.perf_counter(), time.process_time()
        self.requested = max(1, min(workers, 12))
        self.cap = min(self.requested, max(1, os.cpu_count() or 1))
        self.site = LocalStore(port, out) if port else None
        if self.site:
            self.cap = min(4, self.cap)
        self.workers = min(2, self.cap)
        self.peak, self.peak_rss, self.total, self.verified, self.reused = 0, 0, 0, 0, 0
        self.rows, self.active, self.seen = {}, {}, set()
        self.failed = self.duplicates = self.ok = 0
        self.draft_ok = self.canceled = False
        self.last, self.stage = -1, ""
        self.adjustments = []
        self.trace = out / "checkpoint.json"
        self.fingerprint = None
        self.proc = psutil.Process() if psutil else None

    def emit(self, stage, force=False, **extra):
        t = time.perf_counter()
        if not force and self.stage == stage and t-self.last < .16:
            return
        self.last, self.stage = t, stage
        if self.proc:
            self.peak_rss = max(self.peak_rss, self.proc.memory_info().rss)
        row = dict(stage=stage,done=len(self.rows),total=self.total,workers=self.workers,
                   active=list(self.active.values()),failed=self.failed,duplicates=self.duplicates,
                   ok=self.ok,elapsedMs=round((t-self.start)*1000),verified=self.verified, **extra)
        print(encoded(row).decode("utf8"), flush=True)

    def control(self):
        p = self.out / "control.txt"
        if not p.is_file():
            return "run"
        return p.read_text(encoding="utf-8-sig")[:16].strip()

    def checkpoint(self):
        if self.fingerprint:
            write(self.trace, encoded(dict(fingerprint=self.fingerprint,rows=self.rows)))

    def gate(self, stage):
        paused = False
        while True:
            cmd = self.control()
            if cmd == "cancel":
                self.checkpoint()
                raise Stop()
            if cmd != "pause":
                if paused:
                    self.emit(stage, True)
                return
            if not paused:
                self.checkpoint()
                paused = True
            self.emit("paused")
            time.sleep(.2)

    def save(self, idx, row):
        self.rows[str(idx)] = row
        digest = row.get("sha256")
        if not digest:
            self.failed += 1
        else:
            self.ok += 1
            self.duplicates += int(digest in self.seen)
            self.seen.add(digest)

    def resume(self, items, refs=None):
        self.total = len(items)
        self.fingerprint = sha(encoded([3, items, refs] if refs else [2, bool(self.site), items]))
        if not self.trace.is_file():
            return
        last = jsonfile(self.trace)
        if last.get("fingerprint") != self.fingerprint:
            raise ValueError("source-changed-use-new-output")
        valid = set()
        for key, row in last["rows"].items():
            digest = row.get("sha256", "")
            if not DIGEST.fullmatch(digest) or not key.isdigit() or int(key) >= self.total:
                continue
            if row.get("format") not in FORMATS.values():
                continue
            path = f"media/{digest}.{row['format']}"
            media = self.out / path
            if row.get("media") != path or media.is_symlink() or not media.is_file():
                continue
            if self.site and digest != items[int(key)]["expected"]:
                continue
            if digest not in valid:
                if not media_matches(media, digest):
                    continue
                valid.add(digest)
            self.reused += 1
            self.save(key,row)

    def process(self, root, items):
        pending = [item for item in items if str(item["index"]) not in self.rows]
        # Every group is a bounded chunk of one parent task. Scheduling,
        # permissions, charging, and the authoritative task ID stay in LION.
        self.emit("process", True)
        batch_size = min(100, max(1, math.ceil(len(items) / (self.cap*2))))
        cursor, jobs, buckets = 0, {}, {}
        self.workers = min(self.workers, max(1, len(pending)))
        completed, pass_start = 0, time.monotonic()
        with ThreadPoolExecutor(max_workers=self.cap, thread_name_prefix="catalog") as pool:
            while cursor < len(pending) or jobs or buckets:
                cmd = self.control()
                if cmd in ("pause","cancel") and not jobs:
                    self.active.clear()
                    self.gate("process")
                    continue
                if cmd not in ("pause","cancel"):
                    for i in range(self.workers):
                        if i not in buckets and cursor < len(pending):
                            end = min(len(pending), cursor+batch_size)
                            buckets[i] = dict(start=cursor, next=cursor, end=end)
                            cursor=end
                    for i, bucket in buckets.items():
                        if i in jobs.values() or len(jobs) >= self.workers:
                            continue
                        j = bucket["next"]
                        item = pending[j]
                        self.active[i] = dict(id="batch-"+str(bucket["start"]//batch_size+1),
                                              done=j-bucket["start"],total=bucket["end"]-bucket["start"],
                                              stage="process",item=item["index"]+1)
                        jobs[pool.submit(image_job,root,self.out,self.site,item)]=i
                self.peak=max(self.peak,len(jobs))
                self.emit("process")
                ready,_=wait(jobs, timeout=.1,return_when=FIRST_COMPLETED)
                for fut in ready:
                    i=jobs.pop(fut)
                    slot=buckets[i]
                    j=slot["next"]
                    try:
                        result=fut.result()
                    except ConnectionError:
                        self.checkpoint()
                        raise
                    except Exception as exc:
                        code=str(exc) if isinstance(exc, ValueError) and re.fullmatch("[a-z-]+",str(exc)) else "image-unreadable"
                        result=dict(error=code)
                    self.save(pending[j]["index"],result)
                    slot["next"]+=1
                    completed+=1
                    self.active.pop(i,None)
                    if slot["next"]==slot["end"]:
                        del buckets[i]
                    if completed % 100 == 0:
                        self.checkpoint()
                    if completed % 24 == 0:
                        old=self.workers
                        now=time.monotonic()
                        memory_tight=psutil and psutil.virtual_memory().available < 800*1024*1024
                        pressured=bool(memory_tight or (now-pass_start)>12)
                        self.workers=max(1,old//2) if pressured else min(self.cap,old+1)
                        if old!=self.workers:
                            self.adjustments.append(dict(done=completed,workers=self.workers,
                                                         reason="backpressure" if pressured else "healthy-window"))
                        pass_start=now
        self.checkpoint()

    def run(self):
        self.emit("scan",True)
        self.gate("scan")
        root, items = (None,self.site.catalog(self.src)) if self.site else local_catalog(self.src,self.out)
        refs = reference_rows(root, self.src, self.out) if not self.site else []
        self.resume(items, refs)
        self.process(root,items)
        self.gate("draft")
        self.emit("draft",True)
        if refs:
            self.reference_summary = match_references(self,root,refs,items)
            self.reference_details = defaultdict(list)
            for item in items:
                if "referenceCheck" in item:
                    self.reference_details[item["sku"]].append(item["referenceCheck"])
        products=build_products(items,self.rows)
        # Only local corrections supplied by Works. Never import approvals from the input folder.
        edits = self.out / "reviewed-titles.json"
        if not self.site and edits.is_file():
            corrections = jsonfile(edits, 16000000)
            for product in products:
                key = product["images"][0]["sha256"] + "/" + product["sku"]
                row = corrections.get(key)
                if row and all(clean(row.get(k)) for k in ("titleZh","titleEn")):
                    product.update(titleZh=clean(row["titleZh"]),titleEn=clean(row["titleEn"]),
                                   correction=row["id"])
        detail = [{**e,**self.rows[str(e["index"])]} for e in items]
        write(self.out/"items.json",encoded(detail))
        write(self.out/"products.json",encoded(products))
        variants=[{k:p[k] for k in ("sku","variant","source","title","titleZh","titleEn","review")} for p in products]
        write(self.out/"variants.json",encoded(variants))
        if jsonfile(self.out/"variants.json",40_000_000)!=variants:
            raise ValueError("catalog-readback-mismatch")
        write(self.out/"index.html",make_html(products,vars(self)))
        self.gate("verify")
        self.emit("verify",True)
        if jsonfile(self.out/"products.json",40_000_000)!=products:
            raise ValueError("catalog-readback-mismatch")
        seen=set()
        for product in products:
            self.gate("verify")
            for im in product["images"]:
                if im["sha256"] not in seen:
                    if not media_matches(self.out/im["media"], im["sha256"]):
                        raise ValueError("media-readback-mismatch")
                    seen.add(im["sha256"])
            if self.site:
                self.site.submit([product])
            self.verified+=1
            self.emit("verify")
        self.gate("verify")
        elapsed=time.perf_counter()-self.start
        stats=dict(stage="done",done=len(self.rows),total=self.total,ok=self.ok,failed=self.failed,duplicates=self.duplicates,
                   workers=self.workers,peakWorkers=self.peak,reused=self.reused,products=len(products),
                   verified=self.verified,uniqueImages=len(seen),elapsedMs=round(elapsed*1000),
                   review=sum(bool(p["review"]) for p in products),categoryCount=len({p["category"]for p in products}),
                   workerPeakRssBytes=self.peak_rss or None,processCpuSeconds=round(time.process_time()-self.cpu,4),
                   requestedWorkers=self.requested,capacity=self.cap,adjustments=self.adjustments,
                   sourceFingerprint=self.fingerprint,sourceMode="loopback-html" if self.site else "local",
                   network=dict(self.site.stats) if self.site else {},livePublish=False,modelCalls=0,
                   assignment="provided metadata or inferred folder labels, no semantic AI inference",
                   gallery="index.html",manifest="products.json",errors=[{"index":i["index"],"error":i["error"]}for i in detail if "error" in i])
        extra = {}
        if refs:
            stats.update(referenceCheck=self.reference_summary,
                         assignment="source labels and exact local reference reuse. No semantic model.")
            extra["referenceCheck"] = self.reference_summary
        write(self.out/"result.json",encoded(stats))
        self.emit("done",True,products=len(products),uniqueImages=len(seen),review=stats["review"],reused=self.reused,
                  gallery="index.html",manifest="products.json",peakWorkers=self.peak,**extra)
        return 2 if self.failed else 0


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--input",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--workers",type=int,default=6)
    parser.add_argument("--site-port",type=int,help="Authorized loopback store session, never read from a manifest")
    args=parser.parse_args()
    task=None
    try:
        if any(not x.is_absolute() or str(x).startswith(("//","\\\\")) for x in (args.input,args.output)):
            raise ValueError("absolute-local-path-required")
        if args.input.is_symlink() or args.output.is_symlink():
            raise ValueError("link-not-allowed")
        src=args.input.resolve(strict=True)
        out=args.output.resolve()
        if src==out or src.is_relative_to(out):
            raise ValueError("source-output-overlap")
        out.mkdir(parents=True,exist_ok=True)
        if any(p.is_symlink() or getattr(p,"is_junction",lambda:False)() for p in out.iterdir()):
            raise ValueError("link-not-allowed")
        (out/"media").mkdir(exist_ok=True)
        with exclusive(out):
            task=Batch(src,out,args.workers,args.site_port)
            return task.run()
    except (Exception,KeyboardInterrupt) as e:
        code=str(e) if isinstance(e,(ValueError,ConnectionError)) and re.fullmatch(r"[a-z-]+",str(e)) else "batch-error"
        if isinstance(e,(Stop,KeyboardInterrupt)):
            code="canceled"
        if task:
            task.emit("error",True,error=code)
        else:
            print(json.dumps(dict(stage="error",error=code,active=[],workers=0,done=0,total=0,ok=0,failed=0,duplicates=0)),flush=True)
        return 3 if code=="canceled" else 1


if __name__=="__main__":
    sys.stdout.reconfigure(encoding="utf8")
    sys.exit(main())

