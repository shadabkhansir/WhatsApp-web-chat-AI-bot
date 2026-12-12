// Loads and validates one industry's case file.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateCaseFile, type CaseFile, type Industry } from "./schema";

const casesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "cases");

/** Throws with the full list of problems when the file does not match the case schema. */
export function loadCaseFile(industry: Industry): CaseFile {
  const file = path.join(casesDir, `${industry}.json`);
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  const errors = validateCaseFile(parsed);
  if (errors.length) throw new Error(`${file} is not valid:\n  ${errors.join("\n  ")}`);
  return parsed as CaseFile;
}
