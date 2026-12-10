// Keeps adapters as black boxes (SPEC.md "Provider adapters"):
// 1. Outside src/providers/, the app may only import src/providers/index.ts.
// 2. Outside src/providers/<name>/, code may only import that adapter's index.ts.
// Files inside a folder can import each other freely.

import { existsSync, statSync } from "node:fs";
import path from "node:path";

const providersDir = path.resolve(import.meta.dirname, "../src/providers");

// "./fake" -> ".../fake/index.ts", "./types" -> ".../types.ts"
function resolveFile(fromFile, source) {
  const target = path.resolve(path.dirname(fromFile), source);
  if (existsSync(`${target}.ts`)) return `${target}.ts`;
  if (existsSync(target) && statSync(target).isDirectory()) return path.join(target, "index.ts");
  return target;
}

// Path inside src/providers as segments, or null if outside it.
function insideProviders(file) {
  const rel = path.relative(providersDir, file);
  return rel.startsWith("..") || path.isAbsolute(rel) ? null : rel.split(path.sep);
}

export default {
  meta: {
    type: "problem",
    messages: {
      outside: "Import providers through src/providers/index.ts, not {{target}}.",
      adapter: "Import the {{adapter}} adapter through providers/{{adapter}}/index.ts, not {{target}}.",
    },
  },
  create(context) {
    const importer = insideProviders(context.filename);

    function check(node) {
      const source = node.source?.value;
      if (typeof source !== "string" || !source.startsWith(".")) return;

      const target = insideProviders(resolveFile(context.filename, source));
      if (!target) return;
      const shown = `providers/${target.join("/")}`;

      if (!importer) {
        if (target.join("/") !== "index.ts") context.report({ node, messageId: "outside", data: { target: shown } });
        return;
      }

      const [adapter, ...rest] = target;
      const isAdapterFile = rest.length > 0;
      const sameAdapter = importer.length > 1 && importer[0] === adapter;
      if (isAdapterFile && !sameAdapter && rest.join("/") !== "index.ts") {
        context.report({ node, messageId: "adapter", data: { adapter, target: shown } });
      }
    }

    return { ImportDeclaration: check, ExportNamedDeclaration: check, ExportAllDeclaration: check };
  },
};
