import test from "node:test";
import assert from "node:assert/strict";
import {captionParts, dialogueHints, selectedPhrase} from "../src/media/dialogue.js";

test("phrase selection preserves punctuation and joins lines in either direction", () => {
  const parts = captionParts("“Thanks, but I've\ngot this.”");
  assert.equal(selectedPhrase(parts, 5, 9), "I've got this");
  assert.equal(selectedPhrase(parts, 9, 1), "Thanks, but I've got this");
  assert.equal(selectedPhrase(parts, 5, 5), "I've");
});

test("hyphenated words and contractions stay intact", () => {
  const parts = captionParts("It’s a well-known café.");
  assert.equal(selectedPhrase(parts, 1, 7), "It’s a well-known café");
  assert.equal(selectedPhrase(parts, 5, 5), "well-known");
});

const hints = (line, before, after, gap = 0.1) => {
  const cues = [
    {startTime: 0, endTime: 3 - gap, text: before},
    {startTime: 3, endTime: 5, text: line},
    {startTime: 5 + gap, endTime: 8, text: after}
  ];
  return dialogueHints(cues, cues[1], c => c.text);
};

test("finished lines use only the immediately preceding turn", () => {
  assert.deepEqual(hints("Thanks, but I've got this.", "Need help?", "Fine."), {before: "Need help?"});
  assert.deepEqual(hints("Fine.", "Where?", "Yes.", 4), {});
});

test("split sentences get a short continuation without another speaker", () => {
  assert.deepEqual(hints("The cells took", "Look.", "up glucose faster."),
    {before: "Look.", after: "up glucose faster."});
  assert.deepEqual(hints("Well...", "Well...", "-Really?"), {});
});

test("neighbors never consume more than the context budget", () => {
  const {before, after} = hints("And then...", "early ".repeat(100), "late ".repeat(100));
  assert.ok(before && after);
  assert.ok(before.length + after.length <= 96);
  assert.ok(before.length <= 72 && after.length <= 72);
});
