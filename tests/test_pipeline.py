"""Offline regression checks for publication output and download integrity."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import research_pipeline as pipeline


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lab-web-tests-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def response(self, chunks):
        response = MagicMock()
        response.__enter__.return_value = response
        response.iter_content.return_value = iter(chunks)
        return response

    def test_atomic_write_preserves_old_data_on_serialization_failure(self):
        path = self.root / "publications.json"
        path.write_text('{"original": true}\n')
        with self.assertRaises(ValueError):
            pipeline.write_json_atomic(path, {"bad": float("nan")})
        self.assertEqual(json.loads(path.read_text()), {"original": True})
        self.assertEqual(list(self.root.iterdir()), [path])

    def test_concurrent_atomic_writes_produce_one_complete_document(self):
        path = self.root / "publications.json"
        path.write_text("{}")
        path.chmod(0o640)
        def write(index):
            pipeline.write_json_atomic(path, {"index": index, "values": [index] * 1000})
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(write, range(20)))
        data = json.loads(path.read_text())
        self.assertEqual(data["values"], [data["index"]] * 1000)
        self.assertEqual(path.stat().st_mode & 0o777, 0o640)
        self.assertEqual(list(self.root.iterdir()), [path])

    def test_corrupt_nonempty_pdf_cache_is_replaced(self):
        path = self.root / "paper.pdf"
        path.write_bytes(b"<html>rate limited</html>")
        with patch.object(pipeline.requests, "get", return_value=self.response([b"%PDF-1.7\nbody\n%%EOF"])) as get:
            self.assertTrue(pipeline.download_pdf("https://example.org/paper.pdf", path))
            get.assert_called_once()
        self.assertTrue(path.read_bytes().startswith(b"%PDF-"))
        self.assertEqual(list(self.root.iterdir()), [path])

    def test_legacy_truncated_pdf_cache_is_not_reused(self):
        path = self.root / "paper.pdf"
        path.write_bytes(b"%PDF-1.7\ninterrupted download")
        with patch.object(pipeline.requests, "get", return_value=self.response([b"%PDF-1.7\ncomplete\n%%EOF"])) as get:
            self.assertTrue(pipeline.download_pdf("https://example.org/paper.pdf", path))
            get.assert_called_once()
        self.assertTrue(path.read_bytes().endswith(b"%%EOF"))

    def test_valid_cache_does_not_make_network_requests(self):
        path = self.root / "paper.pdf"
        path.write_bytes(b"%PDF-1.7\nbody\n%%EOF")
        with patch.object(pipeline.requests, "get") as get:
            self.assertTrue(pipeline.download_pdf("https://example.org/paper.pdf", path))
            get.assert_not_called()

    def test_interrupted_pdf_download_never_installs_partial_cache(self):
        path = self.root / "paper.pdf"
        def interrupted():
            yield b"%PDF-1.7\npartial"
            raise pipeline.requests.ConnectionError("connection interrupted")
        response = self.response([])
        response.iter_content.return_value = interrupted()
        with patch.object(pipeline.requests, "get", return_value=response), redirect_stderr(io.StringIO()):
            self.assertFalse(pipeline.download_pdf("https://example.org/paper.pdf", path))
        self.assertEqual(list(self.root.iterdir()), [])

    def test_invalid_empty_and_oversized_downloads_leave_no_cache(self):
        for chunks in ([], [b"<html>not a PDF</html>"], [b"%PDF-" + b"x" * 50]):
            with self.subTest(chunks=chunks), patch.object(pipeline, "MAX_PDF_BYTES", 40), \
                    patch.object(pipeline.requests, "get", return_value=self.response(chunks)), \
                    redirect_stderr(io.StringIO()):
                self.assertFalse(pipeline.download_pdf("https://example.org/paper.pdf", self.root / "paper.pdf"))
                self.assertEqual(list(self.root.iterdir()), [])

    def test_local_work_preserves_scholar_refresh_timestamp(self):
        source = {"last_updated": "2026-08-29T12:00:00+00:00"}
        output = pipeline.build_output(source, [], config={})
        self.assertEqual(output["last_updated"], source["last_updated"])
        refreshed = pipeline.build_output(source, [], config={}, scholar_refreshed=True)
        self.assertNotEqual(refreshed["last_updated"], source["last_updated"])

    def test_audit_detects_identical_duplicate_titles(self):
        report = pipeline.audit_publications([{"title": "Same title"}] * 2, members=[], allowed_categories={})
        self.assertEqual(report["summary"]["duplicate_title_groups"], 1)

    def test_extracted_text_is_repaired_without_touching_real_hyphens(self):
        clean = pipeline.clean_extracted_text
        self.assertEqual(clean("\u2014 Whole-slide pathol- ogy is bur- densome.  How- ever, it scales"),
                         "Whole-slide pathology is burdensome. However, it scales")
        self.assertEqual(clean("pre- and post-operative, train- and test-time, lesion- wise"),
                         "pre- and post-operative, train- and test-time, lesion-wise")
        self.assertEqual(clean("a signi\ufb01cant bene\ufb01t for patient-\u00ad centred care (UMLS )"),
                         "a significant benefit for patient-centred care (UMLS)")
        self.assertEqual(clean("costly to obtain.In this work, code is at\\url {https://github. com/a/B.Net}."),
                         "costly to obtain. In this work, code is at https://github.com/a/B.Net.")
        self.assertEqual(clean("3\u2009\u00d7\u20093\u2009mm scans"), "3\u2009\u00d7\u20093\u2009mm scans")
        finished = "It is not in any grading system. arXiv:2301.04525v2 [eess.IV] 20 Mar 2023 2 Holland et al. Fig. 1"
        self.assertEqual(clean(finished), "It is not in any grading system.")
        self.assertEqual(clean("ribs are oriented arXiv:2505.05004v1 [cs.CV] 8 May 2025 more downwards."),
                         "ribs are oriented more downwards.")
        self.assertEqual(clean("led to a kappa of 0.71. The Manuscript received December 23rd, 20"), "led to a kappa of 0.71.")
        once = clean("Coher- ence tomography of the retinopa- thy cohort.")
        self.assertEqual(clean(once), once)

    def test_placeholder_text_is_not_a_description(self):
        usable = pipeline.is_usable_description
        title = "clDice - a Novel Topology-Preserving Loss Function for Tubular Structure Segmentation"
        self.assertFalse(usable(title, title))
        self.assertFalse(usable("here", title))
        self.assertFalse(usable("Preparing to download ... HHS Vulnerability Disclosure", title))
        self.assertFalse(usable("nature communications Article https://doi.org/10.1038/x A lab-on-a-chip for monitoring", title))
        self.assertTrue(usable("Accurate segmentation of tubular, network-like structures is relevant to many fields.", title))

    def test_normalization_cleans_text_and_drops_repeated_titles(self):
        title = "A deliberately long publication title that used to be repeated as its own summary"
        publications = [
            {"id": "a", "title": title, "summary": title, "abstract": ""},
            {"id": "b", "title": "Another paper", "abstract": " Vessel seg- mentation is challeng- ing, and it matters in clinical practice. "},
        ]
        first, second = pipeline.normalize_publication_records(publications, members=[], allowed_categories={}, dedupe=False)
        self.assertEqual(first["summary"], "")
        self.assertEqual(second["abstract"], "Vessel segmentation is challenging, and it matters in clinical practice.")
        self.assertNotIn("summary", second)

    def test_length_capped_text_ends_at_a_sentence(self):
        text = "Abstract. " + "This sentence is complete. " * 80
        abstract = pipeline.extract_abstract_section(text, max_chars=300)
        self.assertLessEqual(len(abstract), 300)
        self.assertTrue(abstract.endswith("complete."))
        capped = pipeline.first_sentences("One sentence that is fairly long here. Two. " + "word " * 200, max_chars=60)
        self.assertEqual(capped, "One sentence that is fairly long here. Two.")
        self.assertEqual(pipeline.first_sentences("Short. Text."), "Short. Text.")

    def test_openalex_abstract_fills_only_an_unusable_abstract(self):
        words = "Abstract Accurate segmentation of tubular structures such as vessels is relevant to many fields of research .".split()
        index = {}
        for position, word in enumerate(words):
            index.setdefault(word, []).append(position)
        work = {"id": "W1", "title": "Tubular structure segmentation", "abstract_inverted_index": index}
        expected = "Accurate segmentation of tubular structures such as vessels is relevant to many fields of research."
        self.assertEqual(pipeline.openalex_abstract(work), expected)
        self.assertEqual(pipeline.openalex_abstract({"abstract_inverted_index": None}), "")
        kept = "An existing abstract that is perfectly readable and must therefore not be replaced."
        publications = [{"title": "Tubular structure segmentation", "abstract": "here"},
                        {"title": "Tubular structure segmentation", "abstract": kept}]
        with patch.object(pipeline, "openalex_best_match", return_value=(work, 1.0)):
            filled, untouched = pipeline.verify_publications_with_openalex(publications, request_delay=0)
        self.assertEqual(filled["abstract"], expected)
        self.assertEqual(untouched["abstract"], kept)
        with patch.object(pipeline, "openalex_best_match", return_value=(work, 0.9)):
            loose, = pipeline.verify_publications_with_openalex(publications[:1], request_delay=0)
        self.assertEqual(loose["abstract"], "here")

    def test_checked_records_only_take_citations_from_scholar(self):
        checked = {"id": "pub1", "title": "The published title", "authors": "Jane Roe, Max Li", "venue": "MICCAI 2025", "year": 2025,
                   "url": "https://doi.org/10.1/a", "summary": "Checked.", "categories": ["ct"], "citations": 4,
                   "source_members": ["Max Li"], "curated": True}
        row = {"id": "auto_x", "title": "The Published Title", "authors": "J Roe, M Li", "venue": "arXiv", "year": 2024, "abstract": "Raw.",
               "url": "https://scholar.google.com/x", "scholar_link": "/scholar?cites=1", "citations": 9, "source_members": ["Jane Roe"]}
        merged, = pipeline.merge_publications([checked], [row], overwrite=True)
        merged, = pipeline.normalize_publication_records(
            [merged], members=[pipeline.LabMember("Max Li"), pipeline.LabMember("Jane Roe")], allowed_categories={"mri": "MRI"})
        changed = {key: value for key, value in merged.items() if checked.get(key) != value}
        self.assertEqual(changed, {"citations": 9, "scholar_link": "/scholar?cites=1", "source_members": ["Jane Roe", "Max Li"]})

    def test_a_corrected_title_does_not_bring_the_paper_back(self):
        raw = "Robust Vessel Graphs for Multi-LabelRetinal Imaging"
        checked = {"id": pipeline.stable_id(raw), "title": "Robust Vessel Graphs for Multi-Label Retinal Imaging", "citations": 1, "curated": True}
        merged = pipeline.merge_publications([checked], [{"id": pipeline.stable_id(raw), "title": raw, "citations": 5}])
        self.assertEqual(merged, [{**checked, "citations": 5}])
        unchecked = {**checked, "curated": False, "thumbnail": "a.webp", "thumbnail_source": "figure"}
        row = {"id": pipeline.stable_id(raw), "title": raw, "citations": 5, "venue": "MIDL 2026", "thumbnail": pipeline.DEFAULT_THUMBNAIL}
        self.assertEqual(pipeline.merge_publications([unchecked], [row], overwrite=True), [{**unchecked, "citations": 5, "venue": "MIDL 2026"}])
        left_out = {pipeline.normalize_title(raw)}
        self.assertEqual(pipeline.normalize_publication_records(merged, members=[], allowed_categories={}, left_out=left_out), [])

    def test_a_new_title_that_resembles_a_known_one_is_reported(self):
        known = {"id": "pub1", "title": "Counting synthetic vessels with a robust graph method"}
        rows = [{"id": "a", "title": "A robust graph method for counting synthetic vessels in 3D"},
                {"id": "b", "title": "Counting synthetic vessels with one robust graph method"}]
        with redirect_stderr(io.StringIO()) as said:
            self.assertEqual(len(pipeline.merge_publications([known], rows)), 3)
        self.assertEqual(said.getvalue().count("same_paper"), 1, said.getvalue())
        self.assertIn(rows[1]["title"], said.getvalue())

    def test_a_refresh_leaves_checked_papers_and_chosen_pictures_alone(self):
        checked = {"id": "pub1", "title": "Checked", "curated": True, "thumbnail": "a.webp", "thumbnail_source": "figure"}
        waiting = {"id": "pub2", "title": "New", "thumbnail": "b.webp", "thumbnail_source": "card"}
        with patch.object(sys, "argv", ["pipeline", "--enrich", "--limit", "1"]):
            args = pipeline.parse_args()
        with patch.object(pipeline, "enrich_publication", side_effect=lambda pub, **options: {**pub, "seen": True}):
            result = pipeline.enrich_publications([checked, waiting], categories={}, args=args)
        self.assertEqual([pub.get("seen") for pub in result], [None, True])
        for pub, overwrite, expected in ((checked, True, False), (waiting, False, True), ({**waiting, "curated": True}, False, False), ({**waiting, "curated": True}, True, False)):
            with self.subTest(pub=pub["title"], overwrite=overwrite):
                self.assertEqual(pipeline.should_refresh_thumbnail(pub, overwrite=overwrite, refresh_auto_thumbnails=False), expected)

    def test_a_missing_picture_does_not_change_the_link_of_a_checked_paper(self):
        checked = {"id": "pub1", "title": "Checked", "curated": True, "pdf_link": "https://example.org/checked.pdf"}
        with patch.object(pipeline, "find_pdf_link", return_value="https://example.org/found.pdf"), patch.object(pipeline, "download_pdf", return_value=True), \
                patch.object(pipeline, "read_paper", return_value="Text."), patch.object(pipeline, "make_thumbnail", return_value={"thumbnail": "a.webp"}):
            result = pipeline.enrich_publication(checked, categories={}, download_pdfs=True, fallback_thumbnails=True, use_llm=False, model="",
                                                 request_delay=0, overwrite=False, refresh_auto_thumbnails=False)
        self.assertEqual(result, {**checked, "thumbnail": "a.webp"})

    def test_scholar_rows_keep_their_arxiv_number(self):
        page = """<table><tr class="gsc_a_tr"><td class="gsc_a_t"><a class="gsc_a_at" href="/citations?id=1">A new paper</a>
            <div class="gs_gray">J Roe</div><div class="gs_gray">arXiv preprint arXiv:2609.99999<span>, 2026</span></div></td>
            <td class="gsc_a_c"><a>3</a></td><td class="gsc_a_y"><span>2026</span></td></tr></table>"""
        row, = pipeline.parse_scholar_profile(page, pipeline.LabMember("Jane Roe"))
        self.assertEqual((row["url"], row["venue"], row["citations"]), ("https://arxiv.org/abs/2609.99999", "arXiv", 3))

    def test_the_homepage_strip_does_not_change_with_citations(self):
        papers = [{"id": key, "title": key, "citations": 1} for key in reversed(pipeline.PROMOTION_OVERRIDES)]
        papers.append({"id": "rival", "title": "rival", "citations": 9999, "featured": True})
        marked = pipeline.mark_representative_publications(papers, members=[], max_featured=10)
        strip = sorted((pub for pub in marked if pub["featured"]), key=lambda pub: pub["featuredOrder"])
        self.assertEqual([pub["id"] for pub in strip], list(pipeline.PROMOTION_OVERRIDES))
        shorter = dict(list(pipeline.PROMOTION_OVERRIDES.items())[:-1])
        with patch.object(pipeline, "PROMOTION_OVERRIDES", shorter):
            marked = pipeline.mark_representative_publications(marked, members=[], max_featured=10)
        self.assertEqual({pub["id"] for pub in marked if pub["featured"]}, set(shorter))
        papers = [{"id": key, "title": key, "citations": count, "featured": True} for key, count in (("a", 1), ("b", 3), ("c", 2))]
        with patch.object(pipeline, "PROMOTION_OVERRIDES", {}):
            marked = pipeline.mark_representative_publications(papers, members=[], max_featured=2)
        self.assertEqual([(pub["id"], pub["featured"], pub["featuredOrder"]) for pub in marked], [("a", False, 999), ("b", True, 0), ("c", True, 1)])

    def test_the_published_strip_follows_the_list(self):
        published = [pub for pub in json.loads(pipeline.DEFAULT_INPUT.read_text())["publications"] if pub.get("featured")]
        strip = [pub["id"] for pub in sorted(published, key=lambda pub: pub["featuredOrder"])]
        self.assertEqual(strip, list(pipeline.PROMOTION_OVERRIDES), "run scripts/research_pipeline.py --representative --write")

    def test_an_interrupted_picture_leaves_the_old_one(self):
        path = self.root / "picture.webp"
        path.write_bytes(b"old")
        def interrupted(target, *args, **options):
            Path(target).write_bytes(b"half")
            raise KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            pipeline.paper_figures.save(MagicMock(save=interrupted), path)
        self.assertEqual([(file.name, file.read_bytes()) for file in self.root.iterdir()], [("picture.webp", b"old")])

    def test_other_titles_and_left_out_papers_do_not_come_back(self):
        path = self.root / "registry.json"
        path.write_text(json.dumps({
            "same_paper": {"pub1": ["An earlier preprint title"]},
            "left_out": [{"title": "A paper by a namesake", "reason": "Another person"}],
        }))
        aliases, left_out = pipeline.load_registry(path)
        known = {"id": "pub1", "title": "The final title", "citations": 2, "curated": True}
        rows = [{"id": "a", "title": "An Earlier Preprint Title", "citations": 5}, {"id": "b", "title": "A Paper by a Namesake"},
                {"id": "c", "title": "A new paper"}]
        merged = pipeline.merge_publications([known], rows, aliases=aliases, left_out=left_out)
        self.assertEqual([(pub["id"], pub.get("citations")) for pub in merged], [("pub1", 5), ("c", None)])
        self.assertEqual(pipeline.load_registry(self.root / "missing.json"), ({}, set()))

    def test_venues_are_short_but_never_promoted_to_the_main_conference(self):
        for raw, expected in {
            "International Conference on Medical Image Computing and Computer-Assisted Intervention, 12-21": "MICCAI 2024",
            "Medical Imaging with Deep Learning": "MIDL 2024",
            "The Thirteenth International Conference on Learning Representations": "ICLR 2024",
            "ICLR 2027": "ICLR 2027",
            "GRAIL Workshop at MICCAI 2025": "GRAIL Workshop at MICCAI 2025",
            "International Workshop on Machine Learning in Medical Imaging, 620-628": "International Workshop on Machine Learning in Medical Imaging, 620-628",
            "Submitted to The Thirteenth International Conference on Learning Representations": "Submitted to The Thirteenth International Conference on Learning Representations",
            "arXiv preprint arXiv:2605.06903": "arXiv",
            "Nature Methods 17 (4), 442-449": "Nature Methods",
            "Medical Image Analysis 84, 102680": "Medical Image Analysis",
            "Nature, 1-11": "Nature",
            "bioRxiv, .09. 10.750646": "bioRxiv",
            "Proceedings of the IEEE/CVF Conference on Computer Vision and Pattern \u2026": "CVPR 2024",
            "Proceedings of the IEEE/CVF International Conference on Computer Vision, 2045-2054": "ICCV 2024",
            "Proceedings of the IEEE/CVF Winter Conference on Applications of Computer \u2026": "WACV 2024",
            "International Journal on Applications of Computer Graphics 12 (3), 1-9": "International Journal on Applications of Computer Graphics",
            "National Conference on Computer Vision and Pattern Analysis, 12-20": "National Conference on Computer Vision and Pattern Analysis",
            "International Conference on Computer Vision Theory and Applications, 1-8": "International Conference on Computer Vision Theory and Applications",
            "International Conference on Machine Learning, PMLR 139, 8748-8763": "ICML 2024",
            "2023 International Conference on Machine Learning and Applications (ICMLA), 1-8": "2023 International Conference on Machine Learning and Applications (ICMLA)",
            "EGU General Assembly 2016": "EGU General Assembly 2016",
            "": "",
        }.items():
            with self.subTest(raw=raw):
                self.assertEqual(pipeline.compact_venue(raw, 2024), expected)
                self.assertEqual(pipeline.compact_venue(expected, 2024), expected)

    def test_members_are_recognised_one_author_at_a_time(self):
        graf = pipeline.LabMember("Robert Graf", aliases=("R Graf",))
        li = pipeline.LabMember("Chenjun Li", aliases=("Matt Li", "C Li"))
        herten = pipeline.LabMember("Roel van Herten", aliases=("Rudolf van Herten",))
        found = pipeline.author_mentions_member
        for authors, member in (("A Roe, R Graf", graf), ("Robert B. Graf and Jane Roe", graf), ("CJ Li, B Yu", li), ("Matt Li", li), ("Yu B, Li CJ", li),
                                ("Rudolf L. M. van Herten", herten), ("RLM van Herten, I Išgum", herten)):
            self.assertTrue(found(authors, member), authors)
        for authors, member in (("Robert Meyer, Anna Graf", graf), ("Chen Li, Chao Li", li), ("Chenjun Zhang, Xiao Li", li), ("Li Chen, Li XC", li), ("Joe Herten", herten), ("", li)):
            self.assertFalse(found(authors, member), authors)

    def test_a_member_can_be_listed_only_with_a_co_author(self):
        members = pipeline.load_members({"members": [{"name": "Ada Lee"}, {"name": "Ben Cho", "only_with": "Ada Lee"}, {"name": "Cem Kaya"}]})
        rows = [
            {"title": "Both", "authors": "B Cho, X Roe, A Lee", "source_members": ["Ben Cho"]},
            {"title": "On both profiles, names cut off", "authors": "B Cho, X Roe, ...", "source_members": ["Ada Lee", "Ben Cho"]},
            {"title": "With another member", "authors": "B Cho, C Kaya", "source_members": ["Ben Cho"]},
            {"title": "Alone", "authors": "B Cho, X Roe", "source_members": ["Ben Cho"]},
            {"title": "Another member alone", "authors": "C Kaya, X Roe", "source_members": ["Cem Kaya"]},
        ]
        with patch("builtins.print") as said:
            kept = pipeline.normalize_publication_records(rows, members=members, allowed_categories={})
        self.assertEqual([pub["title"] for pub in kept], ["Both", "On both profiles, names cut off", "With another member", "Another member alone"])
        said.assert_called_once_with("left out: Alone (Ben Cho without Ada Lee)")
        # The published list keeps to the rule as well.
        members = pipeline.load_members(pipeline.load_json(pipeline.DEFAULT_CONFIG))
        bound = [[member.name] for member in members if member.only_with]
        published = pipeline.load_json(pipeline.DEFAULT_INPUT)["publications"]
        self.assertEqual([pub["title"] for pub in published if pub["source_members"] in bound], [])

    def test_profiles_are_read_to_their_end_or_reported(self):
        members = [pipeline.LabMember(name, scholar_id=number) for name, number in (("Ada Lee", "long"), ("Ben Cho", "half"), ("Cem Kaya", "robot"))]
        table = lambda count: '<table id="gsc_a_b">' + '<tr class="gsc_a_tr"><td><a class="gsc_a_at">A paper</a></td></tr>' * count + "</table>"
        members[0].exclude_title_patterns = ("another subject",)  # A hidden entry is not the end of the profile.
        pages = {"long": [table(2).replace("A paper", "Another subject", 1), table(2), table(0)], "half": [table(2), None], "robot": ["<h1>Please show you are not a robot</h1>"]}
        answer = lambda url: pages[url.split("user=")[1].split("&")[0]][int(url.split("cstart=")[1].split("&")[0]) // 2]
        for chosen, rows, missing in (("", 5, ["Ben Cho", "Cem Kaya"]), ("Ada", 3, ["Ben Cho", "Cem Kaya"]), ("Adda", 0, ["Ada Lee", "Ben Cho", "Cem Kaya"])):
            unread = []
            with self.subTest(member=chosen), patch.object(pipeline, "fetch_html", side_effect=answer), redirect_stderr(io.StringIO()):
                found = pipeline.collect_from_scholar(members, max_pages=10, page_size=2, request_delay=0, member_filter=chosen, unread=unread)
                self.assertEqual((len(found), unread), (rows, missing))

    def test_a_paper_is_recognised_by_its_scholar_entry_and_in_every_alphabet(self):
        link = "/citations?view_op=view_citation&user=x&citation_for_view=x:abc-1"
        known = {"id": "pub1", "title": "The published title", "scholar_link": link, "curated": True}
        other = {"id": "pub2", "title": "\u8840\u7ba1\u5206\u5272", "curated": True}
        merged = pipeline.merge_publications([known, other], [{"title": "Title of the preprint", "scholar_link": link, "citations": 3}])
        self.assertEqual(merged, [{**known, "citations": 3}, other])

    def test_citations_can_fall_after_a_complete_refresh(self):
        known = {"id": "pub1", "title": "A paper", "citations": 9, "curated": True}
        for counts, complete, expected in (((4, 7), True, 7), ((7, 4), True, 7), ((0, 7), True, 7), ((4, 7), False, 9)):
            rows = [{"title": "A paper", "citations": count} for count in counts]
            self.assertEqual(pipeline.merge_publications([known], rows, complete=complete)[0]["citations"], expected, counts)

    def test_only_a_complete_refresh_moves_the_date_and_lowers_citations(self):
        old = "2026-08-29T12:00:00+00:00"
        config, source, preview = (self.root / name for name in ("config.json", "source.json", "preview.json"))
        config.write_text(json.dumps({"categories": {}, "members": [{"name": "Ada Lee", "scholar_id": "x"}]}))
        source.write_text(json.dumps({"last_updated": old, "publications": [{"id": "pub1", "title": "A paper", "citations": 9, "curated": True}]}))
        options = ["pipeline", "--collect-scholar", "--config", str(config), "--input", str(source), "--preview-output", str(preview)]
        for missing, citations in (([], 4), (["Ada Lee"], 9)):
            def collect(members, *, unread, **_):
                unread.extend(missing)
                return [{"title": "A paper", "citations": 4}]
            with patch.object(sys, "argv", options), patch.object(pipeline, "collect_from_scholar", collect), redirect_stderr(io.StringIO()):
                pipeline.main()
            result = json.loads(preview.read_text())
            self.assertEqual((result["publications"][0]["citations"], result["last_updated"] == old), (citations, bool(missing)))

    def test_the_registry_needs_lists_of_titles(self):
        path = self.root / "registry.json"
        path.write_text(json.dumps({"same_paper": {"pub1": "One title"}}))
        with self.assertRaisesRegex(SystemExit, "pub1"):
            pipeline.load_registry(path)

    def make_paper(self, title):
        """A two-page paper with a running head, a drawing with a label, and its caption."""
        doc = pipeline.paper_figures.pymupdf.open()
        for page_number in range(3):
            page = doc.new_page(width=600, height=800)
            page.insert_text((60, 40), f"Roe et al. {page_number}", fontsize=8)
            page.insert_textbox((60, 60, 540, 260), (title + ". " if not page_number else "") + "Plain running text of the paper. " * 40, fontsize=10)
        page.draw_rect((100, 330, 500, 520), color=(0, 0, 1), fill=(0.8, 0.9, 1))
        page.insert_text((250, 322), "Encoder", fontsize=9)
        page.insert_text((60, 560), "Figure 1. Overview of the proposed method.", fontsize=9)
        path = self.root / "paper.pdf"
        doc.save(path)
        return path

    def test_figures_are_found_by_caption_and_kept_whole(self):
        figures = pipeline.paper_figures
        path = self.make_paper("A robust method for counting synthetic vessels")
        with figures.pymupdf.open(path) as doc:
            figure, = figures.find_figures(doc)
        self.assertEqual((figure["page"], figure["caption"]), (2, "Figure 1. Overview of the proposed method."))
        area = figure["area"]
        self.assertTrue(area.x0 < 101 and area.x1 > 499 and area.y1 > 519, area)
        self.assertTrue(300 < area.y0 < 318, "the label above the drawing belongs to it, the running text does not")
        image = figures.figure_thumbnail(path)
        self.assertEqual(image.size, figures.THUMBNAIL_SIZE)
        self.assertEqual(image.getpixel((0, 0)), (255, 255, 255))

    def test_another_paper_is_never_used(self):
        path = self.make_paper("A robust method for counting synthetic vessels")
        self.assertIn("Overview", pipeline.read_paper(path, "A Robust Method for Counting Synthetic Vessels"))
        with redirect_stderr(io.StringIO()):
            self.assertEqual(pipeline.read_paper(path, "Topology preserving segmentation of neurons in microscopy"), "")
        self.assertFalse(path.exists(), "a wrong file must not stay in the cache")
        figures = pipeline.paper_figures
        cited = "A robust method for counting synthetic vessels"
        with figures.pymupdf.open() as doc:
            page = doc.new_page()
            page.insert_text((60, 60), "Another study of vessels", fontsize=18)
            for line in range(40):
                page.insert_text((60, 100 + 14 * line), "Plain body text that fills the first page of this paper.", fontsize=10)
            page.insert_text((60, 700), cited, fontsize=10)
            self.assertFalse(figures.is_paper(doc, cited), "citing a paper is not being it")
            self.assertTrue(figures.is_paper(doc, "Another Study of Vessels"))
        self.assertEqual(figures.words("SR\ufb02ow for 4D-\ufb02ow MRI"), figures.words("SRflow for 4D-flow MRI"), "ligatures count as letters")

    def test_thumbnails_prefer_a_figure_and_never_fall_back_to_worse(self):
        pub = {"id": "pub1", "title": "A robust method for counting synthetic vessels"}
        with patch.object(pipeline, "ROOT", self.root), patch.object(pipeline, "THUMB_DIR", self.root / "thumbs"):
            self.assertEqual(pipeline.make_thumbnail(pub, None, fallback=False), {})
            card = pipeline.make_thumbnail(pub, None, fallback=True)
            self.assertEqual(card, {"thumbnail": "thumbs/pub1.webp", "thumbnail_source": "card"})
            figure = pipeline.make_thumbnail({**pub, **card}, self.make_paper(pub["title"]), fallback=True)
            self.assertEqual(figure["thumbnail_source"], "auto-figure")
            self.assertEqual(pipeline.make_thumbnail({**pub, **figure}, None, fallback=True), {})
        self.assertFalse(pipeline.should_refresh_thumbnail({"thumbnail": "x.webp", "thumbnail_source": "figure"}, overwrite=False, refresh_auto_thumbnails=True))

    def test_cli_rejects_unsafe_paths_and_invalid_options(self):
        for options in (
            ["--audit", "--preview-output", str(pipeline.DEFAULT_INPUT)],
            ["--audit", "--audit-output", str(pipeline.DEFAULT_INPUT)],
            ["--audit", "--write", "--output", str(pipeline.DEFAULT_CONFIG)],
            ["--download-pdfs"], ["--llm"], ["--fallback-thumbnails"],
            ["--limit", "-1"], ["--max-pages", "0"], ["--page-size", "101"],
            ["--request-delay", "-1"], ["--request-delay", "nan"],
        ):
            with self.subTest(options=options), patch.object(sys, "argv", ["pipeline", *options]), redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as exit:
                    pipeline.parse_args()
                self.assertEqual(exit.exception.code, 2)

    def test_default_preview_and_explicit_write_are_allowed(self):
        for options in (["--audit"], ["--normalize", "--write"]):
            with patch.object(sys, "argv", ["pipeline", *options]):
                pipeline.parse_args()


if __name__ == "__main__":
    unittest.main()
