import assert from "node:assert/strict";
import test from "node:test";
import {analyzePhrase, lookupTranslations} from "../src/media/ai.js";

test("dictionary excludes dialogue and uses a cache separate from contextual analysis", async t => {
  const calls = [];
  const options = [{text: "летать", pos: "verb"}, {text: "муха", pos: "noun"}];
  const result = {options, transcription: "/flaɪ/", sources: ["fly"]};
  t.mock.method(globalThis, "fetch", async (path, request) => {
    calls.push([path, JSON.parse(request.body)]);
    return Response.json(path === "/api/translate"
      ? {translations: options, transcription: result.transcription, sources: result.sources} : {translation: "летим"});
  });
  const selection = {word: "fly", context: "We fly tomorrow.", before: "When do we leave?"};
  assert.deepEqual(await lookupTranslations(selection), result);
  assert.deepEqual(await lookupTranslations({...selection, context: "A fly!"}), result);
  assert.deepEqual(calls, [["/api/translate", {word: "fly"}]]);
  assert.equal((await analyzePhrase(selection)).translation, "летим");
  assert.deepEqual(calls[1], ["/api/ai/analyze", {...selection, after: "", target_language: "ru", force: false}]);
});

test("the first translation follows the Russian cue without changing the shared dictionary entry", async t => {
  const options = ["идти", "ход", "идти пешком"].map(text => ({text}));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_, request) => {
    calls.push(JSON.parse(request.body));
    return Response.json({translations: options});
  });
  const lookup = async caption => (await lookupTranslations({word: "walk", caption})).options;
  assert.equal((await lookup("Будем ИДТИ пешком!"))[0].text, "идти пешком");
  assert.equal((await lookup("Твой ход."))[0].text, "ход");
  assert.deepEqual(await lookup("Есть выход?"), options);
  assert.deepEqual(await lookup(), options);
  assert.deepEqual(calls, [{word: "walk"}]);
});

test("failed lookups can be retried and never fall back to the AI endpoint", async t => {
  const paths = [];
  t.mock.method(globalThis, "fetch", async path => {
    paths.push(path);
    if (paths.length === 1) return Response.json({detail: "Dictionary request limit reached."}, {status: 429});
    return Response.json({translations: [{text: "снять"}]});
  });
  const selection = {word: "take off"};
  await assert.rejects(lookupTranslations(selection), /limit reached/);
  assert.deepEqual((await lookupTranslations(selection)).options, [{text: "снять"}]);
  assert.deepEqual(paths, ["/api/translate", "/api/translate"]);
});
