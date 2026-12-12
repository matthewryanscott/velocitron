import {readFileSync} from "node:fs";
import {compilePetrinetText, parseNet} from "@velocitron/petrinet";

const root = new URL("../../../../", import.meta.url);
const pythonFixtures = "implementations/python/tests/fixtures/codegen";

export const fixtures = {
  smallGuarded: `${pythonFixtures}/small_guarded.petrinet`,
  checkout: `${pythonFixtures}/library_holds/desk/checkout.petrinet`,
  routes: "implementations/typescript/tests/codegen/fixtures/leaf_routes.petrinet",
};

export function loadFixture(source) {
  const url = new URL(source, root);
  const text = readFileSync(url, "utf8");
  return {source, url, text, net: parseNet(compilePetrinetText(text, source).document)};
}
