#!/usr/bin/env python3
"""Make the smaller copies of photos that the pages list in srcset.

    python3 scripts/resize_images.py            after adding or replacing a photo
    python3 scripts/resize_images.py --check    report missing or outdated copies

The pages decide which copies exist. A copy is named after its photo and its
width: images/team/wacv_0-525.webp is wacv_0.jpg at 525 pixels.
"""
import re
import sys
from pathlib import Path
from typing import Dict, List, Tuple

from PIL import Image, ImageChops, ImageOps, ImageStat

ROOT = Path(__file__).resolve().parents[1]
COPY = re.compile(r"-(\d+)\.webp$")


def listed_copies(root: Path = ROOT) -> Dict[Path, Tuple[Path, int]]:
    """Every copy in a srcset, with its original (the largest file of that tag) and width."""
    copies: Dict[Path, Tuple[Path, int]] = {}
    for page in sorted([*root.glob("*.html"), *root.glob("team_members_subpage/*.html")]):
        for tag in re.findall(r"<(?:img|source)\b[^>]*>", page.read_text(encoding="utf-8")):
            listed = re.search(r'srcset="([^"]+)"', tag)
            source = re.search(r'\bsrc="([^"]+)"', tag)
            if not listed:
                continue
            files = [entry.split() for entry in listed.group(1).split(",")]
            originals = [(int(width[:-1]), name) for name, width in files if not COPY.search(name)]
            original = max(originals)[1] if originals else source and source.group(1)
            for name, width in files:
                match = COPY.search(name)
                if not match:
                    continue
                if not original or match.group(1) != width[:-1]:
                    raise SystemExit(f"{page.name}: {name} needs a photo in src and its width in the name")
                copies[(page.parent / name).resolve()] = ((page.parent / original).resolve(), int(width[:-1]))
    return copies


def resized(original: Path, width: int) -> Image.Image:
    with Image.open(original) as image:
        profile = image.info.get("icc_profile")
        photo = ImageOps.exif_transpose(image).convert("RGB")
    if width > photo.width:
        raise SystemExit(f"{original.name} is only {photo.width} pixels wide, not {width}")
    photo = photo.resize((width, round(photo.height * width / photo.width)), Image.LANCZOS)
    photo.info = {"icc_profile": profile} if profile else {}
    return photo


def outdated(copy: Path, original: Path, width: int) -> bool:
    """Whether a copy is missing or shows something else than its photo does now."""
    if not copy.exists():
        return True
    expected = resized(original, width)
    with Image.open(copy) as image:
        if image.size != expected.size:
            return True
        difference = ImageChops.difference(image.convert("RGB").resize((48, 48)), expected.resize((48, 48)))
    return max(ImageStat.Stat(difference).mean) > 3


def main(arguments: List[str]) -> int:
    problems = 0
    for copy, (original, width) in listed_copies().items():
        name = copy.relative_to(ROOT)
        if "--check" in arguments:
            if outdated(copy, original, width):
                problems += 1
                print(f"{name} does not match {original.name}. Run scripts/resize_images.py.")
            continue
        photo = resized(original, width)
        photo.save(copy, "WEBP", quality=80, method=6, icc_profile=photo.info.get("icc_profile"))
        print(f"{name}: {copy.stat().st_size // 1024} KB (from {original.stat().st_size // 1024} KB)")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
