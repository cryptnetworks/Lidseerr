import test from 'node:test';
import assert from 'node:assert/strict';
import { ESLint } from 'eslint';

test('shared controls can import presentation libraries but cannot use app services or storage', async () => {
  const lint = new ESLint();
  const check = async (source: string) => {
    const [result] = await lint.lintText(source, {
      filePath: 'web/components/Test.tsx',
    });
    return result.messages.map((message) => message.ruleId);
  };
  assert.deepEqual(
    await check("import 'react'; import '@heroicons/react/24/outline';"),
    [],
  );
  for (const example of [
    "import '../api.mts';",
    "export * from '../../server/auth.mts';",
    "import '@heroicons/react/24/outline/../../shared';",
    "import('react');",
    "fetch('/api/v1/session');",
    "sessionStorage.getItem('session');",
  ])
    assert(
      (await check(example)).some((name) => name?.startsWith('no-restricted-')),
      example,
    );
});
