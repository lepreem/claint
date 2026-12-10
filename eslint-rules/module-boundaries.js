// Module boundaries inside the monorepo (SPEC.md "Code layout"):
// 1. A boundary folder (e.g. each adapter in packages/providers/src/*) is a black box: code
//    outside it may only import its index.ts. Files inside can import each other freely.
// 2. Relative imports can't leave their package. Other packages are imported by name
//    ("@claint/core"), which only exposes their index.ts (see each package.json "exports").
//
// Which package may import which is set with no-restricted-imports in eslint.config.js.

import { existsSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

// "./fake" -> ".../fake/index.ts", "./types" -> ".../types.ts"
function resolveFile(fromFile, source) {
  const target = path.resolve(path.dirname(fromFile), source);
  if (existsSync(`${target}.ts`)) return `${target}.ts`;
  if (existsSync(target) && statSync(target).isDirectory()) return path.join(target, "index.ts");
  return target;
}

const fromRoot = (file) => path.relative(root, file).split(path.sep).join("/");

// "packages/core/src/mail.ts" -> "packages/core"
const packageOf = (rel) => rel.split("/").slice(0, 2).join("/");

// The boundary folder a file is inside, if any. A pattern "a/b/*" makes every folder in a/b one.
function boundaryOf(rel, patterns) {
  for (const pattern of patterns) {
    const base = pattern.replace(/\/\*$/, "");
    if (!rel.startsWith(`${base}/`)) continue;
    const rest = rel.slice(base.length + 1).split("/");
    if (rest.length >= 2) return `${base}/${rest[0]}`;
  }
  return null;
}

export default {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { boundaries: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
    messages: {
      boundary: "{{folder}} is a boundary: import its index.ts, not {{target}}.",
      package: "Don't reach into {{pkg}} with a relative path; import it by its package name.",
    },
  },
  create(context) {
    const patterns = context.options[0]?.boundaries ?? [];
    const importer = fromRoot(context.filename);

    function check(node) {
      const source = node.source?.value;
      if (typeof source !== "string" || !source.startsWith(".")) return;
      const target = fromRoot(resolveFile(context.filename, source));

      if (packageOf(target) !== packageOf(importer)) {
        context.report({ node, messageId: "package", data: { pkg: packageOf(target) } });
        return;
      }

      const folder = boundaryOf(target, patterns);
      const inside = folder && importer.startsWith(`${folder}/`);
      if (folder && !inside && target !== `${folder}/index.ts`) {
        context.report({ node, messageId: "boundary", data: { folder, target } });
      }
    }

    return { ImportDeclaration: check, ExportNamedDeclaration: check, ExportAllDeclaration: check };
  },
};
