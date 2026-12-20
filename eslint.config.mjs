import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

const STRICT_UNUSED_VARS = [
  "error",
  {
    argsIgnorePattern: "^_",
    varsIgnorePattern: "^_",
    caughtErrorsIgnorePattern: "^_",
    ignoreRestSiblings: true,
  },
];

const KEY_PREFIX_SELECTORS = [
  {
    selector:
      "Literal[value=/^(USER|VACANCY|JOB|CHAT|APPEAL_CHAT|SUPPORT|INCIDENT|CATALOG|POST|WS_CONNECTION|AUDIT|SUSPENSION|VERIFICATION|BLOCKED_DOMAIN)#$/]",
    message:
      "Key prefixes belong in src/shared/db/keys.ts (single source of truth for Single Table Design).",
  },
  {
    selector:
      "TemplateElement[value.raw=/^(USER|VACANCY|JOB|CHAT|APPEAL_CHAT|SUPPORT|INCIDENT|CATALOG|POST|WS_CONNECTION|AUDIT|SUSPENSION|VERIFICATION|BLOCKED_DOMAIN)#$/]",
    message:
      "Key prefixes belong in src/shared/db/keys.ts (single source of truth for Single Table Design).",
  },
];

const COMMON_RESTRICTED_SYNTAX = [
  {
    selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']",
    message: "Use src/shared/ids.ts (crypto.randomUUID / ULID) instead of Math.random() for IDs.",
  },
  {
    selector: "NewExpression[callee.name='RegExp']",
    message: "Avoid dynamic RegExp construction in request paths (ReDoS / invalid pattern errors).",
  },
  ...KEY_PREFIX_SELECTORS,
];

const PROCESS_ENV_SELECTOR = {
  selector: "MemberExpression[object.name='process'][property.name='env']",
  message: "Read environment variables only through src/config/env.ts (validated with Zod).",
};

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "coverage/**",
      "eslint.config.mjs",
      ".esbuild/**",
      "*.js",
      "*.mjs",
      "scripts/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,

  // ---------------------------------------------------------------------------
  // Legacy code (src/** except new architecture folders): keep current rules
  // until each domain is migrated (see docs/PLAN_REFACTOR_BACKEND.md).
  // ---------------------------------------------------------------------------
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // Target architecture (F1+): strict rules apply from day one.
  // Folders that do not exist yet are covered automatically when created.
  // ---------------------------------------------------------------------------
  {
    files: [
      "src/config/**/*.ts",
      "src/shared/**/*.ts",
      "src/modules/**/*.ts",
      "src/infrastructure/**/*.ts",
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": STRICT_UNUSED_VARS,
      "no-console": "error",
      "no-restricted-syntax": ["error", PROCESS_ENV_SELECTOR, ...COMMON_RESTRICTED_SYNTAX],
    },
  },

  // Config and AWS/Lambda infrastructure are the only places allowed to read process.env.
  {
    files: [
      "src/config/**/*.ts",
      "src/infrastructure/aws/**/*.ts",
      "src/infrastructure/lambda/**/*.ts",
    ],
    rules: {
      "no-restricted-syntax": ["error", ...COMMON_RESTRICTED_SYNTAX],
    },
  },

  // The structured logger is the only module allowed to use console.*.
  {
    files: ["src/shared/logger.ts"],
    rules: {
      "no-console": "off",
    },
  },

  // Key builders are the single allowed place for STD key prefixes.
  {
    files: ["src/shared/db/keys.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        PROCESS_ENV_SELECTOR,
        ...COMMON_RESTRICTED_SYNTAX.slice(0, 2),
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // Shared test utilities and characterization tests (tests/): strict typing.
  // ---------------------------------------------------------------------------
  {
    files: ["tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": STRICT_UNUSED_VARS,
      "no-console": "error",
    },
  },
);
