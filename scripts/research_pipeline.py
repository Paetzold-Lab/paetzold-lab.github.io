#!/usr/bin/env python3
"""Build and enrich Paetzold Lab publication data.

This script is intentionally offline-first for the website. It generates the
static JSON consumed by the frontend instead of calling Scholar, PDFs, or an
LLM from the browser.

Typical usage:
  python3 scripts/research_pipeline.py --enrich --download-pdfs --limit 10
  OPENAI_API_KEY=... python3 scripts/research_pipeline.py --enrich --llm --limit 10
  python3 scripts/research_pipeline.py --collect-scholar --enrich --write

Google Scholar scraping is fragile and may be rate-limited. Prefer dry-runs and
small limits before writing the production JSON.

Records with "curated": true were checked by hand against the publisher, arXiv or
the proceedings. A refresh only updates their citations. New papers arrive without
that mark; check them, correct them in data/publications.json and add it.
data/publication_registry.json remembers other titles of the same paper and papers
that were left out on purpose.
"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import time
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup

import paper_figures


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = ROOT / "data" / "lab_members.json"
DEFAULT_INPUT = ROOT / "data" / "publications.json"
DEFAULT_OUTPUT = ROOT / "data" / "publications.json"
DEFAULT_PREVIEW = ROOT / "data" / "publications.preview.json"
REGISTRY_PATH = ROOT / "data" / "publication_registry.json"
PDF_CACHE_DIR = ROOT / "data" / "cache" / "pdfs"
THUMB_DIR = ROOT / "images" / "publications" / "thumbnails"
DEFAULT_THUMBNAIL = "images/publications/default.png"

SCHOLAR_BASE_URL = "https://scholar.google.com/citations"
REQUEST_DELAY_SECONDS = 1.5
REQUEST_TIMEOUT_SECONDS = 25
MAX_PDF_BYTES = 60 * 1024 * 1024

# Chosen by this script. Figures picked by hand have the source "figure" and are never replaced.
AUTO_THUMBNAIL_SOURCES = {"auto-figure", "card"}

REQUEST_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/123.0.0.0 Safari/537.36"
    )
}

CATEGORY_PATTERNS: Dict[str, List[str]] = {
    "mri": [
        r"\bmri\b",
        r"\bmr imaging\b",
        r"\bmagnetic resonance\b",
        r"\bfmri\b",
        r"\bdiffusion mri\b",
    ],
    "ct": [
        r"\bct\b",
        r"\bcta\b",
        r"\bcomputed tomography\b",
        r"\bcoronary ct\b",
        r"\bcone[- ]beam\b",
    ],
    "ultrasound": [r"\bultrasound\b", r"\bsonography\b", r"\bechocardiograph"],
    "x-ray": [r"\bx[- ]?ray\b", r"\bradiograph", r"\bradiography\b"],
    "pet": [r"\bpet\b", r"\bpositron emission\b"],
    "histology": [r"\bhistolog", r"\bhistopatholog", r"\bwhole slide\b", r"\bpathology slide\b"],
    "retinal": [r"\bretina", r"\bretinopath", r"\bfundus\b", r"\bocta?\b", r"\bmacula", r"\bophthalm"],
    "microscopy": [r"\bmicroscop", r"\blight[- ]sheet\b", r"\btissue clearing\b"],
    "remote-sensing": [r"\bsatellite\b", r"\bgreenhouse gas", r"\bmethane\b", r"\bx?co2\b", r"\btotal column\b"],
    "spectroscopy": [
        r"\bspectroscop",
        r"\braman\b",
        r"\bmid[- ]?ir\b",
        r"\bftir\b",
        r"\bft[- ]ir\b",
        r"\bqcl\b",
        r"\bquantum cascade\b",
        r"\bplasmonic",
        r"\blab[- ]on[- ]a[- ]chip\b",
        r"\binfrared\b",
    ],
    "gnn": [
        r"\bgraph neural\b",
        r"\bgnn\b",
        r"\bgraph learning\b",
        r"\bimage[- ]to[- ]graph\b",
        r"\brelationformer\b",
        r"\bgraph[- ]based\b",
    ],
    "generative": [
        r"\bgenerative\b",
        r"\bgan\b",
        r"\bdiffusion\b",
        r"\bsynthesis\b",
        r"\bsynthetic\b",
        r"\binpainting\b",
        r"\bflow model\b",
    ],
    "vlm": [
        r"\bvision[- ]language\b",
        r"\bvlm\b",
        r"\bmultimodal (?:large )?language model",
    ],
    "topology": [
        r"\btopolog",
        r"\bbetti\b",
        r"\bcldice\b",
        r"\bskeleton",
        r"\bpersistence\b",
        r"\bhomology\b",
        r"\beuler characteristic\b",
    ],
    "segmentation": [r"\bsegment", r"\bmask\b", r"\bparcellation\b"],
    "reconstruction": [r"\breconstruction\b", r"\bsuper[- ]resolution\b", r"\bdeblurring\b"],
    "detection": [r"\bdetect", r"\bdetection\b", r"\blocalization\b", r"\blocalisation\b"],
    "registration": [r"\bregistration\b", r"\bregister\b", r"\balignment\b", r"\bdeformable\b"],
    "classification": [
        r"\bclassification\b",
        r"\bclassify\b",
        r"\bstaging\b",
        r"\bprediction\b",
        r"\brisk categorization\b",
    ],
}

# The papers of the homepage strip, in this order. The first eight also lead the research list.
FEATURED: List[str] = [
    "auto_482c89c131",  # Adina Scheinfeld, MICCAI
    "auto_09034b913d",  # Laurin Lux and Alexander Berger, MIDL
    "auto_74ca8cdcb0",  # Lucas Stoffl, VERITAS
    "auto_82686f45e6",  # Roel van Herten, MIDL
    "auto_ebdd832b58",  # Chenjun Li, MELD (after the other members on purpose)
    "pub002",  # clDice
    "auto_6295fd2b61",  # Chenjun Li, MIDL (later on purpose)
    "pub119",  # Medical VLM
    "auto_d99c05eb0a",  # VerSe
    "pub001",  # Whole mouse brain vasculature
]
PROMOTION_OVERRIDES: Dict[str, Dict[str, Any]] = {
    pub_id: {"featuredOrder": place, **({"promotion_rank": place} if place < 8 else {})} for place, pub_id in enumerate(FEATURED)
}

DEPRIORITIZED_FEATURED_IDS = {
    "auto_9732c60678",  # LiTS: important benchmark, but not a primary Paetzold Lab lead paper.
}

MANUAL_REPRESENTATIVE_INCLUDES: Dict[str, List[str]] = {
    "Laurin Lux": ["auto_4c6619da6f", "auto_09034b913d", "pub055", "pub088"],
}

MANUAL_REPRESENTATIVE_EXCLUDES: Dict[str, List[str]] = {
    "Laurin Lux": ["auto_815584096b", "auto_24fa101f13", "auto_1fc2efc9b1"],
}


@dataclass
class LabMember:
    name: str
    role: str = ""
    scholar_id: str = ""
    aliases: Tuple[str, ...] = ()
    min_year: int = 0
    exclude_title_patterns: Tuple[str, ...] = ()
    only_with: str = ""  # Without this co-author, new papers by the member alone are left out.

    @classmethod
    def from_json(cls, data: Dict[str, Any]) -> "LabMember":
        def parse_int(value: Any) -> int:
            try:
                return int(value)
            except (TypeError, ValueError):
                return 0

        return cls(
            name=str(data.get("name", "")).strip(),
            role=str(data.get("role", "")).strip(),
            scholar_id=str(data.get("scholar_id", "")).strip(),
            aliases=tuple(str(a).strip() for a in data.get("aliases", []) if str(a).strip()),
            min_year=parse_int(data.get("min_year")),
            exclude_title_patterns=tuple(
                str(p).strip().lower()
                for p in data.get("exclude_title_patterns", [])
                if str(p).strip()
            ),
            only_with=str(data.get("only_with", "")).strip(),
        )


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_json(path: Path) -> Dict[str, Any]:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def write_json_atomic(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Each run needs its own sibling file: a shared .tmp name lets concurrent
    # runs replace or truncate one another's output.
    fd, name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    tmp = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False, allow_nan=False)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, (path.stat().st_mode & 0o777) if path.exists() else 0o644)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def normalize_title(title: str) -> str:
    text = re.sub(r"\s+", " ", title.lower()).strip()
    # A title in another alphabet stays as it is. As an empty text it would be dropped.
    return re.sub(r"[^a-z0-9]+", " ", text).strip() or text


def stable_id(title: str) -> str:
    digest = hashlib.sha1(normalize_title(title).encode("utf-8")).hexdigest()[:10]
    return f"auto_{digest}"


def slugify(value: str, max_len: int = 90) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", value.lower()).strip("_")
    return (slug or "publication")[:max_len]


def trim(value: Any) -> str:
    return str(value or "").strip()


# Scholar cuts off long names, so the patterns end early.
CONFERENCES: List[Tuple[str, str]] = [
    (r"medical image computing and computer[- ]assisted|\bMICCAI\b", "MICCAI"),
    (r"medical imaging with deep learning|\bMIDL\b", "MIDL"),
    (r"information processing in medical imaging|\bIPMI\b", "IPMI"),
    (r"computer vision and pattern(?: recognition|\W*$)|\bCVPR\b", "CVPR"),
    (r"international conference on computer vision(?! [a-z])|\bICCV\b", "ICCV"),
    (r"european conference on computer vision|\bECCV\b", "ECCV"),
    (r"winter conference on applications of computer\b|\bWACV\b", "WACV"),
    (r"conference on learning representations|\bICLR\b", "ICLR"),
    (r"neural information processing systems|\bNeurIPS\b", "NeurIPS"),
    (r"international conference on machine learning(?!,? (?!pmlr)[a-z])|\bICML\b", "ICML"),
    (r"international symposium on biomedical imaging|\bISBI\b", "ISBI"),
]
# Workshops and challenges carry the name of the main conference but are not it.
SIDE_EVENT = re.compile(
    r"workshop|challenge|conjunction|satellite|tutorial|submi|withdrawn|machine learning in medical imaging", re.IGNORECASE
)


def compact_venue(value: Any, year: Any = "") -> str:
    """A short venue for a Scholar string: "MICCAI 2026", "arXiv" or the journal without volume and pages."""
    text = re.sub(r"\s+", " ", trim(value).replace("\u00a0", " "))
    if not text or SIDE_EVENT.search(text):
        return text
    for pattern, name in CONFERENCES:
        if re.search(pattern, text, flags=re.IGNORECASE):
            stated = re.search(r"\b(?<![-\u2013])(?:19|20)\d{2}\b(?![-\u2013])", text)  # Not a page number.
            return f"{name} {stated.group(0) if stated else trim(year)}".strip()
    for server in ("arXiv", "bioRxiv", "medRxiv"):
        if re.match(rf"{server}\b", text, flags=re.IGNORECASE):
            return server
    volume_and_pages = r"\s+\d+(?:\s*\([^)]*\),?.*|,\s*\S+.*)$|,\s+[a-z]?\d+(?:[-\u2013]\d+)?$"
    return re.sub(volume_and_pages, "", text).strip(" ,;") or text


def as_int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def load_members(config: Dict[str, Any]) -> List[LabMember]:
    return [LabMember.from_json(m) for m in config.get("members", []) if m.get("name")]


def fold_ascii(value: str) -> str:
    return (
        unicodedata.normalize("NFKD", value)
        .encode("ascii", "ignore")
        .decode("ascii")
    )


def normalize_person(value: str) -> str:
    text = fold_ascii(value).lower()
    text = re.sub(r"[\.\*¹²³]", " ", text)
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def member_alias_map(members: List[LabMember]) -> Dict[str, str]:
    aliases: Dict[str, str] = {}
    for member in members:
        names = [member.name, *member.aliases]
        for name in names:
            normalized = normalize_person(name)
            if normalized:
                aliases[normalized] = member.name
    return aliases


def member_last_name(member: LabMember) -> str:
    tokens = normalize_person(member.name).split()
    if not tokens:
        return ""
    if len(tokens) >= 3 and tokens[-2] in {"van", "von", "de", "der", "den"}:
        return " ".join(tokens[-2:])
    return tokens[-1]


def author_mentions_member(authors: str, member: LabMember) -> bool:
    names = {normalize_person(name) for name in [member.name, *member.aliases]} - {""}
    last = member_last_name(member)
    if not names or not last:
        return False
    firsts = {name.split()[0] for name in names}
    initial = normalize_person(member.name)[0]
    # Check one author at a time: "Robert Meyer, Anna Graf" is not Robert Graf.
    for author in re.split(r"[,;]|\band\b", authors):
        person = normalize_person(author)
        if person in names:
            return True
        given = person.removesuffix(f" {last}") if person.endswith(f" {last}") else person.removeprefix(f"{last} ")
        if given == person:
            continue
        # Only capitals are initials: "CJ Li" and "Li CJ" may be Chenjun Li, "Chen Li" is not.
        initials = re.search(rf"\b{re.escape(given)}\b", re.sub(r"[^A-Za-z]+", " ", fold_ascii(author)).strip(), re.IGNORECASE)
        capitals = bool(initials) and all(len(part) <= 3 and part.isupper() for part in initials.group(0).split())
        if (person.endswith(last) and given.split()[0] in firsts) or (capitals and given[0] == initial):
            return True
    return False


def canonical_source_members(pub: Dict[str, Any], members: List[LabMember]) -> List[str]:
    aliases = member_alias_map(members)
    source_members = set()
    for raw in pub.get("source_members") or []:
        normalized = normalize_person(str(raw))
        source_members.add(aliases.get(normalized, str(raw).strip()))

    authors = trim(pub.get("authors"))
    for member in members:
        if author_mentions_member(authors, member):
            source_members.add(member.name)

    title_lower = trim(pub.get("title")).lower()
    year = as_int(pub.get("year"))
    filtered = []
    for member in members:
        if member.name not in source_members:
            continue
        if member.min_year and year and year < member.min_year:
            continue
        if any(pattern in title_lower for pattern in member.exclude_title_patterns):
            continue
        filtered.append(member.name)
    return filtered


def load_registry(path: Path) -> Tuple[Dict[str, str], Set[str]]:
    """Other titles of known papers (title -> record id) and titles left out on purpose."""
    data = load_json(path) if path.exists() else {}
    for pub_id, titles in (data.get("same_paper") or {}).items():
        if not isinstance(titles, list):
            raise SystemExit(f"{path.name}: same_paper needs a list of titles for {pub_id}")
    aliases = {
        normalize_title(title): pub_id
        for pub_id, titles in (data.get("same_paper") or {}).items()
        for title in titles
    }
    return aliases, {normalize_title(item["title"]) for item in data.get("left_out") or []}


def scholar_profile_url(scholar_id: str, start: int = 0, page_size: int = 100) -> str:
    return (
        f"{SCHOLAR_BASE_URL}?user={scholar_id}&hl=en"
        f"&cstart={start}&pagesize={page_size}"
    )


def fetch_html(url: str, *, timeout: int = REQUEST_TIMEOUT_SECONDS) -> Optional[str]:
    try:
        response = requests.get(url, headers=REQUEST_HEADERS, timeout=timeout)
        response.raise_for_status()
        return response.text
    except requests.RequestException as exc:
        print(f"warn: failed to fetch {url}: {exc}", file=sys.stderr)
        return None


def parse_scholar_profile(html: str, member: LabMember) -> List[Dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    rows = soup.select(".gsc_a_tr")
    publications: List[Dict[str, Any]] = []
    for row in rows:
        title_anchor = row.select_one("a.gsc_a_at") or row.select_one(".gsc_a_t a")
        if not title_anchor:
            continue

        title = title_anchor.get_text(" ", strip=True)
        if not title:
            continue

        gray_parts = row.select(".gsc_a_t .gs_gray")
        authors = gray_parts[0].get_text(" ", strip=True) if len(gray_parts) > 0 else ""
        venue_raw = gray_parts[1].get_text(" ", strip=True) if len(gray_parts) > 1 else ""
        year_text = row.select_one(".gsc_a_y span")
        year = as_int(year_text.get_text(strip=True) if year_text else "")
        if not year:
            match = re.search(r"(19|20)\d{2}", venue_raw)
            year = as_int(match.group(0)) if match else 0

        if member.min_year and year and year < member.min_year:
            continue
        title_lower = title.lower()
        if any(pattern in title_lower for pattern in member.exclude_title_patterns):
            continue

        # Scholar appends ", YEAR" to every venue. Other numbers belong to the name or an arXiv ID.
        venue = compact_venue(re.sub(r",?\s*(?:19|20)\d{2}\s*$", "", venue_raw).strip(" ,;"), year)
        citation_anchor = row.select_one(".gsc_a_c a")
        citations = as_int(citation_anchor.get_text(strip=True) if citation_anchor else 0)
        href = title_anchor.get("href", "")
        scholar_link = href if href.startswith("/") else ""
        url = urljoin("https://scholar.google.com", href) if href else ""
        arxiv_id = re.search(r"arxiv:\s*(\d{4}\.\d{4,5})", venue_raw, flags=re.IGNORECASE)
        if arxiv_id:
            url = f"https://arxiv.org/abs/{arxiv_id.group(1)}"

        publications.append(
            {
                "id": stable_id(title),
                "title": title,
                "authors": authors,
                "year": year or "",
                "venue": venue,
                "doi": None,
                "abstract": "",
                "summary": "",
                "url": url,
                "scholar_link": scholar_link,
                "citations": citations,
                "pdf_link": "",
                "categories": keyword_categories(f"{title} {venue}"),
                "primary_category": None,
                "thumbnail": DEFAULT_THUMBNAIL,
                "featured": False,
                "featuredOrder": 999,
                "source_members": [member.name],
                "source": "google_scholar",
            }
        )
    return publications


def collect_from_scholar(
    members: Iterable[LabMember],
    *,
    max_pages: int,
    page_size: int,
    request_delay: float,
    member_filter: Optional[str] = None,
    unread: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """The entries of all profiles. `unread` receives the members whose profile was not read to its end."""
    collected: List[Dict[str, Any]] = []
    unread = [] if unread is None else unread
    needle = (member_filter or "").lower()

    for member in members:
        if not member.scholar_id:
            print(f"skip: no Scholar ID configured for {member.name}")
            continue
        if needle and needle not in member.name.lower() and needle != member.scholar_id.lower():
            unread.append(member.name)
            continue

        print(f"collect: {member.name} ({member.scholar_id})")
        complete = False
        for page_index in range(max_pages):
            url = scholar_profile_url(member.scholar_id, page_index * page_size, page_size)
            html = fetch_html(url)
            page_pubs = parse_scholar_profile(html, member) if html else []
            collected.extend(page_pubs)
            if page_pubs:
                print(f"  page {page_index + 1}: {len(page_pubs)} rows")
            rows = len(BeautifulSoup(html or "", "html.parser").select(".gsc_a_tr"))  # Also those that min_year and the patterns hide.
            if rows < page_size:
                # A profile ends with a short table. Without any table Scholar showed something else.
                complete = bool(rows) or "gsc_a_b" in (html or "")
                break
            time.sleep(request_delay)
        if not complete:
            unread.append(member.name)
            print(f"warn: the profile of {member.name} was not read to its end", file=sys.stderr)
    return collected


def scholar_entry(pub: Dict[str, Any]) -> str:
    """Google Scholar's own number of an entry. It stays the same when the title changes."""
    found = re.search(r"citation_for_view=([\w-]+:[\w-]+)", trim(pub.get("scholar_link")))
    return found.group(1) if found else ""


def merge_publications(
    existing: List[Dict[str, Any]],
    incoming: List[Dict[str, Any]],
    *,
    overwrite: bool = False,
    aliases: Optional[Dict[str, str]] = None,
    left_out: Iterable[str] = (),
    complete: bool = False,
) -> List[Dict[str, Any]]:
    by_title: Dict[str, Dict[str, Any]] = {}
    order: List[str] = []

    for pub in existing:
        key = normalize_title(trim(pub.get("title")))
        if not key:
            continue
        if key in by_title:
            current = by_title[key]
            current["citations"] = max(as_int(current.get("citations")), as_int(pub.get("citations")))
            for field in ["year", "venue", "url", "scholar_link", "pdf_link", "thumbnail", "abstract"]:
                if not trim(current.get(field)) and trim(pub.get(field)):
                    current[field] = pub[field]
            continue
        by_title[key] = pub
        order.append(key)

    title_of = {publication_id(pub): key for key, pub in by_title.items()}
    title_of.update({scholar_entry(pub): key for key, pub in by_title.items() if scholar_entry(pub)})
    counted: Set[str] = set()
    for pub in incoming:
        key = normalize_title(trim(pub.get("title")))
        if key not in by_title:
            # A record keeps the id of the title it arrived with, also after that title was corrected.
            key = title_of.get((aliases or {}).get(key) or publication_id(pub)) or title_of.get(scholar_entry(pub), key)
        if not key or key in left_out:
            continue
        if key not in by_title:
            similar = difflib.get_close_matches(key, by_title, n=1, cutoff=0.75)
            if similar:
                twin = by_title[similar[0]]
                print(f'warn: "{pub["title"]}" is new, but looks like {publication_id(twin)}, "{twin["title"]}". '
                      f"If it is the same paper, add the new title to same_paper in data/{REGISTRY_PATH.name}.", file=sys.stderr)
            by_title[key] = pub
            order.append(key)
            counted.add(key)
            continue

        current = by_title[key]
        if current.get("curated"):
            merged = dict(current)
        elif overwrite:
            kept = ("id", "title", "thumbnail")  # Possibly corrected by hand.
            merged = {**current, **{k: v for k, v in pub.items() if k not in kept and v not in ("", None, [])}}
        else:
            merged = {**pub, **current}

        count = as_int(pub.get("citations"))
        # Scholar also corrects numbers downwards. A paper with several entries keeps the highest of this refresh.
        if key in counted or not (complete and count):
            count = max(count, as_int(current.get("citations")))
        if as_int(pub.get("citations")):
            counted.add(key)
        merged["citations"] = count
        for field in ["scholar_link"] if current.get("curated") else ["year", "venue", "url", "scholar_link", "pdf_link"]:
            if not trim(current.get(field)) and trim(pub.get(field)):
                merged[field] = pub[field]
        if (not current.get("categories")) and pub.get("categories"):
            merged["categories"] = pub["categories"]
        if (not trim(current.get("primary_category"))) and trim(pub.get("primary_category")):
            merged["primary_category"] = pub["primary_category"]

        source_members = set(current.get("source_members") or [])
        source_members.update(pub.get("source_members") or [])
        if source_members:
            merged["source_members"] = sorted(source_members)
        by_title[key] = merged

    return [by_title[key] for key in order]


def keyword_categories(text: str) -> List[str]:
    haystack = re.sub(r"\s+", " ", f" {text.lower()} ")
    categories: List[str] = []
    for category, patterns in CATEGORY_PATTERNS.items():
        if any(re.search(pattern, haystack, flags=re.IGNORECASE) for pattern in patterns):
            categories.append(category)
    return list(dict.fromkeys(categories))


def end_at_sentence(text: str) -> str:
    """Drop a trailing fragment left by a length cap, if a sentence ends in the second half."""
    clean = text.rstrip()
    if clean.endswith((".", "!", "?", "\u2026")):
        return clean
    end = max(clean.rfind(". "), clean.rfind("! "), clean.rfind("? "))
    return clean[: end + 1] if end >= len(clean) // 2 else clean


def first_sentences(text: str, max_chars: int = 500) -> str:
    clean = re.sub(r"\s+", " ", text or "").strip()
    if not clean:
        return ""
    parts = re.split(r"(?<=[.!?])\s+", clean)
    summary = " ".join(parts[:3]).strip()
    return summary if len(summary) <= max_chars else end_at_sentence(summary[:max_chars])


def extract_abstract_section(text: str, max_chars: int = 1400) -> str:
    clean = re.sub(r"\s+", " ", text or "").strip()
    if not clean:
        return ""

    lower = clean.lower()
    start = lower.find("abstract")
    if start < 0:
        return ""

    start += len("abstract")
    while start < len(clean) and clean[start] in ".:- \t":
        start += 1

    stop_candidates = []
    for marker in [
        " introduction",
        " 1 introduction",
        " keywords",
        " index terms",
        " methods",
    ]:
        idx = lower.find(marker, start)
        if idx > start:
            stop_candidates.append(idx)
    stop = min(stop_candidates) if stop_candidates else min(len(clean), start + max_chars)
    abstract = clean[start:stop].strip()
    if stop_candidates and len(abstract) <= max_chars:
        return abstract
    # The cut fell at the length cap rather than at the next heading.
    return end_at_sentence(abstract[:max_chars])


# Typographic leftovers of PDF text extraction: ligatures, soft hyphens and
# non-breaking spaces.
TEXT_ARTIFACTS = str.maketrans({"ﬁ": "fi", "ﬂ": "fl", "ﬀ": "ff", "ﬃ": "ffi", "ﬄ": "ffl", "\u00ad": "", "\u00a0": " "})
LINE_BREAK_HYPHEN = re.compile(r"\b([A-Za-zÀ-ÿ]{2,})- ([a-zß-ÿ]+)")
# "pre- and post-operative": a suspended hyphen, not a broken word.
SUSPENDED_HYPHEN_WORDS = {"and", "or", "nor", "to", "vs", "versus", "und", "oder"}
# "lesion- wise": the line broke at a real hyphen.
HYPHENATED_SUFFIXES = {"wise", "based", "level", "specific", "aware", "free", "driven", "guided", "like", "related"}
ARXIV_STAMP = re.compile(r"\s*arXiv:\d{4}\.\d{4,5}(?:v\d+)?\s+\[[\w.\-]+\]\s+\d{1,2}\s+[A-Z][a-z]{2}\s+\d{4}\s*")
# Page chrome that scraping or PDF extraction returns in place of an abstract.
BOILERPLATE_TEXT = re.compile(
    r"doi\.org/|preparing to download|vulnerability disclosure|publikationsserver|check for updates|"
    r"published in partnership|appears at the end of the paper",
    flags=re.IGNORECASE,
)
MIN_DESCRIPTION_CHARS = 60


def _join_line_break_hyphen(match: "re.Match[str]") -> str:
    left, right = match.group(1), match.group(2)
    if right in SUSPENDED_HYPHEN_WORDS:
        return match.group(0)
    if right in HYPHENATED_SUFFIXES:
        return f"{left}-{right}"
    return left + right


def clean_extracted_text(value: Any) -> str:
    """Tidy an abstract or summary taken from a PDF, a web page or Scholar."""
    # A soft hyphen after a real one ("patient-\u00ad centred") marks a line break.
    text = re.sub("-\u00ad\\s*", "-", trim(value)).translate(TEXT_ARTIFACTS)
    # ASCII whitespace only: thin spaces inside "3 × 3 mm" are intentional.
    text = re.sub(r"[ \t\r\n\f\v]+", " ", text).strip()
    if not text:
        return ""
    text = re.sub(r"\\url\s*\{([^}]*)\}", r" \1", text)
    text = re.sub(r"(https?://[\w.\-]+)\. (com|org|io|net|edu)\b", r"\1.\2", text)
    stamp = ARXIV_STAMP.search(text)
    if stamp:
        # The margin stamp of an arXiv PDF. After a finished sentence the rest
        # is the next page; inside a sentence only the stamp is noise.
        head = text[: stamp.start()].rstrip()
        text = head if head.endswith((".", "!", "?")) else f"{head} {text[stamp.end():]}"
    text = re.sub(r"\s*(?:\bThe\s+)?Manuscript received\b.*$", "", text)
    text = LINE_BREAK_HYPHEN.sub(_join_line_break_hyphen, text)
    # "to obtain.In this work": a sentence break lost in extraction (URLs excluded).
    text = " ".join(
        token if "/" in token or "@" in token else re.sub(r"(?<=[a-z]{3})\.(?=[A-Z][a-z])", ". ", token)
        for token in text.split(" ")
    )
    text = re.sub(r"\(\s+", "(", text)
    text = re.sub(r"\s+([,;)])", r"\1", text)
    text = re.sub(r"\s+\.(?=\s|$)", ".", text)
    text = re.sub(r" {2,}", " ", text)
    return re.sub(r"^[\s\u2014\u2013\-:.]+", "", text).strip()


def is_usable_description(value: Any, title: Any = "") -> bool:
    """False for text that would only show a visitor the title again or page chrome."""
    text = trim(value)
    if len(text) < MIN_DESCRIPTION_CHARS:
        return False
    if title and canonical_duplicate_key(text) == canonical_duplicate_key(trim(title)):
        return False
    return not BOILERPLATE_TEXT.search(text[:300])


def title_similarity(left: str, right: str) -> float:
    a = normalize_title(left)
    b = normalize_title(right)
    if not a or not b:
        return 0.0
    seq = difflib.SequenceMatcher(None, a, b).ratio()
    a_tokens = set(a.split())
    b_tokens = set(b.split())
    if not a_tokens or not b_tokens:
        return seq
    overlap = len(a_tokens & b_tokens)
    jaccard = overlap / len(a_tokens | b_tokens)
    containment = overlap / min(len(a_tokens), len(b_tokens))
    return max(seq, (jaccard * 0.45) + (containment * 0.55))


def canonical_duplicate_key(title: str) -> str:
    key = normalize_title(title)
    key = re.sub(r"\bxco 2\b", "xco2", key)
    key = re.sub(r"\bco 2\b", "co2", key)
    key = re.sub(r"\barxiv org e print archive\b|\barxiv 20\d{2}\b|\bproceedings of machine learning research\b", "", key)
    return re.sub(r"\s+", " ", key).strip()


def is_excludable_publication(pub: Dict[str, Any]) -> bool:
    title_key = normalize_title(trim(pub.get("title")))
    if not title_key or "supplementary material" in title_key or title_key.startswith("msc thesis"):
        return True
    # Scholar sometimes repeats the whole title twice in one profile row.
    words = title_key.split()
    return len(words) >= 8 and len(words) % 2 == 0 and words[: len(words) // 2] == words[len(words) // 2:]


def publication_score_for_merge(pub: Dict[str, Any]) -> Tuple[int, ...]:
    has_verified = 1 if (pub.get("metadata_verified") or {}).get("source") else 0
    has_members = 1 if pub.get("source_members") else 0
    has_venue = 1 if trim(pub.get("venue")) else 0
    has_thumbnail = 1 if trim(pub.get("thumbnail")) not in ("", DEFAULT_THUMBNAIL, f"./{DEFAULT_THUMBNAIL}") else 0
    return (
        1 if pub.get("curated") else 0,
        has_verified,
        has_members,
        has_venue,
        has_thumbnail,
        as_int(pub.get("citations")),
    )


def merge_duplicate_group(group: List[Dict[str, Any]]) -> Dict[str, Any]:
    selected = max(group, key=publication_score_for_merge)
    merged = dict(selected)
    merged["citations"] = max(as_int(pub.get("citations")) for pub in group)

    source_members = set()
    categories = []
    representative_for = set()
    featured_orders = []
    for pub in group:
        source_members.update(pub.get("source_members") or [])
        representative_for.update(pub.get("representative_for") or [])
        categories.extend(pub.get("categories") or [])
        if pub.get("featuredOrder") is not None:
            featured_orders.append(as_int(pub.get("featuredOrder")))
        for field in ["year", "venue", "doi", "url", "scholar_link", "pdf_link", "abstract", "summary", "thumbnail"]:
            if not selected.get("curated") and not trim(merged.get(field)) and trim(pub.get(field)):
                merged[field] = pub[field]

    if source_members:
        merged["source_members"] = sorted(source_members)
    if categories and not selected.get("curated"):
        merged["categories"] = list(dict.fromkeys(categories))
    if any(pub.get("featured") for pub in group):
        merged["featured"] = True
    if featured_orders:
        merged["featuredOrder"] = min(featured_orders)
    if any(pub.get("representative") for pub in group):
        merged["representative"] = True
    if representative_for:
        merged["representative_for"] = sorted(representative_for)
    if len(group) > 1:
        merged["merged_from"] = sorted(publication_id(pub) for pub in group)
    return merged


def publication_id(pub: Dict[str, Any]) -> str:
    return trim(pub.get("id")) or stable_id(trim(pub.get("title")))


def apply_promotion_overrides(publications: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    for pub in publications:
        pub_id = publication_id(pub)
        if pub_id in DEPRIORITIZED_FEATURED_IDS:
            pub["featured"] = False
            pub["featuredOrder"] = 999
            pub.pop("promotion_rank", None)
            continue

        override = PROMOTION_OVERRIDES.get(pub_id)
        if not override:
            pub.pop("promotion_rank", None)
            continue

        pub.update(override)
        pub["featured"] = True
    return publications


# Scholar/arXiv metadata still hands back http:// links for hosts that are
# https-only in practice; upgrade the scheme only for hosts known to serve https.
HTTPS_UPGRADE_HOSTS = {
    "arxiv.org",
    "www.arxiv.org",
    "doi.org",
    "dx.doi.org",
    "openaccess.thecvf.com",
    "proceedings.mlr.press",
    "www.nature.com",
}


def upgrade_to_https(url: str) -> str:
    link = trim(url)
    if not link.lower().startswith("http://"):
        return link
    host = link[7:].split("/", 1)[0].split("?", 1)[0].lower()
    return "https://" + link[7:] if host in HTTPS_UPGRADE_HOSTS else link


def normalize_publication_records(
    publications: List[Dict[str, Any]],
    *,
    members: List[LabMember],
    allowed_categories: Dict[str, str],
    dedupe: bool = True,
    left_out: Iterable[str] = (),
) -> List[Dict[str, Any]]:
    normalized: List[Dict[str, Any]] = []
    allowed = set(allowed_categories.keys())
    left_out_ids = {stable_id(title) for title in left_out}
    only_with = {member.name: member.only_with for member in members if member.only_with}
    for pub in publications:
        item = dict(pub)
        if normalize_title(trim(item.get("title"))) in left_out or trim(item.get("id")) in left_out_ids:
            continue
        if item.get("curated"):
            item["source_members"] = canonical_source_members(item, members)
            normalized.append(item)
            continue
        if is_excludable_publication(item):
            continue
        title = trim(item.get("title"))
        if not trim(item.get("id")):
            item["id"] = stable_id(title)

        item["source_members"] = canonical_source_members(item, members)
        alone = item["source_members"][0] if len(item["source_members"]) == 1 else ""
        if alone in only_with:
            cut_off = re.search(r"(?:\.\.\.|\u2026)\s*$", trim(item.get("authors")))
            print(f"left out: {title} ({alone} without {only_with[alone]})" + (" - CHECK: Google Scholar cut off its author list" if cut_off else ""))
            continue
        if not item["source_members"]:
            # Keep the record, but audit will flag it. Some older papers lack
            # complete author metadata in Scholar.
            item["source_members"] = []

        source_text = " ".join(
            part
            for part in [
                title,
                trim(item.get("venue")),
                trim(item.get("abstract")),
                trim(item.get("summary")),
                " ".join(item.get("llm_tags") or []),
                trim(item.get("modality")),
                trim(item.get("task")),
            ]
            if part
        )
        inferred_categories = [c for c in keyword_categories(source_text) if c in allowed][:4]
        if not inferred_categories and "other" in allowed:
            inferred_categories = ["other"]
        item["categories"] = inferred_categories
        primary = trim(item.get("primary_category"))
        item["primary_category"] = primary if primary in inferred_categories else (inferred_categories[0] if inferred_categories else None)

        for text_field in ("abstract", "summary"):
            if text_field in item:
                cleaned = clean_extracted_text(item.get(text_field))
                item[text_field] = cleaned if is_usable_description(cleaned, title) else ""

        item["venue"] = compact_venue(item.get("venue"), item.get("year"))
        for link_field in ("url", "pdf_link", "demo_url"):
            if trim(item.get(link_field)):
                item[link_field] = upgrade_to_https(item[link_field])
        if not trim(item.get("thumbnail")):
            item["thumbnail"] = DEFAULT_THUMBNAIL
        normalized.append(item)

    if not dedupe:
        return apply_promotion_overrides(normalized)

    groups: Dict[str, List[Dict[str, Any]]] = {}
    order: List[str] = []
    for pub in normalized:
        key = canonical_duplicate_key(trim(pub.get("title")))
        if key not in groups:
            order.append(key)
            groups[key] = []
        groups[key].append(pub)
    return apply_promotion_overrides([merge_duplicate_group(groups[key]) for key in order])


# Titles must agree almost exactly before a missing abstract is taken from the match.
OPENALEX_ABSTRACT_MIN_SCORE = 0.95


def openalex_work_url(work_id: str) -> str:
    return work_id if work_id.startswith("http") else f"https://openalex.org/{work_id}"


def openalex_search_text(title: str) -> str:
    text = fold_ascii(title)
    text = re.sub(r"[?\"“”‘’`]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def openalex_best_match(title: str, *, request_delay: float = 0.0) -> Optional[Tuple[Dict[str, Any], float]]:
    if not title:
        return None
    query = openalex_search_text(title)
    if not query:
        return None
    try:
        response = requests.get(
            "https://api.openalex.org/works",
            params={"search": query, "per-page": 5},
            headers=REQUEST_HEADERS,
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        results = response.json().get("results", [])
    except requests.RequestException as exc:
        print(f"warn: OpenAlex lookup failed for {title[:80]}: {exc}", file=sys.stderr)
        return None
    finally:
        if request_delay:
            time.sleep(request_delay)

    best: Optional[Tuple[Dict[str, Any], float]] = None
    for work in results:
        score = title_similarity(title, trim(work.get("title")))
        if best is None or score > best[1]:
            best = (work, score)
    if best and best[1] >= 0.88:
        return best
    return None


def openalex_venue(work: Dict[str, Any]) -> str:
    location = work.get("primary_location") or {}
    source = location.get("source") or {}
    return trim(source.get("display_name"))


def openalex_landing_url(work: Dict[str, Any]) -> str:
    location = work.get("primary_location") or {}
    return trim(location.get("landing_page_url")) or trim(work.get("doi"))


def openalex_abstract(work: Dict[str, Any]) -> str:
    """Rebuild the abstract from OpenAlex's inverted index (word -> positions)."""
    index = work.get("abstract_inverted_index") or {}
    if not isinstance(index, dict):
        return ""
    words = sorted((position, word) for word, positions in index.items() for position in positions or [])
    text = clean_extracted_text(" ".join(word for _, word in words))
    return re.sub(r"^(?:Abstract|Summary)\b[:.\s]*", "", text)


def normalize_doi(value: Any) -> str:
    doi = trim(value)
    doi = re.sub(r"^https?://(dx\.)?doi\.org/", "", doi, flags=re.IGNORECASE)
    return doi


def verify_publications_with_openalex(
    publications: List[Dict[str, Any]],
    *,
    request_delay: float,
    limit: int = 0,
) -> List[Dict[str, Any]]:
    verified: List[Dict[str, Any]] = []
    checked = 0
    for pub in publications:
        item = dict(pub)
        if item.get("curated") or (limit and checked >= limit):
            verified.append(item)
            continue
        checked += 1
        title = trim(item.get("title"))
        print(f"verify: {checked} {title[:90]}")
        match = openalex_best_match(title, request_delay=request_delay)
        if not match:
            if not (item.get("metadata_verified") or {}).get("source"):
                item["metadata_verified"] = {
                    "source": "",
                    "status": "unmatched",
                    "at": utc_now(),
                }
            verified.append(item)
            continue

        work, score = match
        venue = openalex_venue(work)
        year = as_int(work.get("publication_year"))
        doi = normalize_doi(work.get("doi"))
        landing_url = openalex_landing_url(work)
        open_access = work.get("open_access") or {}
        oa_url = trim(open_access.get("oa_url"))

        if doi and not trim(item.get("doi")):
            item["doi"] = doi
        if year and (not as_int(item.get("year")) or as_int(item.get("year")) < 1900):
            item["year"] = year
        if venue and not trim(item.get("venue")):
            item["venue"] = venue
        if landing_url and (not trim(item.get("url")) or "scholar.google.com" in trim(item.get("url"))):
            item["url"] = landing_url
        if oa_url.lower().endswith(".pdf") and not trim(item.get("pdf_link")):
            item["pdf_link"] = oa_url
        if score >= OPENALEX_ABSTRACT_MIN_SCORE and not is_usable_description(item.get("abstract"), title):
            abstract = openalex_abstract(work)
            if is_usable_description(abstract, title):
                item["abstract"] = abstract

        item["metadata_verified"] = {
            "source": "openalex",
            "status": "matched",
            "score": round(score, 3),
            "openalex_id": openalex_work_url(trim(work.get("id"))),
            "matched_title": trim(work.get("title")),
            "at": utc_now(),
        }
        verified.append(item)
    return verified


def thumbnail_exists(thumbnail: str) -> bool:
    path = trim(thumbnail)
    if not path:
        return False
    if path.startswith("http://") or path.startswith("https://"):
        return True
    if path.startswith("./"):
        path = path[2:]
    return (ROOT / path).exists()


def audit_publications(
    publications: List[Dict[str, Any]],
    *,
    members: List[LabMember],
    allowed_categories: Dict[str, str],
) -> Dict[str, Any]:
    member_names = {member.name for member in members}
    allowed = set(allowed_categories.keys())
    issues = []
    summary = {
        "total": len(publications),
        "curated": 0,
        "needs_review": 0,
        "missing_year": 0,
        "missing_venue": 0,
        "missing_categories": 0,
        "missing_source_members": 0,
        "only_scholar_link": 0,
        "broken_thumbnails": 0,
        "default_thumbnails": 0,
        "contour_cards": 0,
        "papers_to_recheck": 0,
    }

    for pub in publications:
        pub_issues = []
        title = trim(pub.get("title"))
        year = as_int(pub.get("year"))
        venue = trim(pub.get("venue"))
        categories = pub.get("categories") or []
        source_members = pub.get("source_members") or []
        thumbnail = trim(pub.get("thumbnail"))

        if pub.get("curated"):
            summary["curated"] += 1
        else:
            summary["needs_review"] += 1
            pub_issues.append("needs_review")
        if not title:
            pub_issues.append("missing_title")
        if not year:
            summary["missing_year"] += 1
            pub_issues.append("missing_year")
        if not venue:
            summary["missing_venue"] += 1
            pub_issues.append("missing_venue")
        if not categories:
            summary["missing_categories"] += 1
            pub_issues.append("missing_categories")
        invalid_categories = [c for c in categories if c not in allowed]
        if invalid_categories:
            pub_issues.append(f"invalid_categories:{','.join(invalid_categories)}")
        if not source_members:
            summary["missing_source_members"] += 1
            pub_issues.append("missing_source_members")
        invalid_members = [m for m in source_members if m not in member_names]
        if invalid_members:
            pub_issues.append(f"invalid_source_members:{','.join(invalid_members)}")
        if thumbnail in ("", DEFAULT_THUMBNAIL, f"./{DEFAULT_THUMBNAIL}"):
            summary["default_thumbnails"] += 1
        if thumbnail and not thumbnail_exists(thumbnail):
            summary["broken_thumbnails"] += 1
            pub_issues.append("broken_thumbnail")

        if trim(pub.get("thumbnail_source")) == "card":
            summary["contour_cards"] += 1
        if not trim(pub.get("doi")) and not trim(pub.get("pdf_link")) and "scholar.google." in trim(pub.get("url")):
            summary["only_scholar_link"] += 1

        title_lower = title.lower()
        if "Chenjun Li" in source_members and ((year and year < 2024) or "visiopath" in title_lower or len(source_members) == 1):
            summary["papers_to_recheck"] += 1
            pub_issues.append("recheck")

        if pub_issues:
            issues.append({
                "id": trim(pub.get("id")),
                "title": title,
                "issues": pub_issues,
            })

    duplicate_keys = {}
    for pub in publications:
        key = canonical_duplicate_key(trim(pub.get("title")))
        duplicate_keys.setdefault(key, []).append(trim(pub.get("title")))
    duplicates = [titles for titles in duplicate_keys.values() if len(titles) > 1]
    summary["duplicate_title_groups"] = len(duplicates)

    return {
        "generated_at": utc_now(),
        "summary": summary,
        "issues": issues,
        "duplicate_groups": duplicates,
    }


def absolute_url(url: str, base_url: str) -> str:
    if not url:
        return ""
    return urljoin(base_url, url)


def uses_default_thumbnail(pub: Dict[str, Any]) -> bool:
    thumbnail = trim(pub.get("thumbnail"))
    return thumbnail in ("", DEFAULT_THUMBNAIL, f"./{DEFAULT_THUMBNAIL}")


def uses_auto_thumbnail(pub: Dict[str, Any]) -> bool:
    return trim(pub.get("thumbnail_source")) in AUTO_THUMBNAIL_SOURCES


def should_refresh_thumbnail(pub: Dict[str, Any], *, overwrite: bool, refresh_auto_thumbnails: bool) -> bool:
    source = trim(pub.get("thumbnail_source"))
    if source == "figure" or (source == "card" and pub.get("curated")):  # Picked by hand.
        return False
    return (
        overwrite
        or uses_default_thumbnail(pub)
        or source == "card"  # The PDF may be known by now.
        or (refresh_auto_thumbnails and uses_auto_thumbnail(pub))
    )


def arxiv_pdf_url(url: str) -> str:
    parsed = urlparse(url)
    if "arxiv.org" not in parsed.netloc:
        return ""
    path = parsed.path
    if path.startswith("/pdf/"):
        return url
    if path.startswith("/abs/"):
        paper_id = path.removeprefix("/abs/").strip("/")
        return f"https://arxiv.org/pdf/{paper_id}"
    return ""


def find_pdf_link(pub: Dict[str, Any], *, request_delay: float = 0.0) -> str:
    existing = trim(pub.get("pdf_link"))
    if existing:
        return existing

    url = trim(pub.get("url"))
    if url.lower().endswith(".pdf"):
        return url

    arxiv = arxiv_pdf_url(url)
    if arxiv:
        return arxiv

    candidates = [trim(pub.get("scholar_link")), url]
    for candidate in candidates:
        if not candidate:
            continue
        target = candidate
        if candidate.startswith("/"):
            target = urljoin("https://scholar.google.com", candidate)
        if "scholar.google." in urlparse(target).netloc:
            continue
        html = fetch_html(target)
        if request_delay:
            time.sleep(request_delay)
        if not html:
            continue
        soup = BeautifulSoup(html, "html.parser")
        for meta in soup.select("meta[content]"):
            key = " ".join(
                trim(meta.get(attr)).lower()
                for attr in ["name", "property"]
                if trim(meta.get(attr))
            )
            content = trim(meta.get("content"))
            if content and key in {"citation_pdf_url", "dc.identifier", "eprints.document_url"}:
                absolute = absolute_url(content, target)
                if absolute.lower().endswith(".pdf") or "pdf" in absolute.lower():
                    return absolute
        parsed_target = urlparse(target)
        if "openreview.net" in parsed_target.netloc and "id=" in parsed_target.query:
            return f"https://openreview.net/pdf?{parsed_target.query}"
        for link in soup.select("a[href]"):
            href = link.get("href", "")
            text = link.get_text(" ", strip=True).lower()
            absolute = absolute_url(href, target)
            if absolute.lower().endswith(".pdf") or "pdf" in text:
                return absolute
    return ""


def valid_cached_pdf(path: Path) -> bool:
    if not path.is_file() or not 5 < path.stat().st_size <= MAX_PDF_BYTES:
        return False
    with path.open("rb") as f:
        if f.read(5) != b"%PDF-":
            return False
        f.seek(max(0, path.stat().st_size - 1024))
        return b"%%EOF" in f.read()


def download_pdf(url: str, path: Path) -> bool:
    if not url:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    if valid_cached_pdf(path):
        return True
    tmp = None
    try:
        fd, name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".part", dir=path.parent)
        tmp = Path(name)
        # Never expose a partial file as a reusable PDF cache entry.
        with os.fdopen(fd, "wb") as f, requests.get(
            url, headers=REQUEST_HEADERS, timeout=45, stream=True
        ) as response:
            response.raise_for_status()
            total = 0
            for chunk in response.iter_content(chunk_size=8192):
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_PDF_BYTES:
                    raise RuntimeError(f"PDF exceeds max size: {url}")
                f.write(chunk)
        if not valid_cached_pdf(tmp):
            raise RuntimeError(f"downloaded content is not a PDF: {url}")
        tmp.replace(path)
        return True
    except Exception as exc:
        print(f"warn: failed to download PDF {url}: {exc}", file=sys.stderr)
        return False
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def pdf_cache_path(pub: Dict[str, Any]) -> Path:
    title = trim(pub.get("title")) or trim(pub.get("id")) or "publication"
    digest = hashlib.sha1(title.encode("utf-8")).hexdigest()[:10]
    return PDF_CACHE_DIR / f"{slugify(title, 70)}_{digest}.pdf"


def read_paper(path: Path, title: str, max_pages: int = 6) -> str:
    """Text of the first pages, or nothing when the file is another paper."""
    try:
        with paper_figures.pymupdf.open(path) as doc:
            if not paper_figures.is_paper(doc, title):
                print(f"warn: discarded a PDF that is not {title[:80]!r}", file=sys.stderr)
                path.unlink()
                return ""
            text = " ".join(doc[index].get_text("text") for index in range(min(max_pages, doc.page_count)))
        return re.sub(r"\s+", " ", text).strip()
    except Exception as exc:
        print(f"warn: failed to extract text from {path}: {exc}", file=sys.stderr)
        return ""


def make_thumbnail(pub: Dict[str, Any], pdf_path: Optional[Path], *, fallback: bool) -> Dict[str, str]:
    """Save a whole figure from the paper, or a contour card, and return the fields to update."""
    pub_id = publication_id(pub)
    try:
        image, source = (paper_figures.figure_thumbnail(pdf_path) if pdf_path else None), "auto-figure"
        if image is None:
            # A card never replaces a figure that was found earlier.
            if not fallback or trim(pub.get("thumbnail_source")) == "auto-figure":
                return {}
            image, source = paper_figures.contour_card(pub_id), "card"
        path = THUMB_DIR / f"{pub_id}.webp"
        paper_figures.save(image, path)
        return {"thumbnail": path.relative_to(ROOT).as_posix(), "thumbnail_source": source}
    except Exception as exc:
        print(f"warn: no thumbnail for {pub_id}: {exc}", file=sys.stderr)
        return {}


def openai_chat_json(prompt: str, *, model: str) -> Optional[Dict[str, Any]]:
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        print("warn: OPENAI_API_KEY is not set; skipping LLM enrichment", file=sys.stderr)
        return None

    base_url = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    endpoint = f"{base_url}/chat/completions"
    payload = {
        "model": model,
        "temperature": 0.1,
        "response_format": {"type": "json_object"},
        "messages": [
            {
                "role": "system",
                "content": (
                    "You enrich publication metadata for a medical AI lab website. "
                    "Return concise, factual JSON only."
                ),
            },
            {"role": "user", "content": prompt},
        ],
    }
    try:
        response = requests.post(
            endpoint,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=payload,
            timeout=60,
        )
        response.raise_for_status()
        content = response.json()["choices"][0]["message"]["content"]
        return json.loads(content)
    except Exception as exc:
        print(f"warn: LLM enrichment failed: {exc}", file=sys.stderr)
        return None


def build_llm_prompt(pub: Dict[str, Any], text: str, allowed_categories: Dict[str, str]) -> str:
    clipped_text = text[:12000]
    allowed = ", ".join(f"{key}={label}" for key, label in allowed_categories.items())
    return (
        "Enrich this publication for a lab website.\n"
        f"Allowed categories: {allowed}\n\n"
        "Return JSON with exactly these keys:\n"
        "- summary: 1-2 sentences, plain English, no hype\n"
        "- categories: array of allowed category keys only\n"
        "- primary_category: one allowed category key, preferably the best category\n"
        "- tags: 3-8 short technical tags\n"
        "- modality: short string or empty string\n"
        "- task: short string or empty string\n\n"
        f"Title: {trim(pub.get('title'))}\n"
        f"Authors: {trim(pub.get('authors'))}\n"
        f"Venue: {trim(pub.get('venue'))}\n"
        f"Year: {trim(pub.get('year'))}\n"
        f"Existing abstract: {trim(pub.get('abstract'))}\n\n"
        f"Paper text excerpt:\n{clipped_text}"
    )


def sanitize_llm_result(result: Dict[str, Any], allowed_categories: Dict[str, str]) -> Dict[str, Any]:
    allowed = set(allowed_categories.keys())
    categories = [
        c for c in result.get("categories", [])
        if isinstance(c, str) and c in allowed
    ]
    primary = result.get("primary_category")
    if primary not in allowed:
        primary = categories[0] if categories else None
    tags = [
        str(t).strip()
        for t in result.get("tags", [])
        if str(t).strip()
    ][:8]
    return {
        "summary": trim(result.get("summary"))[:700],
        "categories": categories,
        "primary_category": primary,
        "tags": tags,
        "modality": trim(result.get("modality"))[:120],
        "task": trim(result.get("task"))[:120],
    }


def enrich_publication(
    pub: Dict[str, Any],
    *,
    categories: Dict[str, str],
    download_pdfs: bool,
    fallback_thumbnails: bool,
    use_llm: bool,
    model: str,
    request_delay: float,
    overwrite: bool,
    refresh_auto_thumbnails: bool,
) -> Dict[str, Any]:
    enriched = dict(pub)
    title = trim(enriched.get("title"))
    pdf_path: Optional[Path] = None
    pdf_text = ""
    if download_pdfs:
        pdf_link = find_pdf_link(enriched, request_delay=request_delay)
        path = pdf_cache_path(enriched)
        # Landing pages can lead to another paper. Keep nothing from those.
        if pdf_link and download_pdf(pdf_link, path):
            pdf_text = read_paper(path, title)
        if pdf_text:
            pdf_path = path
            if not enriched.get("curated"):
                enriched["pdf_link"] = pdf_link

    if should_refresh_thumbnail(enriched, overwrite=overwrite, refresh_auto_thumbnails=refresh_auto_thumbnails):
        enriched.update(make_thumbnail(enriched, pdf_path, fallback=fallback_thumbnails))
    if enriched.get("curated"):
        return enriched

    source_text = " ".join(
        part for part in [title, trim(enriched.get("abstract")), trim(enriched.get("summary")), pdf_text] if part
    )
    if pdf_text and (overwrite or not trim(enriched.get("abstract"))):
        # Without an "Abstract" heading the first sentences are
        # often the journal header; keep them only if readable.
        candidate = clean_extracted_text(extract_abstract_section(pdf_text) or first_sentences(pdf_text, max_chars=1200))
        if is_usable_description(candidate, title):
            enriched["abstract"] = candidate

    llm_result: Optional[Dict[str, Any]] = None
    if use_llm and source_text:
        prompt = build_llm_prompt(enriched, source_text, categories)
        llm_result = openai_chat_json(prompt, model=model)

    if llm_result:
        clean = sanitize_llm_result(llm_result, categories)
        if clean["summary"] and (overwrite or not trim(enriched.get("summary"))):
            enriched["summary"] = clean["summary"]
        if clean["categories"] and (overwrite or not enriched.get("categories")):
            enriched["categories"] = clean["categories"]
        if clean["primary_category"] and (overwrite or not enriched.get("primary_category")):
            enriched["primary_category"] = clean["primary_category"]
        if clean["tags"]:
            enriched["llm_tags"] = clean["tags"]
        if clean["modality"]:
            enriched["modality"] = clean["modality"]
        if clean["task"]:
            enriched["task"] = clean["task"]
    else:
        inferred = keyword_categories(source_text)
        if inferred and (overwrite or not enriched.get("categories")):
            enriched["categories"] = inferred
        if not trim(enriched.get("summary")):
            # Only a real abstract makes a summary; the title alone would be
            # repeated under itself on the publication list.
            enriched["summary"] = first_sentences(trim(enriched.get("abstract")))

    categories_list = enriched.get("categories") or []
    if categories_list and not enriched.get("primary_category"):
        enriched["primary_category"] = categories_list[0]
    return enriched


def enrich_publications(
    publications: List[Dict[str, Any]],
    *,
    categories: Dict[str, str],
    args: argparse.Namespace,
) -> List[Dict[str, Any]]:
    enriched: List[Dict[str, Any]] = []
    limit = args.limit if args.limit and args.limit > 0 else None
    enriched_count = 0

    for pub in publications:
        # Nothing is taken from the PDF of a checked paper except a missing picture.
        should_enrich = not pub.get("curated") or should_refresh_thumbnail(
            pub, overwrite=args.overwrite, refresh_auto_thumbnails=args.refresh_auto_thumbnails
        )
        if args.only_representative and not pub.get("representative"):
            should_enrich = False
        if args.only_missing_thumbnails:
            if not (
                uses_default_thumbnail(pub)
                or (args.refresh_auto_thumbnails and uses_auto_thumbnail(pub))
            ):
                should_enrich = False
        if limit is not None and enriched_count >= limit:
            should_enrich = False
        if should_enrich:
            enriched_count += 1
            print(f"enrich: {enriched_count} {trim(pub.get('title'))[:90]}")
            enriched.append(
                enrich_publication(
                    pub,
                    categories=categories,
                    download_pdfs=args.download_pdfs,
                    fallback_thumbnails=args.fallback_thumbnails,
                    use_llm=args.llm,
                    model=args.openai_model,
                    request_delay=args.request_delay,
                    overwrite=args.overwrite,
                    refresh_auto_thumbnails=args.refresh_auto_thumbnails,
                )
            )
        else:
            enriched.append(pub)
    return enriched


def score_publication(pub: Dict[str, Any]) -> Tuple[int, int, int]:
    year = as_int(pub.get("year"))
    citations = as_int(pub.get("citations"))
    has_thumbnail = 1 if trim(pub.get("thumbnail")) not in ("", DEFAULT_THUMBNAIL, f"./{DEFAULT_THUMBNAIL}") else 0
    return (citations, year, has_thumbnail)


def mark_representative_publications(
    publications: List[Dict[str, Any]],
    members: List[LabMember],
    *,
    per_member: int = 3,
    max_featured: int = 10,
) -> List[Dict[str, Any]]:
    publications = apply_promotion_overrides(publications)
    by_member = {member.name: [] for member in members}
    for pub in publications:
        for member_name in pub.get("source_members") or []:
            if member_name in by_member:
                by_member[member_name].append(pub)

    representative_ids = set()
    representative_for: Dict[str, List[str]] = {}
    for member_name, pubs in by_member.items():
        include_ids = MANUAL_REPRESENTATIVE_INCLUDES.get(member_name, [])
        exclude_ids = set(MANUAL_REPRESENTATIVE_EXCLUDES.get(member_name, []))
        by_id = {publication_id(pub): pub for pub in pubs}
        selected: List[Dict[str, Any]] = []
        selected_ids = set()
        for pub_id in include_ids:
            if pub_id in by_id and pub_id not in exclude_ids:
                selected.append(by_id[pub_id])
                selected_ids.add(pub_id)
        if len(selected) > per_member:
            selected = selected[:per_member]
            selected_ids = {publication_id(pub) for pub in selected}
        for pub in sorted(pubs, key=score_publication, reverse=True):
            if len(selected) >= per_member:
                break
            pub_id = publication_id(pub)
            if pub_id in selected_ids or pub_id in exclude_ids:
                continue
            selected.append(pub)
            selected_ids.add(pub_id)
        for pub in selected:
            pub_id = publication_id(pub)
            representative_ids.add(pub_id)
            representative_for.setdefault(pub_id, []).append(member_name)

    for pub in publications:
        pub_id = publication_id(pub)
        if pub_id in representative_ids:
            pub["representative"] = True
            pub["representative_for"] = sorted(representative_for.get(pub_id, []))
        elif "representative" in pub:
            pub["representative"] = False
            pub.pop("representative_for", None)

    # PROMOTION_OVERRIDES alone decides on the homepage strip. Only an empty list is filled by citations.
    featured: List[str] = []
    if not PROMOTION_OVERRIDES:
        candidates = [
            pub for pub in publications
            if (pub.get("featured") or pub.get("representative"))
            and publication_id(pub) not in DEPRIORITIZED_FEATURED_IDS
        ]
        featured = [publication_id(pub) for pub in sorted(candidates, key=score_publication, reverse=True)[:max_featured]]
    for pub in publications:
        pub["featured"] = publication_id(pub) in featured
        pub["featuredOrder"] = featured.index(publication_id(pub)) if pub["featured"] else 999
    return apply_promotion_overrides(publications)


def build_output(
    source: Dict[str, Any],
    publications: List[Dict[str, Any]],
    *,
    config: Dict[str, Any],
    scholar_refreshed: bool = False,
) -> Dict[str, Any]:
    output = dict(source)
    # This field is displayed as the Scholar citation refresh date. Local audits
    # and thumbnail work must not claim that Scholar was contacted.
    if scholar_refreshed:
        output["last_updated"] = utc_now()
    output["categories"] = config.get("categories") or source.get("categories") or {}
    output["publications"] = publications
    output["automation"] = {
        "pipeline": "scripts/research_pipeline.py",
        "updated_at": utc_now(),
        "members_config": str(DEFAULT_CONFIG.relative_to(ROOT)),
    }
    return output


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Collect and enrich lab publications.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--preview-output", type=Path, default=DEFAULT_PREVIEW)
    parser.add_argument("--audit-output", type=Path, default=ROOT / "data" / "publications.audit.json")
    parser.add_argument("--collect-scholar", action="store_true", help="Collect publications from configured Google Scholar profiles.")
    parser.add_argument("--normalize", action="store_true", help="Normalize members, categories, duplicates, and site-facing metadata.")
    parser.add_argument("--verify-openalex", action="store_true", help="Verify/fill DOI, venue, year, and URL metadata using OpenAlex title matching.")
    parser.add_argument("--audit", action="store_true", help="Write a publication quality audit report.")
    parser.add_argument("--enrich", action="store_true", help="Enrich publication metadata.")
    parser.add_argument("--representative", action="store_true", help="Mark representative publications per lab member.")
    parser.add_argument("--download-pdfs", action="store_true", help="Find/download PDFs and extract text/images.")
    parser.add_argument("--fallback-thumbnails", action="store_true", help="Draw a contour card for papers without a usable figure.")
    parser.add_argument("--only-representative", action="store_true", help="Only enrich publications marked as representative.")
    parser.add_argument("--only-missing-thumbnails", action="store_true", help="Only enrich publications that still use the default thumbnail.")
    parser.add_argument("--refresh-auto-thumbnails", action="store_true", help="Refresh thumbnails previously generated by this pipeline while preserving manual thumbnails.")
    parser.add_argument("--llm", action="store_true", help="Use an OpenAI-compatible chat completion API for summaries/tags.")
    parser.add_argument("--write", action="store_true", help="Write to --output instead of preview output.")
    parser.add_argument("--overwrite", action="store_true", help="Overwrite existing fields when enrichment finds better values.")
    parser.add_argument("--limit", type=int, default=0, help="Only enrich the first N publications; 0 means all.")
    parser.add_argument("--member", default="", help="Restrict Scholar collection to one member name or Scholar ID.")
    parser.add_argument("--max-pages", type=int, default=10, help="Read at most this many pages of each Scholar profile. It ends earlier with the profile.")
    parser.add_argument("--page-size", type=int, default=100)
    parser.add_argument("--request-delay", type=float, default=REQUEST_DELAY_SECONDS)
    parser.add_argument("--openai-model", default=os.getenv("OPENAI_MODEL", "gpt-4o-mini"))
    args = parser.parse_args()
    if args.limit < 0 or args.max_pages < 1 or not 1 <= args.page_size <= 100:
        parser.error("--limit must be nonnegative, --max-pages positive, and --page-size between 1 and 100")
    if not math.isfinite(args.request_delay) or args.request_delay < 0:
        parser.error("--request-delay must be finite and nonnegative")
    if any([args.download_pdfs, args.fallback_thumbnails, args.llm,
            args.only_representative, args.only_missing_thumbnails, args.refresh_auto_thumbnails]) and not args.enrich:
        parser.error("enrichment options require --enrich")
    target = (args.output if args.write else args.preview_output).resolve()
    if not args.write and target in {args.input.resolve(), args.output.resolve(), DEFAULT_OUTPUT.resolve()}:
        parser.error("overwriting publication data requires --write; choose a separate --preview-output")
    if target == args.config.resolve():
        parser.error("output must not overwrite the lab member configuration")
    if args.audit and args.audit_output.resolve() in {target, args.input.resolve(), args.output.resolve(), args.config.resolve(), DEFAULT_OUTPUT.resolve()}:
        parser.error("--audit-output must be separate from publication data and configuration")
    return args


def main() -> int:
    args = parse_args()
    if args.write and args.output.exists() and args.input.stat().st_mtime < args.output.stat().st_mtime:
        raise SystemExit(f"{args.input.name} is older than {args.output.name}, so newer changes would be lost. Collect the papers again first.")
    config = load_json(args.config)
    source = load_json(args.input)
    categories = config.get("categories") or source.get("categories") or {}
    members = load_members(config)
    aliases, left_out = load_registry(REGISTRY_PATH)
    publications = list(source.get("publications", []))
    # A title in same_paper is no paper of its own, also in a preview from before it was added there.
    ids = {publication_id(pub) for pub in publications}
    for pub in publications[:]:
        twin = aliases.get(normalize_title(trim(pub.get("title"))))
        if twin in ids and twin != publication_id(pub):
            print(f"left out: {trim(pub.get('title'))} (another title of {twin})")
            publications = [other for other in publications if other is not pub]

    if not any([
        args.collect_scholar,
        args.enrich,
        args.representative,
        args.normalize,
        args.verify_openalex,
        args.audit,
    ]):
        print("Nothing to do. Use --collect-scholar, --normalize, --verify-openalex, --audit, --enrich, and/or --representative.")
        return 2

    scholar_refreshed = False
    if args.collect_scholar:
        unread: List[str] = []
        incoming = collect_from_scholar(
            members,
            max_pages=args.max_pages,
            page_size=args.page_size,
            request_delay=args.request_delay,
            member_filter=args.member or None,
            unread=unread,
        )
        before = len(publications)
        # The date on the page stands for all citation counts, so it only moves when every profile was read.
        if unread:
            print(f"warn: not read or only in part: {', '.join(unread)}. The date on the page stays as it is.", file=sys.stderr)
        scholar_refreshed = bool(incoming) and not unread
        publications = merge_publications(
            publications, incoming, overwrite=args.overwrite, aliases=aliases, left_out=left_out, complete=scholar_refreshed
        )
        print(f"merge: {before} existing + {len(incoming)} collected -> {len(publications)} total")

    if args.normalize:
        before = len(publications)
        publications = normalize_publication_records(
            publications,
            members=members,
            allowed_categories=categories,
            left_out=left_out,
        )
        print(f"normalize: {before} -> {len(publications)} site publications")

    if args.verify_openalex:
        publications = verify_publications_with_openalex(
            publications,
            request_delay=args.request_delay,
            limit=args.limit,
        )
        if args.normalize:
            publications = normalize_publication_records(
                publications,
                members=members,
                allowed_categories=categories,
                left_out=left_out,
            )

    if args.representative:
        publications = mark_representative_publications(publications, members)

    if args.enrich:
        publications = enrich_publications(publications, categories=categories, args=args)
        if args.normalize:
            publications = normalize_publication_records(
                publications,
                members=members,
                allowed_categories=categories,
                left_out=left_out,
            )

    for pub in publications:
        if not pub.get("source_members"):
            print(f"no lab member among the authors: {publication_id(pub)} {trim(pub.get('title'))}")

    output = build_output(source, publications, config=config, scholar_refreshed=scholar_refreshed)
    target = args.output if args.write else args.preview_output
    write_json_atomic(target, output)
    print(f"wrote: {target.relative_to(ROOT) if target.is_relative_to(ROOT) else target}")
    if args.audit:
        report = audit_publications(
            output.get("publications", []),
            members=members,
            allowed_categories=categories,
        )
        write_json_atomic(args.audit_output, report)
        print(f"audit: {args.audit_output.relative_to(ROOT) if args.audit_output.is_relative_to(ROOT) else args.audit_output}")
    if not args.write:
        print("dry-run: production data/publications.json was not modified. Re-run with --write to publish.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
