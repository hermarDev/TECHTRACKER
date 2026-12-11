import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const TAILWIND_OPACITY_RE =
  /(?:^|[\s:])(?:bg|text|border|ring|fill|stroke|from|via|to|divide|placeholder|decoration|outline|shadow)-[a-z0-9-]+(?:\/[0-9]{1,3}|\/\[[^\]]+\])(?=$|\s)/;
const AVOID_ROLE_TERMS_RE =
  /\b(Coordinator|System Owner|SuperAdmin|Trainee|Intern)\b/;

function isInsideJsxUi(node) {
  let current = node.parent;
  while (current) {
    if (
      current.type === "JSXAttribute" ||
      current.type === "JSXExpressionContainer" ||
      current.type === "JSXElement" ||
      current.type === "JSXFragment"
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

const techtrackerPlugin = {
  rules: {
    "no-tailwind-opacity-modifier": {
      meta: {
        type: "suggestion",
        docs: {
          description:
            "Prefer opaque semantic DESIGN.md tokens over Tailwind opacity modifiers",
        },
        schema: [],
      },
      create(context) {
        function checkText(node, text) {
          const match = TAILWIND_OPACITY_RE.exec(text);
          if (match) {
            context.report({
              node,
              message: `Avoid Tailwind opacity modifier "${match[0].trim()}"; use opaque semantic tokens from DESIGN.md.`,
            });
          }
        }
        return {
          Literal(node) {
            if (typeof node.value === "string") {
              checkText(node, node.value);
            }
          },
          TemplateElement(node) {
            checkText(node, node.value.raw);
          },
        };
      },
    },
    "no-direct-auth-me-fetch": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Forbid direct fetch('/api/auth/me') outside src/lib/workspace-session.tsx",
        },
        schema: [],
      },
      create(context) {
        const filename = context.filename.replaceAll("\\", "/");
        if (filename.endsWith("/src/lib/workspace-session.tsx")) {
          return {};
        }
        return {
          CallExpression(node) {
            if (
              node.callee.type !== "Identifier" ||
              node.callee.name !== "fetch" ||
              node.arguments.length === 0
            ) {
              return;
            }
            const firstArg = node.arguments[0];
            const url =
              firstArg.type === "Literal" && typeof firstArg.value === "string"
                ? firstArg.value
                : firstArg.type === "TemplateLiteral" &&
                    firstArg.quasis.length === 1 &&
                    firstArg.expressions.length === 0
                  ? firstArg.quasis[0].value.raw
                  : null;
            if (url === "/api/auth/me") {
              context.report({
                node: firstArg,
                message:
                  'Direct fetch("/api/auth/me") is forbidden outside src/lib/workspace-session.tsx; use useWorkspaceSession().',
              });
            }
          },
        };
      },
    },
    "no-avoid-role-terms": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Forbid GLOSSARY.md Avoid-terms for roles in rendered UI strings",
        },
        schema: [],
      },
      create(context) {
        function checkUiText(node, text) {
          const match = AVOID_ROLE_TERMS_RE.exec(text);
          if (match) {
            context.report({
              node,
              message: `Avoid role term "${match[1]}" in UI copy; use canonical GLOSSARY.md terms (Technical Staff, System Admin, Student).`,
            });
          }
        }
        return {
          JSXText(node) {
            checkUiText(node, node.value);
          },
          Literal(node) {
            if (typeof node.value === "string" && isInsideJsxUi(node)) {
              checkUiText(node, node.value);
            }
          },
          TemplateElement(node) {
            if (isInsideJsxUi(node)) {
              checkUiText(node, node.value.raw);
            }
          },
        };
      },
    },
  },
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: {
      techtracker: techtrackerPlugin,
    },
    rules: {
      "techtracker/no-tailwind-opacity-modifier": "warn",
      "techtracker/no-direct-auth-me-fetch": "error",
      "techtracker/no-avoid-role-terms": "error",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    ".worktrees/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
