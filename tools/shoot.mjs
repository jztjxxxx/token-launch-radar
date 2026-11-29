// Render the dashboard's three screenshots from a built out/ directory (Playwright, headless
// Chromium). Serves out/ on a loopback address just for the render; the dashboard itself names
// no network address and makes no calls. Usage: node tools/shoot.mjs [outDir]
import { createServer } from 'node:http';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const outDir = process.argv[2] ?? 'out';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const server = createServer((req, res) => {
  const path = normalize(join(outDir, decodeURIComponent((req.url ?? '/').split('?')[0])));
  try {
    const body = readFileSync(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${base}/dashboard/index.html`, { waitUntil: 'networkidle' });
await page.waitForSelector('table.board tbody tr', { timeout: 15000 });
await page.waitForTimeout(350);
await page.screenshot({ path: 'screenshots/1-board.png' });

// The detail view of the board's first row.
await page.click('table.board tbody tr:first-child');
await page.waitForSelector('.detail-head h2', { timeout: 10000 });
await page.waitForTimeout(250);
await page.screenshot({ path: 'screenshots/2-detail.png' });

// A filtered view: back to the board, then the Marginal verdict tab.
await page.click('.back');
await page.waitForSelector('table.board tbody tr', { timeout: 10000 });
await page.click('button[data-verdict="MARGINAL"]');
await page.waitForTimeout(350);
await page.screenshot({ path: 'screenshots/3-filtered.png' });

await browser.close();
server.close();
for (const name of ['1-board.png', '2-detail.png', '3-filtered.png']) {
  console.log(name, statSync(join('screenshots', name)).size, 'bytes');
}
