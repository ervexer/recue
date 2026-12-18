import io
import json
import unittest
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from fastapi import HTTPException
from pydantic import ValidationError

from backend import auth, translator


def response(*entries):
    return io.BytesIO(json.dumps({"entries": entries}).encode())


def entry(pos, *senses, ipa=""):
    return {"language": {"code": "en"}, "partOfSpeech": pos, "senses": senses,
            "pronunciations": [{"type": "ipa", "text": ipa}] if ipa else []}


def sense(*words, lang="ru"):
    return {"translations": [{"language": {"code": lang}, "word": w} for w in words]}


@patch("backend.translator.urllib.request.urlopen")
class TranslatorTests(unittest.TestCase):
    def setUp(self):
        translator._entry.cache_clear()
        self.addCleanup(translator._entry.cache_clear)

    def test_only_selection_sent_and_russian_variants_deduplicated(self, send):
        send.return_value = response(
            entry("verb", sense("enlever", lang="fr"), sense("снима́ть", "Снимать", "снять"),
                  {"subsenses": [sense("подняться")]}),
            entry("noun", sense("взлёт")),
        )
        result = translator.lookup("Take  OFF")
        self.assertEqual(result["translations"], [
            {"text": "снимать", "pos": "verb"}, {"text": "подняться", "pos": "verb"},
            {"text": "взлёт", "pos": "noun"}, {"text": "снять", "pos": "verb"}])
        self.assertEqual(result["sources"], ["take off"])
        self.assertEqual(translator.lookup("take off"), result)
        send.assert_called_once()
        request = send.call_args.args[0]
        self.assertEqual(request.full_url, "https://freedictionaryapi.com/api/v1/entries/en/take%20off?translations=true")
        self.assertIsNone(request.data)
        self.assertTrue(request.get_header("User-agent").startswith("ReCue/"))
        self.assertFalse(request.has_header("Authorization"))

    def test_inflection_keeps_original_ipa_and_correct_part_of_speech(self, send):
        send.side_effect = [
            response(entry("verb", {"definition": "simple past of go"}, ipa="/wɛnt/")),
            response(entry("verb", sense("идти", "ходить"), ipa="/ɡəʊ/"), entry("noun", sense("очередь"))),
        ]
        result = translator.lookup("went")
        self.assertEqual(result["sources"], ["went", "go"])
        self.assertEqual(result["transcription"], "/wɛnt/")
        self.assertEqual([x["text"] for x in result["translations"]], ["идти", "ходить"])
        self.assertIn("/go?", send.call_args.args[0].full_url)

    def test_plural_and_verb_share_one_lookup(self, send):
        send.side_effect = [
            response(entry("noun", {"definition": "plural of cry"}),
                     entry("verb", {"definition": "third-person singular simple present indicative of cry"})),
            response(entry("noun", sense("плач")), entry("verb", sense("плакать"))),
        ]
        self.assertEqual(len(translator.lookup("cries")["translations"]), 2)
        self.assertEqual(send.call_count, 2)

    def test_partial_result_survives_lemma_timeout(self, send):
        send.side_effect = [
            response(entry("verb", {"definition": "present participle and gerund of move"}),
                     entry("adjective", sense("движущийся"))),
            TimeoutError(),
        ]
        self.assertEqual(translator.lookup("moving")["translations"], [{"text": "движущийся", "pos": "adjective"}])

    def test_missing_phrase_does_not_call_other_services(self, send):
        send.side_effect = [response(), HTTPError("", 404, "", {}, None)]
        for word in ["I've got this", "whatever / ?"]:
            self.assertEqual(translator.lookup(word)["translations"], [])
        self.assertEqual(send.call_count, 2)
        self.assertIn("whatever%20%2F%20%3F?", send.call_args.args[0].full_url)

    def test_provider_errors_are_not_cached(self, send):
        for problem, status in [(TimeoutError(), 504), (HTTPError("", 429, "", {}, None), 429),
                                (HTTPError("", 403, "", {}, None), 502), (ValueError(), 502)]:
            send.reset_mock()
            send.side_effect = problem
            with self.assertRaises(HTTPException) as failure:
                translator.lookup("fly")
            self.assertEqual(failure.exception.status_code, status)
            send.assert_called_once()

    def test_reject_invalid_input_or_context(self, send):
        for body in ({"word": " "}, {"word": "x" * 161}, {"word": "a\x00b"}, {"word": "fly", "context": "I fly"}):
            with self.assertRaises(ValidationError):
                translator.LookupRequest(**body)
        send.assert_not_called()

    def test_expired_session_denied(self, send):
        db = Mock()
        db.execute.return_value.fetchone.return_value = None
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
            development_admin=False, database=SimpleNamespace(connection=lambda: nullcontext(db)))))
        with self.assertRaises(HTTPException) as failure:
            auth.translation_session(request, b"expired", None, None)
        self.assertEqual(failure.exception.status_code, 401)
        send.assert_not_called()
