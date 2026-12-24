"""Turn a paper into a publication thumbnail.

Figures are found by their captions and rendered again from the PDF, so every
panel, label and vector drawing is kept. Papers without a usable figure get a
quiet contour-line card that is different for each paper.

Use it for one paper, with its PDF or with a picture of a figure:
    python3 scripts/paper_figures.py paper.pdf images/publications/thumbnails/ID.webp
"""
from __future__ import annotations

import collections
import hashlib
import os
import re
import sys
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

import pymupdf
from PIL import Image, ImageChops

pymupdf.TOOLS.mupdf_display_errors(False)
pymupdf.TOOLS.mupdf_display_warnings(False)

# Every thumbnail has the same 3:2 shape as its frame on the site.
THUMBNAIL_SIZE = (960, 640)
MAX_PAGES = 12
CAPTION = re.compile(
    r"^\s*(?:(?:Extended Data|Supplementary|Supp\.?)\s+)?(?:Fig(?:ure)?\.?|Abb(?:ildung)?\.?)\s*(S?\d+|[IVX]+)\s*([.:|–—-])?",
    re.I,
)
OVERVIEW = re.compile(
    r"\b(overview|pipeline|framework|architecture|workflow|schematic|illustration|proposed|our method|approach|concept)\b", re.I
)

Rect = pymupdf.Rect
# (area, text, font size, starts bold)
Line = Tuple[Any, str, float, bool]


def text_blocks(page: Any) -> List[Tuple[Any, List[Line]]]:
    blocks = []
    for block in page.get_text("dict", flags=pymupdf.TEXT_PRESERVE_WHITESPACE)["blocks"]:
        lines = []
        for line in block.get("lines", []):
            text = "".join(span["text"] for span in line["spans"])
            if text.strip():
                first = line["spans"][0]
                bold = "bold" in first["font"].lower() or bool(first["flags"] & 16)
                lines.append((Rect(line["bbox"]), text, max(span["size"] for span in line["spans"]), bold))
        if lines:
            blocks.append((Rect(block["bbox"]), lines))
    return blocks


def body_size(blocks: Iterable[Tuple[Any, List[Line]]]) -> float:
    """The font size of most of the text."""
    sizes: collections.Counter = collections.Counter()
    for _, lines in blocks:
        for _, text, size, _ in lines:
            sizes[round(size * 2) / 2] += len(text)
    return sizes.most_common(1)[0][0] if sizes else 10


def words(text: str) -> List[str]:
    # NFKD also splits ligatures: many PDFs print "SRflow" with a single "fl" glyph.
    return re.findall(r"[a-z0-9]+", unicodedata.normalize("NFKD", text).lower())


def title_match(title: List[str], text: List[str]) -> float:
    """The largest share of the title's words that stand together and in order."""
    best, wanted = 0.0, set(title)
    for start in range(max(1, len(text) - len(title) + 1)):
        window = text[start:start + len(title) + 2]
        if len(wanted.intersection(window)) > best * len(wanted):
            blocks = SequenceMatcher(None, title, window, autojunk=False).get_matching_blocks()
            best = max(best, sum(block.size for block in blocks) / len(title))
    return best


def is_paper(doc: Any, title: str) -> bool:
    """Whether the title stands at the top of a page or in large type.

    Search results can return another paper, and papers cite each other, so
    finding the title's words somewhere in the text proves nothing.
    """
    wanted = words(title)
    pages = [text_blocks(doc[i]) for i in range(min(3, len(doc)))]
    body = body_size(block for blocks in pages for block in blocks)
    for blocks in pages:
        lines = [line for _, lines in blocks for line in lines]
        large = "\n".join(text for _, text, size, _ in lines if size >= body + 1)
        top = "\n".join(text for _, text, _, _ in lines)[:1200]
        for text in (large, top):
            # Long words may be split at the end of a line.
            for version in (text, re.sub(r"-\s*\n\s*", "", text)):
                if wanted and title_match(wanted, words(version)) >= 0.75:
                    return True
    return False


def drawn_areas(page: Any, step: int = 4) -> List[Any]:
    """Group images and vector paths that lie close together, on a coarse grid so heavy pages stay fast."""
    width, height = page.rect.width, page.rect.height
    cells = set()
    for kind, box in page.get_bboxlog():
        area = Rect(box) & page.rect
        rule = area.height < 1.2 and area.width > 60
        backdrop = area.get_area() > 0.85 * width * height or (area.width > 0.95 * width and area.height > 0.5 * height)
        if "text" in kind or area.is_empty or rule or backdrop:
            continue
        cells.update(
            (x, y)
            for x in range(int(area.x0 / step), int(area.x1 / step) + 1)
            for y in range(int(area.y0 / step), int(area.y1 / step) + 1)
        )
    areas = []
    while cells:
        stack = [cells.pop()]
        x0, y0 = x1, y1 = stack[0]
        while stack:
            x, y = stack.pop()
            x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)
            for near in [(x + i, y + j) for i in range(-2, 3) for j in range(-2, 3)]:
                if near in cells:
                    cells.remove(near)
                    stack.append(near)
        if x1 - x0 > 3 and y1 - y0 > 3:
            areas.append(Rect(x0 * step, y0 * step, (x1 + 1) * step, (y1 + 1) * step) & page.rect)
    return areas


def content_box(image: Any) -> Optional[Tuple[int, int, int, int]]:
    """The area that differs from the background."""
    gray = image.convert("L")
    counts = gray.histogram()
    background = 255 if sum(counts[251:]) > 0.15 * sum(counts) else counts.index(max(counts))
    return ImageChops.difference(gray, Image.new("L", gray.size, background)).point(lambda v: 255 if v > 10 else 0).getbbox()


def trimmed(page: Any, area: Any, dpi: int = 60) -> Optional[Any]:
    pixels = page.get_pixmap(clip=area, dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
    box = content_box(Image.frombytes("RGB", (pixels.width, pixels.height), pixels.samples))
    if not box:
        return None
    k = 72 / dpi
    return Rect(area.x0 + box[0] * k - 1.5, area.y0 + box[1] * k - 1.5, area.x0 + box[2] * k + 1.5, area.y0 + box[3] * k + 1.5) & area


def with_labels(area: Any, drawn: List[Any], blocks: List[Tuple[Any, List[Line]]]) -> Optional[Any]:
    """The drawings inside an area and the labels next to them. Separate text, tables and rules stay out."""
    parts = [g & area for g in drawn if (g & area).get_area() > 0.5 * g.get_area()]
    if not any(g.width > 40 and g.height > 30 for g in parts):
        # Some files put one large invisible box behind the whole page.
        parts = [g & area for g in drawn if (g & area).width > 40 and (g & area).height > 30]
        if not parts:
            return None
    figure = Rect(parts[0])
    for g in parts:
        figure |= g
    labels = [block for block, _ in blocks if block.y0 >= area.y0 - 1 and block.y1 <= area.y1 + 1 and block.intersects(area)]
    near = True
    while near:
        near = [block for block in labels if block.intersects(figure + (-16, -16, 16, 16))]
        for block in near:
            figure |= block
            labels.remove(block)
    return figure & area


def running_heads(pages: List[Tuple[Any, List[Tuple[Any, List[Line]]]]]) -> List[float]:
    """Heights of the short text at the top of several pages: page numbers, author names, journal titles."""
    tops = []
    for page, blocks in pages:
        if not blocks:
            continue
        area, lines = min(blocks, key=lambda block: block[0].y1)
        if area.y1 < 0.14 * page.rect.height and len(lines) <= 4 and sum(len(line[1]) for line in lines) < 200:
            tops.append(area.y1)
    return [top for top in tops if sum(abs(top - other) < 2.5 for other in tops) >= max(2, len(pages) / 2 - 1)]


def captions(blocks: List[Tuple[Any, List[Line]]], body: float) -> List[Tuple[Any, str]]:
    found = []
    for _, lines in blocks:
        for index, (_, text, size, bold) in enumerate(lines):
            match = CAPTION.match(text)
            if not match:
                continue
            # "Figure 2 shows ..." inside a paragraph is not a caption.
            mark = bool(match[2])
            if not mark and (index or not (bold or size < body - 0.4)):
                continue
            area = Rect(lines[index][0])
            for line in lines[index:]:
                area |= line[0]
            found.append((area, re.sub(r"\s+", " ", " ".join(line[1] for line in lines[index:])).strip()[:300]))
            break
    return found


def find_figures(doc: Any, max_pages: int = MAX_PAGES) -> List[Dict[str, Any]]:
    """Every captioned figure as {"page", "area", "caption"}, in reading order."""
    pages = [(doc[i], text_blocks(doc[i])) for i in range(min(len(doc), max_pages))]
    body = body_size(block for _, blocks in pages for block in blocks)
    heads = running_heads(pages)
    figures = []
    for page, blocks in pages:
        width, height = page.rect.width, page.rect.height
        found = captions(blocks, body)
        if not found:
            continue
        drawn = drawn_areas(page)
        panels = [area for area in drawn if area.height > 40 and area.width > 40]

        def inside(area: Any) -> bool:
            return any((area & panel).get_area() > 0.7 * max(1, area.get_area()) for panel in panels)

        # Text that a figure cannot reach across: captions, paragraphs, headings and page headers.
        limits = [area for area, _ in found]
        for area, lines in blocks:
            letters = sum(len(line[1]) for line in lines)
            size = max(line[2] for line in lines)
            paragraph = letters > 90 and area.width > 0.28 * width and abs(size - body) < 1.6 and letters / len(lines) > 28
            heading = lines[0][3] and size >= body + 0.8 and letters < 120 and area.width < 0.8 * width
            number = area.y1 < 0.08 * height and "".join(line[1] for line in lines).strip().isdigit()
            head = letters < 200 and len(lines) <= 4 and any(abs(area.y1 - top) < 2.5 for top in heads)
            if area.y1 < 0.055 * height or number or head or ((paragraph or heading) and not inside(area)):
                limits.append(area)
        narrow = sum(area.width < 0.5 * width and len(lines) > 4 for area, lines in blocks)
        two_columns = narrow > sum(area.width > 0.6 * width and len(lines) > 3 for area, lines in blocks)
        text_left = min(area.x0 for area, _ in blocks)
        text_right = max(area.x1 for area, _ in blocks)

        for caption, text in found:
            above = [
                g for g in drawn
                if caption.y0 - 0.75 * height < g.y1 <= caption.y0 + 14 and min(g.x1, caption.x1) - max(g.x0, caption.x0) > 8
            ]
            spans = any(g.x0 < 0.46 * width and g.x1 > 0.56 * width and caption.y0 - g.y1 < 60 for g in above)
            if caption.width > 0.56 * width or not two_columns or spans:
                left = min([text_left] + [g.x0 for g in above]) - 4
                right = max([text_right] + [g.x1 for g in above]) + 4
            elif (caption.x0 + caption.x1) / 2 < width / 2:
                left, right = text_left - 4, width / 2 + 2
            else:
                left, right = width / 2 - 2, text_right + 4
            left, right, top = max(0, left), min(width, right), 0.045 * height
            for limit in limits:
                overlap = min(limit.x1, right) - max(limit.x0, left)
                if limit.y1 <= caption.y0 - 12 and overlap > 0.25 * min(limit.width, right - left):
                    top = max(top, limit.y1 + 1)
            area = with_labels(Rect(left, top, right, caption.y0 - 0.5), drawn, blocks) if caption.y0 - top > 36 else None
            area = area and trimmed(page, area)
            if area is None or area.height < 40 or area.width < 60:
                # The caption stands beside or above its figure.
                beside = [
                    g for g in panels
                    if g.height > 60 and g.width > 60
                    and (min(g.y1, caption.y1) - max(g.y0, caption.y0) > 10 or 0 <= g.y0 - caption.y1 < 40)
                ]
                if not beside:
                    continue
                area = Rect(max(beside, key=lambda g: g.get_area()))
                for g in drawn:
                    if g.intersects(area + (-12, -12, 12, 12)):
                        area |= g
                if area.intersects(caption) and caption.x0 - area.x0 > 80:
                    area.x1 = caption.x0 - 2
                area = trimmed(page, area & page.rect)
                if area is None:
                    continue
            figures.append({"page": page.number, "area": area, "caption": text})
    return figures


def figure_score(figure: Dict[str, Any], order: int) -> float:
    """Prefer an early overview figure whose shape suits the frame."""
    shape = figure["area"].width / max(1, figure["area"].height)
    misfit = abs(shape - 1.5) if shape < 1.5 else 0.5 * (shape - 1.5)
    return (2.0 if OVERVIEW.search(figure["caption"]) else 0) - 0.5 * order - misfit


def render(doc: Any, figure: Dict[str, Any], width: int = 1600) -> Any:
    area = figure["area"]
    zoom = min(width / area.width, 3200 / max(area.width, area.height), 8.4)
    pixels = doc[figure["page"]].get_pixmap(clip=area, matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
    return Image.frombytes("RGB", (pixels.width, pixels.height), pixels.samples)


def on_canvas(image: Any, size: Tuple[int, int] = THUMBNAIL_SIZE, margin: float = 0.03) -> Any:
    """Place the whole image on a white canvas. Nothing is cropped."""
    if image.has_transparency_data:  # Otherwise a transparent background turns black.
        image = Image.alpha_composite(Image.new("RGBA", image.size, "white"), image.convert("RGBA"))
    image = image.convert("RGB")
    scale = min(size[0] * (1 - 2 * margin) / image.width, size[1] * (1 - 2 * margin) / image.height)
    image = image.resize((max(1, round(image.width * scale)), max(1, round(image.height * scale))), Image.LANCZOS)
    canvas = Image.new("RGB", size, "white")
    canvas.paste(image, ((size[0] - image.width) // 2, (size[1] - image.height) // 2))
    return canvas


def figure_thumbnail(pdf: Path) -> Optional[Any]:
    """The most telling figure of a paper, or None."""
    with pymupdf.open(pdf) as doc:
        figures = [f for f in find_figures(doc) if 0.5 < f["area"].width / max(1, f["area"].height) < 5]
        if not figures:
            return None
        order = {id(figure): index for index, figure in enumerate(figures)}
        return on_canvas(render(doc, max(figures, key=lambda f: figure_score(f, order[id(f)]))))


def contour_card(seed: str, size: Tuple[int, int] = THUMBNAIL_SIZE) -> Any:
    """Contour lines like those in the homepage banner. The seed fixes the pattern."""
    import numpy as np

    # With a wide blank area, a card looks as if it had not loaded completely.
    # A small drawing shows whether the lines reach most columns and rows.
    for name in [seed, *(f"{seed}-{attempt}" for attempt in range(2, 10))]:
        lines = np.asarray(draw_contours(name, (240, 160)).convert("L")) < 240
        if min(lines.any(axis=0).mean(), lines.any(axis=1).mean()) > 0.72:
            break
    return draw_contours(name, size)


def draw_contours(seed: str, size: Tuple[int, int]) -> Any:
    import numpy as np

    detail = 3
    width, height = size[0] * detail, size[1] * detail
    random = np.random.default_rng(int(hashlib.sha1(seed.encode("utf-8")).hexdigest()[:12], 16))
    y, x = np.mgrid[0:height, 0:width].astype(np.float32) / height
    # Broad, gently warped hills give long unbroken lines instead of noise.
    bent_x = x + 0.07 * np.sin(2.3 * y + random.uniform(0, 6.3)) + 0.03 * np.sin(5.1 * y + random.uniform(0, 6.3))
    bent_y = y + 0.07 * np.sin(2.1 * x + random.uniform(0, 6.3))
    field = np.zeros_like(x)
    for _ in range(6):
        cx, cy = random.uniform(-0.1, 1.6), random.uniform(-0.15, 1.15)
        lift = random.uniform(0.45, 1) * random.choice([1, 1, -1])
        long, short = random.uniform(0.2, 0.5, 2)
        turn = random.uniform(0, np.pi)
        u = (bent_x - cx) * np.cos(turn) + (bent_y - cy) * np.sin(turn)
        v = (bent_y - cy) * np.cos(turn) - (bent_x - cx) * np.sin(turn)
        field += lift * np.exp(-((u / long) ** 2) - (v / short) ** 2)
    level = (field - field.min()) / (field.max() - field.min()) * 15
    slope = np.maximum(np.hypot(*np.gradient(level)), 1e-6)
    nearest = np.round(level)
    major = nearest % 5 == 0
    half_width = np.where(major, 1.25, 0.7) * detail
    ink = np.where(major, 0.62, 0.34)
    line = np.clip(half_width - np.abs(level - nearest) / slope + 0.5, 0, 1)
    # Lines fade out on flat hilltops, where they would turn into blots.
    pixels = 247 - 215 * line * ink * np.clip(slope * 1100 * detail - 0.6, 0, 1)
    return Image.fromarray(pixels.astype(np.uint8)).resize(size, Image.LANCZOS).convert("RGB")


def save(image: Any, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        image.save(temporary, "WEBP", quality=86, method=6)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    figure = figure_thumbnail(source) if source.suffix.lower() == ".pdf" else on_canvas(Image.open(source))
    save(figure or contour_card(source.stem), target)
    print(f"wrote {target}" + ("" if figure else ", a drawn pattern, because no figure was found"))
