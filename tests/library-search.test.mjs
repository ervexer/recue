import test from "node:test";
import assert from "node:assert/strict";
import {searchLibrary} from "../src/library-search.js";

const catalog = {
  films: [{title: "Океан", originalTitle: "Ocean", genres: ["Documentary"]}],
  examples: [{id: "series", title: "Ocean stories"}]
};
const folders = [
  {id: "a", name: "Travel", parentId: null},
  {id: "b", name: "Ocean", parentId: "a"},
  {id: "c", name: "Ocean", parentId: null}
];
const uploads = [{title: "Ocean stories", folderId: "b", id: "upload"}];

test("search includes the same videos as My uploads and distinguishes nested folders", () => {
  const results = searchLibrary("  OCEAN ", catalog, uploads, folders);
  assert.deepEqual(results.map(group => group.label), ["Catalog", "My uploads", "Folders"]);
  assert.equal(results[0].rows[0].title, "Океан");
  assert.equal(results[1].rows.length, 1);
  assert.equal(results[1].rows[0].item.id, "upload");
  assert.equal(results[1].rows[0].detail, "Travel / Ocean");
  assert.deepEqual(results[2].rows.map(row => [row.folderId, row.detail]), [["b", "Travel"], ["c", "My uploads"]]);
});

test("guests only see the catalog, and can search by translated title or genre", () => {
  for (const term of ["ocean", "Океан", "documentary"]) {
    assert.deepEqual(searchLibrary(term, catalog, null, folders).map(group => group.label), ["Catalog"]);
  }
  assert.deepEqual(searchLibrary("  ", catalog, uploads, folders), []);
});

test("uploads in progress lead to their folder", () => {
  const [group] = searchLibrary("editing", catalog, uploads, folders, [{title: "Editing", folderId: "b"}]);
  assert.equal(group.rows[0].folderId, "b");
  assert.equal(group.rows[0].item, undefined);
});
