import { diagnose, inspectFiles, edition, recovery } from './match.mts';

try {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2_000_000) throw new Error();
    chunks.push(chunk);
  }
  const input: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const result =
    process.argv[2] === '--edition'
      ? edition(input)
      : process.argv[2] === '--recovery'
        ? recovery(input)
        : process.argv[2] === '--lab-files'
          ? inspectFiles(input)
          : diagnose(input);
  if (!result) throw new Error();
  console.log(JSON.stringify(result));
} catch {
  console.error('Invalid or oversized observation.');
  process.exitCode = 1;
}
