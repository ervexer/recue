"""English to Russian dictionary. Only the selected expression is sent for lookup."""
import json
import re
import urllib.error
import urllib.request
from functools import lru_cache
from http.client import HTTPException as HTTPError
from itertools import zip_longest
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from .auth import translation_session

router = APIRouter(tags=["translation"])
DICTIONARY_URL = "https://freedictionaryapi.com/api/v1/entries/en/"
# Wiktionary returns inflections as definitions, e.g. "simple past of go".
INFLECTION = re.compile(
    r"^(?:\([^)]*\)\s*)*(?:(?:simple )?past(?: and past participle| participle)?|"
    r"present participle(?: and gerund)?|third-person singular simple present indicative(?: form)?|"
    r"plural|comparative form|superlative form) of ([a-z][a-z' -]{0,79})\.?$", re.I
)


class LookupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    word: str = Field(min_length=1, max_length=160, pattern=r"^[^\x00]+$")


def _senses(items):
    for sense in items:
        yield sense
        yield from _senses(sense.get("subsenses", []))


def _parse(data):
    ipa = ""
    forms = {}
    groups = []
    for entry in data["entries"]:
        if entry["language"]["code"] != "en":
            continue
        pos = entry["partOfSpeech"]
        for sound in entry.get("pronunciations", []):
            if sound["type"] == "ipa" and not ipa:
                ipa = sound["text"].strip()
        for sense in _senses(entry.get("senses", [])):
            if match := INFLECTION.fullmatch(sense.get("definition", "")):
                forms.setdefault(match[1].strip().lower(), set()).add(pos)
            group = []
            for item in sense.get("translations", []):
                if item["language"]["code"] != "ru":
                    continue
                # Strip optional stress marks and stray grammatical annotations.
                text = item["word"].replace("\u0301", "").strip()
                text = re.sub(r"(?: (?:pf|impf|trans|intrans)\.?)+$", "", text)
                if 0 < len(text) <= 160:
                    group.append((text, pos))
            if group:
                groups.append(group)

    # Show different meanings before synonyms of the first sense.
    variants = []
    for batch in zip_longest(*groups):
        variants.extend(pair for pair in batch if pair)
        if len(variants) >= 32:
            break
    return variants[:32], ipa, forms


@lru_cache(maxsize=2048)
def _entry(word: str):
    request = urllib.request.Request(
        f"{DICTIONARY_URL}{quote(word, safe='')}?translations=true",
        headers={"Accept": "application/json", "User-Agent": "ReCue/1.0 (English-Russian dictionary)"},
    )
    try:
        with urllib.request.urlopen(request, timeout=6) as response:
            data = json.loads(response.read(4 * 1024 * 1024))
        if not isinstance(data["entries"], list):
            raise ValueError
        return _parse(data)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return [], "", {}
        if error.code == 429:
            raise HTTPException(429, "Dictionary request limit reached.") from None
        raise HTTPException(502, "Translation unavailable.") from None
    except (OSError, HTTPError):
        raise HTTPException(504, "Translation unavailable.") from None
    except (KeyError, AttributeError, ValueError, TypeError, RecursionError):
        raise HTTPException(502, "Translation unavailable.") from None


def lookup(word: str) -> dict:
    term = " ".join(word.lower().replace("’", "'").split())
    if not any(c.isalpha() for c in term):
        return {"translations": [], "transcription": "", "sources": []}
    variants, ipa, forms = _entry(term)
    sources = [term] if variants or ipa else []
    # Follow at most one dictionary reference. Keep the original pronunciation.
    for lemma, parts in forms.items():
        missing = parts.difference(pos for _, pos in variants)
        if lemma == term or not missing:
            continue
        try:
            related, _, _ = _entry(lemma)
        except HTTPException:
            if not variants:
                raise
        else:
            matches = [pair for pair in related if pair[1] in missing]
            if matches:
                variants = matches[:2] + variants + matches[2:]
                sources.append(lemma)
        break
    translations = {}
    for text, pos in variants:
        translations.setdefault(text.casefold(), {"text": text, "pos": pos})
        if len(translations) == 6:
            break
    return {"translations": list(translations.values()), "transcription": ipa, "sources": sources}


@router.post("/api/translate", dependencies=[Depends(translation_session)])
def translate(payload: LookupRequest):
    return JSONResponse(lookup(payload.word), headers={"Cache-Control": "no-store"})
