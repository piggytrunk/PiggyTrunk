const http = require('http');
const fs = require('fs');
const path = require('path');

// Load local .env for development bridge only (never bundled into Flutter builds)
try {
  const envPath = path.resolve(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split('\n').forEach(line => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const [key, ...values] = trimmed.split('=');
        if (key && values.length > 0 && !process.env[key.trim()]) {
          process.env[key.trim()] = values.join('=').trim();
        }
      }
    });
  }
} catch (e) {
  console.log('Error reading .env:', e.message);
}

const { isAllowedOrigin, dispatchTemplatedEmail } = require('./api/_email-core');

const MAX_BODY_BYTES = 16 * 1024; // 16 KB cap

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');

  if (req.method === 'OPTIONS') {
    if (origin && !isAllowedOrigin(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Origin not allowed.' }));
      return;
    }
    res.writeHead(200);
    res.end();
    return;
  }

  if (req.method === 'POST') {
    let rawBody = '';
    let bodyTooLarge = false;

    req.on('data', chunk => {
      rawBody += chunk;
      if (Buffer.byteLength(rawBody) > MAX_BODY_BYTES) {
        bodyTooLarge = true;
      }
    });

    req.on('end', async () => {
      if (bodyTooLarge) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Request payload too large.' }));
        return;
      }

      try {
        const parsedBody = rawBody ? JSON.parse(rawBody) : {};
        const result = await dispatchTemplatedEmail({ req, body: parsedBody });
        res.writeHead(result.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result.json));
      } catch (err) {
        console.error('[Piggy Trunk Bridge Error]', err);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Invalid JSON request body.' }));
      }
    });
  } else {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Piggy Trunk Authenticated Email Bridge is running.');
  }
});

const PORT = Number(process.env.EMAIL_BRIDGE_PORT || 3001);
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Piggy Trunk Authenticated Email Bridge listening on http://127.0.0.1:${PORT}`);
});
