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

    def test_cli_rejects_unsafe_paths_and_invalid_options(self):
        for options in (
            ["--audit", "--preview-output", str(pipeline.DEFAULT_INPUT)],
            ["--audit", "--audit-output", str(pipeline.DEFAULT_INPUT)],
            ["--audit", "--write", "--output", str(pipeline.DEFAULT_CONFIG)],
            ["--download-pdfs"], ["--llm"], ["--page-images"],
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
