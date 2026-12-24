/** Reads site.template.yaml, so local checks use the real function, headers and rules. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml"; // comes with eslint

const FUNCTIONS = ["Ref", "Sub", "GetAtt", "If", "Equals", "Not", "Condition"];
const types = FUNCTIONS.flatMap((name) => ["scalar", "sequence", "mapping"].map((kind) => new yaml.Type(`!${name}`, {
  kind,
  construct: (value) => ({ [name === "Ref" || name === "Condition" ? name : `Fn::${name}`]: value }),
})));
const schema = yaml.DEFAULT_SCHEMA.extend(types);

export const TEMPLATE_PATH = fileURLToPath(new URL("../site.template.yaml", import.meta.url));

export function loadTemplate() {
  return yaml.load(readFileSync(TEMPLATE_PATH, "utf8"), { schema });
}
