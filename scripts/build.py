#!/usr/bin/env python3
"""
LG-Note Build Script (zero external dependencies, Python 3 stdlib only)

Produces:
  1. dist/lgwan-memo-standalone.html  -- Single self-contained offline HTML for LGWAN PCs
  2. dist/web/                        -- Static PWA bundle for Internet PCs & smartphones
"""

import os
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
WEB_DIST = DIST / "web"
STANDALONE_OUT = DIST / "lgwan-memo-standalone.html"
VERSION_FILE = ROOT / "VERSION"


def read_version() -> str:
    if VERSION_FILE.exists():
        return VERSION_FILE.read_text(encoding="utf-8").strip() or "0.0.0"
    return "0.0.0"


def sync_app_version_in_utils(version: str):
    utils_path = ROOT / "src" / "js" / "utils.js"
    text = utils_path.read_text(encoding="utf-8")
    updated = re.sub(
        r"LGMemo\.APP_VERSION\s*=\s*'[^']*';",
        f"LGMemo.APP_VERSION = '{version}';",
        text,
        count=1,
    )
    if updated != text:
        utils_path.write_text(updated, encoding="utf-8")

SCRIPT_TAG_RE = re.compile(r'<script\s+src="([^"]+)"></script>')
CSS_LINK_RE = re.compile(r'<link\s+rel="stylesheet"\s+href="([^"]+)"\s*/?>')
MANIFEST_LINK_RE = re.compile(r'\s*<link\s+rel="manifest"\s+href="[^"]+"\s*/?>')


def escape_inline_script(js_text: str) -> str:
    """Prevent literal </script> inside bundled libraries from closing the HTML script tag."""
    return re.sub(r"</script", r"<\/script", js_text, flags=re.IGNORECASE)


def build_standalone():
    html = (ROOT / "index.html").read_text(encoding="utf-8")

    # Remove PWA manifest link (not needed / causes console warning on file://)
    html = MANIFEST_LINK_RE.sub("", html)

    # Inline CSS stylesheets
    def inline_css(match):
        rel_path = match.group(1)
        css_path = ROOT / rel_path
        css_content = css_path.read_text(encoding="utf-8")
        return f"<style>\n{css_content}\n</style>"

    html = CSS_LINK_RE.sub(inline_css, html)

    # Inline all JS files (vendor + app modules) in exact declaration order
    def inline_js(match):
        rel_path = match.group(1)
        js_path = ROOT / rel_path
        js_content = escape_inline_script(js_path.read_text(encoding="utf-8"))
        return f"<!-- Bundled: {rel_path} -->\n<script>\n{js_content}\n</script>"

    html = SCRIPT_TAG_RE.sub(inline_js, html)

    DIST.mkdir(parents=True, exist_ok=True)
    STANDALONE_OUT.write_text(html, encoding="utf-8")

    # Verify zero external <script src> or <link rel="stylesheet"> remain
    remaining_scripts = SCRIPT_TAG_RE.findall(html)
    remaining_css = CSS_LINK_RE.findall(html)
    if remaining_scripts or remaining_css:
        raise RuntimeError(f"External assets remained in standalone build: {remaining_scripts}, {remaining_css}")

    size_mb = STANDALONE_OUT.stat().st_size / (1024 * 1024)
    print(f"[OK] Built standalone LGWAN HTML: {STANDALONE_OUT} ({size_mb:.2f} MB)")


def build_web():
    if WEB_DIST.exists():
        shutil.rmtree(WEB_DIST)
    WEB_DIST.mkdir(parents=True, exist_ok=True)

    for fname in ("index.html", "manifest.json", "sw.js"):
        shutil.copy2(ROOT / fname, WEB_DIST / fname)

    shutil.copytree(ROOT / "src", WEB_DIST / "src")
    shutil.copytree(ROOT / "vendor", WEB_DIST / "vendor")
    print(f"[OK] Built static PWA web bundle: {WEB_DIST}")


def main():
    version = read_version()
    sync_app_version_in_utils(version)
    print(f"Building LG-Note v{version} ...")
    build_standalone()
    build_web()


if __name__ == "__main__":
    main()
