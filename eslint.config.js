import tseslint from "typescript-eslint";
import moduleBoundaries from "./eslint-rules/module-boundaries.js";

// Which packages each package may not import. The direction is
//   core  <-  providers  <-  backend  <-  web
// so the real logic never depends on Convex, and only the backend touches the database.
const forbid = (...names) => ({
  "no-restricted-imports": [
    "error",
    {
      patterns: names.map((group) => ({
        group: [group, `${group}/*`],
        message: "Not allowed by the package dependency direction (eslint.config.js).",
      })),
    },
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
  {
    files: ["packages/core/**"],
    rules: forbid("@claint/providers", "@claint/backend", "@claint/web", "convex"),
  },
  { files: ["packages/providers/**"], rules: forbid("@claint/backend", "@claint/web", "convex") },
  { files: ["apps/web/**"], rules: forbid("@claint/providers") },

  // convex/lib holds plain helpers, not routes: it can't define queries, mutations or actions.
  // Every route lives in a file directly in convex/ (or convex/dev/ for dev-only ones).
  {
    files: ["apps/backend/convex/lib/**"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "_generated/server$",
              allowTypeImports: true,
              message:
                "convex/lib is for helpers; define routes in a file directly in convex/ (eslint.config.js).",
            },
          ],
        },
      ],
    },
  },

  // Every ctx.db.get/patch/replace/delete names its table, so you can see which table a line
  // touches. (Without one, Convex reads the table from inside the id.)
  {
    files: ["apps/backend/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.object.property.name='db'][callee.property.name=/^(get|patch|replace|delete)$/][arguments.0.type!='Literal']",
          message: 'Name the table first: ctx.db.get("accounts", id).',
        },
      ],
    },
  },
];
