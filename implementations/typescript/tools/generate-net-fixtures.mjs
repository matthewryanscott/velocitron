import {mkdirSync, writeFileSync} from "node:fs";
import {generateModule} from "@velocitron/codegen";
import {fixtures, loadFixture} from "../tests/codegen/fixtures.mjs";

const destination = new URL("../tests/codegen/golden/", import.meta.url);
mkdirSync(destination, {recursive: true});

for (const fixture of Object.values(fixtures)) {
  const {net, source} = loadFixture(fixture);
  const {text, fileName} = generateModule(net, {source});
  writeFileSync(new URL(fileName, destination), text);
}
