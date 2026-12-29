import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    files: ['{server,shared,web,tools,probes/lidarr}/**/*.{mts,tsx}', '*.mts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { ignoreRestSiblings: true },
      ],
    },
  },
  {
    // No application or relative imports. Every shared component has the same
    // closed dependency set, including anything re-exported by another file.
    files: ['web/components/**/*.{ts,tsx,mts,js,jsx,mjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '^(?!react$|@heroicons/react/(?:16|20|24)/(?:outline|solid)$)',
              message: 'Pass data and callbacks into shared components.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        'ImportExpression',
        'TSImportType',
        'TSImportEqualsDeclaration',
        'MetaProperty',
        'Identifier[name=/^(require|fetch|XMLHttpRequest|WebSocket|EventSource|window|navigator|globalThis|document|localStorage|sessionStorage|indexedDB|process|eval|Function)$/]',
      ],
    },
  },
);
