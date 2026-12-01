let passed = 0;
let failed = 0;

export function check(name, cond) {
  if (cond) {
    passed++;
  } else {
    failed++;
    process.stdout.write(`FAIL: ${name}\n`);
  }
}

export function done(suiteName) {
  process.stdout.write(`[${suiteName}] pass:${passed} fail:${failed}\n`);
  process.exit(failed > 0 ? 1 : 0);
}
