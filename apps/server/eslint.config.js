import tseslint from "typescript-eslint";
import providerImports from "./eslint-rules/provider-imports.js";

export default [
  {
    files: ["src/**/*.ts"],
    languageOptions: { parser: tseslint.parser },
    plugins: { local: { rules: { "provider-imports": providerImports } } },
    rules: { "local/provider-imports": "error" },
  },
];
