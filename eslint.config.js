import tseslint from "typescript-eslint";
import moduleBoundaries from "./eslint-rules/module-boundaries.js";

// Which packages each package may not import. The direction is
//   core  <-  providers  <-  backend  <-  web
// so the real logic never depends on Convex, and only the backend touches the database.
const forbid = (...names) => ({
  "no-restricted-imports": [
    "error",
    { patterns: names.map((group) => ({ group: [group, `${group}/*`], message: "Not allowed by the package dependency direction (eslint.config.js)." })) },
  ],
});

export default [
  { ignores: ["**/node_modules/", "**/convex/_generated/", "**/.convex/"] },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: { parser: tseslint.parser },
    plugins: { local: { rules: { "module-boundaries": moduleBoundaries } } },
    rules: {
      "local/module-boundaries": ["error", { boundaries: ["packages/providers/src/*"] }],
    },
  },
  { files: ["packages/core/**"], rules: forbid("@claint/providers", "@claint/backend", "@claint/web", "convex") },
  { files: ["packages/providers/**"], rules: forbid("@claint/backend", "@claint/web", "convex") },
  { files: ["apps/web/**"], rules: forbid("@claint/providers") },
];
