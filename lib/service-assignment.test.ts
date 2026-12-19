import assert from "node:assert/strict";
import test from "node:test";
import { assignmentAllows, firstAllowedName, parseAssignedNames } from "./service-assignment.ts";

test("Toutes laisse passer chaque praticienne et chaque cabine", () => {
  assert.deepEqual(parseAssignedNames("Toutes"), []);
  assert.equal(assignmentAllows("Toutes", "Laura"), true);
  assert.equal(assignmentAllows("", "Cabine 1"), true);
});

test("une sélection individuelle ou multiple est respectée", () => {
  assert.equal(assignmentAllows("Laura", "Laura"), true);
  assert.equal(assignmentAllows("Laura", "Agathe"), false);
  assert.equal(assignmentAllows("Laura, Agathe", "Agathe"), true);
  assert.equal(firstAllowedName("Laura, Agathe", ["Donia", "Agathe"]), "Agathe");
});
