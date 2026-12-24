"""Mistakes that are easy to make when a member, a paper or a text changes."""
import json
import re
import unittest
from collections import Counter
from html import unescape
from urllib.parse import parse_qs, urlsplit

from PIL import Image

from test_site import ORIGIN, PAGES, ROOT, Markup


def read(name):
    return (ROOT / name).read_text(encoding="utf-8")


def block(text, start, end):
    """The part of a page between two marks, without the spaces between tags."""
    part = text[text.index(start):]
    return re.sub(r">\s+<", "><", part[: part.index(end) + len(end)]).strip()


class UpkeepTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = json.loads(read("data/publications.json"))
        cls.papers = cls.data["publications"]
        cls.config = json.loads(read("data/lab_members.json"))
        cls.members = {member["name"] for member in cls.config["members"]}

    def test_every_member_and_page_is_listed_everywhere(self):
        names = re.search(r"const LAB_MEMBERS = \[(.*?)\]", read("js/publications.js"), re.S)[1]
        self.assertEqual(set(re.findall(r'"([^"]+)"', names)), self.members, "LAB_MEMBERS in js/publications.js and data/lab_members.json")
        pages = {page.relative_to(ROOT).as_posix() for page in PAGES}
        listed = re.search(r"const SEARCH_PAGES = \[(.*?)\]", read("js/main.js"), re.S)[1]
        self.assertEqual(set(re.findall(r'"([^"]+)"', listed)), pages, "SEARCH_PAGES in js/main.js")
        linked = {link["href"] for tag, link in Markup(read("team.html")).elements if tag == "a" and link.get("class") == "team-card"}
        self.assertEqual({page for page in pages if page.startswith("team_members_subpage/")} - linked, set(), "no card in team.html")
        shown = set(re.findall(r'class="team-card".*?<h3>(.*?)</h3>', read("team.html"), re.S))
        self.assertEqual(shown, self.members, "names in team.html and data/lab_members.json")

    def test_links_to_the_publication_list_find_something(self):
        titles = {paper["title"].casefold() for paper in self.papers}
        for page in PAGES:
            for tag, link in Markup(page.read_text(encoding="utf-8")).elements:
                query = parse_qs(urlsplit(link.get("href", "")).query) if "research.html?" in link.get("href", "") else {}
                with self.subTest(page=page.name, link=link.get("href")):
                    for name in query.get("member", []):
                        self.assertIn(name, self.members)
                    for topic in query.get("filter", []):
                        self.assertIn(topic, {"code", *self.data["categories"]})
                    for text in query.get("q", []):
                        self.assertTrue(any(text.casefold() in title for title in titles), "no paper has this title")

    def test_each_page_describes_itself(self):
        for page in PAGES:
            text = page.read_text(encoding="utf-8")
            elements = Markup(text).elements
            meta = {a.get("property") or a.get("name"): a.get("content") for tag, a in elements if tag == "meta"}
            title = unescape(re.search(r"<title>(.*?)</title>", text)[1])
            canonical = next(a["href"] for tag, a in elements if a.get("rel") == "canonical")
            with self.subTest(page=page.name):
                self.assertEqual(meta.get("og:url"), canonical)
                self.assertEqual(meta.get("og:title"), title)
                self.assertEqual(meta.get("og:description"), meta.get("description"))
                for picture in filter(None, (meta.get("og:image"), meta.get("twitter:image"))):
                    self.assertTrue((ROOT / picture.removeprefix(ORIGIN + "/")).is_file(), picture)
                if page.parent != ROOT:
                    self.assertIn(re.search(r"<h1[^>]*>(.*?)</h1>", text)[1], title)
        titles = Counter(re.search(r"<title>(.*?)</title>", page.read_text(encoding="utf-8"))[1] for page in PAGES)
        self.assertEqual([title for title, count in titles.items() if count > 1], [])

    def test_photos_have_the_proportions_written_in_the_page(self):
        for page in PAGES:
            for tag, a in Markup(page.read_text(encoding="utf-8")).elements:
                if tag != "img" or not a.get("src") or urlsplit(a["src"]).scheme:
                    continue
                with self.subTest(page=page.name, picture=a["src"]), Image.open(page.parent / a["src"]) as image:
                    self.assertAlmostEqual(int(a["width"]) / int(a["height"]), image.width / image.height, delta=0.02)

    def test_shared_parts_are_the_same_on_every_page(self):
        clean = lambda html: re.sub(r' (?:aria-current="page"|hidden)|\.\./|\s+(?=href)|(?<=\s)\s+', "", html)
        header = clean(block(read("components/header.html"), "<header", "</header>"))
        for page in PAGES:
            with self.subTest(page=page.name):
                self.assertEqual(clean(block(page.read_text(encoding="utf-8"), "<header", "</header>")), header)
        partners = [re.findall(r'<a href="([^"]+)" class="collab-item".*?<h3>(.*?)</h3>\s*<p>(.*?)</p>', read(name), re.S) for name in ("team.html", "research.html")]
        self.assertTrue(partners[0])
        self.assertEqual(*partners, "collaborators in team.html and research.html")
        parts = lambda name: [(tag, sorted(a.items())) for tag, a in Markup(re.search(r'<form[^>]*id="contact-form".*?</form>', read(name), re.S)[0]).elements]
        self.assertEqual(parts("index.html"), parts("join_us.html"), "contact form")
        self.assertEqual(parts("index.html"), parts("contact.html"), "contact form")
        self.assertEqual(self.config["categories"], self.data["categories"], "topics in data/lab_members.json and data/publications.json")
        # The page has no button for these two on purpose, see UNFILTERED_CATEGORIES in js/publications.js.
        topics = {topic: name for topic, name in self.data["categories"].items() if topic not in ("other", "remote-sensing")}
        buttons = dict(re.findall(r'<button[^>]*data-filter="([^"]+)"[^>]*>(.*?)</button>', read("research.html")))
        self.assertEqual(buttons, {"all": "All", **topics, "code": "Code &amp; data"}, "topic buttons in research.html")

    def test_stylesheets_close_every_bracket(self):
        # A browser does not report a missing bracket. It drops or changes the rules that follow.
        for sheet in sorted((ROOT / "css").glob("*.css")):
            rules = re.sub(r"/\*.*?\*/|\"[^\"]*\"", "", sheet.read_text(encoding="utf-8"), flags=re.S)
            with self.subTest(sheet=sheet.name):
                self.assertEqual(rules.count("{"), rules.count("}"))

    def test_papers_are_complete_and_listed_once(self):
        for paper in self.papers:
            with self.subTest(id=paper["id"], title=paper["title"][:60]):
                self.assertNotRegex(paper["title"], r"</?\w|&\w+;", "write the title as plain text")
                self.assertTrue(paper["authors"] and isinstance(paper["authors"], str), "authors")
                self.assertGreaterEqual(paper.get("citations") or 0, 0)
                self.assertTrue(isinstance(paper["year"], int) and 1990 < paper["year"] < 2100, "year")
                self.assertIn(paper["primary_category"], paper["categories"])
                self.assertIn(paper["thumbnail_source"], ("figure", "auto-figure", "card"))
                self.assertRegex(paper.get("doi") or "10.1/x", r"^10\.\d+/\S+$")
                for key in ("url", "pdf_link", "demo_url"):
                    self.assertRegex(paper.get(key) or "https://x", r"^https?://\S+$", key)
        for key in ("title", "doi"):
            seen = Counter(re.sub(r"\W+", " ", paper.get(key) or "").casefold().strip() for paper in self.papers)
            self.assertEqual([value for value, count in seen.items() if value and count > 1], [], f"two papers with one {key}")

    def test_the_registry_and_the_banner_name_existing_papers(self):
        registry = json.loads(read("data/publication_registry.json"))
        ids = {paper["id"] for paper in self.papers}
        self.assertEqual(set(registry["same_paper"]) - ids, set())
        self.assertTrue(all(isinstance(titles, list) for titles in registry["same_paper"].values()), "same_paper needs a list of titles")
        plain = lambda title: re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()
        hidden = {plain(entry["title"]) for entry in registry["left_out"]}
        self.assertEqual([paper["title"] for paper in self.papers if plain(paper["title"]) in hidden], [], "left out, but still in data/publications.json")
        other = {plain(title) for titles in registry["same_paper"].values() for title in titles}
        self.assertEqual([paper["title"] for paper in self.papers if plain(paper["title"]) in other], [], "another title of a known paper, but still a record of its own")
        banner = read("js/featured-publications.js")
        chosen = re.findall(r'"([^"]+)"', re.search(r"const HERO_PUBLICATION_IDS = \[(.*?)\];", banner, re.S)[1])
        self.assertEqual(set(chosen) - ids, set())
        for name in ("HERO_IMAGE_SETS", "HERO_TEASERS"):
            keys = re.findall(r"^  (\w+):", re.search(rf"const {name} = \{{(.*?)\n\}};", banner, re.S)[1], re.M)
            self.assertEqual(set(chosen) - set(keys), set(), name)


if __name__ == "__main__":
    unittest.main()
