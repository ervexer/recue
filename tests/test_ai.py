"""Context-sensitive translation tests. No network or database required."""
import json
import unittest
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi import HTTPException

from backend import ai


class DialogueTests(unittest.TestCase):
    def test_keep_spoken_context_distinct_from_requested_line(self):
        system, prompt = ai._build_prompts("got", "I've got this.", "ru", before="Need help?")
        self.assertEqual(json.loads(prompt), {"line": "I've got this.", "focus": "got", "before": "Need help?"})
        self.assertIn("everyday speech", system)
        self.assertIn("science", system)
        self.assertNotIn("part_of_speech", system)
        self.assertNotIn("base_form", system)

    def test_full_line_not_sent_twice(self):
        line = "The cells took up glucose faster."
        _, prompt = ai._build_prompts(line, line, "ru")
        self.assertEqual(json.loads(prompt), {"line": line})

    def test_incomplete_answer_is_not_cacheable(self):
        for malformed in ({}, {"translation": "взяли"}, {"translation": [], "context_translation": "Ответ"}):
            with self.assertRaises(HTTPException) as error:
                ai._extract_json_object(json.dumps(malformed))
            self.assertEqual(error.exception.status_code, 502)

    def test_register_hints_change_cache_key_and_force_skips_cache(self):
        db = Mock()
        db.execute.return_value.fetchone.return_value = None
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
            database=SimpleNamespace(connection=lambda: nullcontext(db)))))
        settings = {"model": "fixture", "provider": "gemini", "api_key": "fixture"}
        reply = {"translation": "поглощали", "context_translation": "Клетки быстрее поглощали глюкозу."}
        payload = ai.AnalyzeRequest(word="took", context="The cells took up glucose faster.",
                                    before="What happened after adding insulin?")
        with patch.object(ai, "_ai_settings", return_value=settings), patch.object(
            ai, "_call_gemini", return_value=reply
        ) as generate:
            ai._analyze_sync(request, payload)
            first_key = db.execute.call_args.args[1][:3]
            self.assertEqual(generate.call_count, 1)
            self.assertEqual(json.loads(generate.call_args.args[2])["before"], payload.before)
            ai._analyze_sync(request, payload.model_copy(update={"before": "Next test."}))
            self.assertNotEqual(first_key, db.execute.call_args.args[1][:3])
            db.execute.return_value.fetchone.return_value = {"result": reply, "model": "fixture"}
            self.assertTrue(ai._analyze_sync(request, payload)["cached"])
            self.assertEqual(generate.call_count, 2)
            self.assertFalse(ai._analyze_sync(request, payload.model_copy(update={"force": True}))["cached"])
            self.assertEqual(generate.call_count, 3)
