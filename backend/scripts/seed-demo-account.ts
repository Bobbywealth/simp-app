// Explicit, authenticated reviewer setup. Supply secrets securely as env vars.
const base = process.env.SMOKE_BASE_URL;
const token = process.env.SIMP_ADMIN_ACCESS_TOKEN;
const password = process.env.SIMP_DEMO_PASSWORD;
if (!base || !token || !password || password.length < 10) {
  console.error('Set SMOKE_BASE_URL, SIMP_ADMIN_ACCESS_TOKEN and SIMP_DEMO_PASSWORD (10+ characters).');
  process.exit(1);
}
async function main() {
  const url = new URL('/demo/seed', base!);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error('Reviewer setup requires HTTPS.');
  }
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'review@sim-p.app', password, displayName: 'Apple Reviewer', birthDate: '1995-01-15', city: 'New York, NY', occupation: 'Product designer', heightCm: 170 }),
  });
  if (!response.ok) throw new Error(`Reviewer setup failed (HTTP ${response.status}).`);
  console.log('Reviewer setup complete. Disable the demo seed flag and update App Store Connect privately.');
}
main().catch(() => { console.error('Reviewer setup failed. Check the endpoint and authorization without logging tokens.'); process.exitCode = 1; });
