// time-stories-server.js
// Requirements from prompt:
// - Fetch https://time.com and extract the latest 6 stories highlighted on the homepage
// - Use a basic HTML processing approach (no external/internal packages for parsing)
// - Expose as a simple GET endpoint: http://<localhost>/getTimeStories
// - Return an array of { title, link } JSON objects
// - Single-file, zero dependencies (uses only Node.js built-ins)

const http = require('http');
const https = require('https');

const HOST = '0.0.0.0';
const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;

// Small HTML entity decoder for common entities we'll see on TIME.com
function decodeEntities(st) {
  if (!st) return '';
  const map = {
    '&amp;': '&',
    '&#38;': '&',
    '&apos;': "'",
    '&#39;': "'",
    '&quot;': '"',
    '&#34;': '"',
    '&lt;': '<',
    '&#60;': '<',
    '&gt;': '>',
    '&#62;': '>',
    '&nbsp;': ' ',
    '&#160;': ' '
  };
  return st.replace(/(&amp;|&#38;|&apos;|&#39;|&quot;|&#34;|&lt;|&#60;|&gt;|&#62;|&nbsp;|&#160;)/g, m => map[m] || m)
            .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
            .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
            .replace(/\s+/g, ' ') // collapse whitespace
            .trim();
}

function absoluteTimeLink(href) {
  if (!href) return null;
  if (href.startsWith('http')) return href;
  if (href.startsWith('/')) return 'https://time.com' + href;
  // Some pages use no leading slash
  return 'https://time.com/' + href.replace(/^\/*/, '');
}

function stripTags(pageHtml) {
  if (!pageHtml) return '';
  return pageHtml.replace(/<script[\s\S]*?<\/script>/gi, '')
             .replace(/<style[\s\S]*?<\/style>/gi, '')
             .replace(/<[^>]+>/g, '')
             .trim();
}

// Core: Extract latest-story links using a simple, robust approach.
// Strategy:
// 1) Try to locate a dedicated "Latest" section (various builds have used markers like
//    data-module="latest" or a heading containing "Latest" or "Latest Stories").
// 2) Within that block, collect <a> tags that look like article links (href begins with / or https://time.com/ and contains a numeric id path).
// 3) Fallback: scan the whole page for article-like links and take the first 6 distinct titles.
function extractLatestSix(html) {
  const candidates = [];

  // Normalize for easier searching
  const normalized = html.replace(/\r|\n|\t/g, ' ');

  // Attempt 1: capture a block that likely contains the Latest Stories list
  const sectionRegexes = [
    /<section[^>]*data-module\s*=\s*"latest"[\s\S]*?<\/section>/i,
    /<section[^>]*id\s*=\s*"latest"[\s\S]*?<\/section>/i,
    /<div[^>]*class\s*=\s*"[^"]*latest[^"]*"[\s\S]*?<\/div>/i,
    /<h2[^>]*>\s*Latest(?: Stories)?\s*<\/h2>[\s\S]*?(?:<\/section>|<\/div>)/i
  ];

  let latestBlock = null;
  for (const rx of sectionRegexes) {
    const m = normalized.match(rx);
    if (m) { latestBlock = m[0]; break; }
  }

  const working = latestBlock || normalized;

  // Collect anchors that look like article links
  // TIME article URLs usually look like /########/slug/ or /####/##/##/slug/ etc.
  const anchorRegex = /<a[^>]+href\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRegex.exec(working)) !== null) {
    const href = absoluteTimeLink(match[1]);
    if (!href) continue;

    // Filter for likely article URLs (contain /\d{4}/ or /\d{7,}/ etc.) and exclude tag/section pages
    const isArticleish = /time\.com\/(?:\d{4}\/\d{2}\/\d{2}\/|\d{6,}|\d{7,})/i.test(href);
    if (!isArticleish) continue;

    // Extract visible link text as title
    const rawTitle = stripTags(match[2]);
    const title = decodeEntities(rawTitle);
    if (!title || title.length < 3) continue;

    // De-duplicate by URL and by title
    if (candidates.find(c => c.link === href || c.title === title)) continue;

    candidates.push({ title, link: href });
    if (candidates.length >= 12) break; // collect a bit extra in case we need to trim
  }

  // If we still didn't get anything, as a last resort, look for JSON-LD headlines
  if (candidates.length === 0) {
    const jsonLdRegex = /"headline"\s*:\s*"([^"]+)"[\s\S]*?"url"\s*:\s*"(https?:\/\/time\.com[^"]+)"/g;

    let m;
    while ((m = jsonLdRegex.exec(normalized)) !== null) {
      const title = decodeEntities(m[1]);
      const link = decodeEntities(m[2].replace(/\\\//g, '/'));
      if (!candidates.find(c => c.link === link)) {
        candidates.push({ title, link });
      }
      if (candidates.length >= 12) break;
    }
  }

  return candidates.slice(0, 6);
}

// Fetch the homepage HTML (force identity encoding to avoid manual gzip handling)
function fetchTimeHTML() {
  const options = {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; time-scraper/1.0) Node.js',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Encoding': 'identity'
    }
  };
  return new Promise((resolve, reject) => {
    https.get('https://time.com', options, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // Follow a simple redirect if present
        https.get(res.headers.location, options, (res2) => collect(res2, resolve, reject)).on('error', reject);
      } else {
        collect(res, resolve, reject);
      }
    }).on('error', reject);
  });

  function collect(stream, resolve, reject) {
    let data = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => (data += chunk));
    stream.on('end', () => resolve(data));
    stream.on('error', reject);
  }
} 

function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

// HTTP server
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url && req.url.startsWith('/getTimeStories')) {
    try {
      const html = await fetchTimeHTML();
      const items = extractLatestSix(html);

      // Defensive: ensure shape and trim to exactly 6 if available
      const result = items.slice(0, 6).map(x => ({ title: x.title, link: x.link }));

      if (result.length === 0) {
        return sendJSON(res, 502, { error: 'Could not find latest stories on time.com. Structure may have changed.' });
      }

      return sendJSON(res, 200, result);
    } catch (err) {
      return sendJSON(res, 500, { error: 'Failed to fetch or parse time.com', details: String(err && err.message || err) });
    }
  }

  // Basic health route & docs
  if (req.method === 'GET' && (req.url === '/' || req.url === '/health')) {
    return sendJSON(res, 200, {
      status: 'ok',
      usage: `GET http://localhost:${PORT}/getTimeStories`,
      source: 'https://time.com',
    });
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

server.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});







