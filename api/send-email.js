const { isAllowedOrigin, dispatchTemplatedEmail } = require('./_email-core');

function applyCorsHeaders(req, res) {
  const origin = req.headers?.origin || '';
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

module.exports = async (req, res) => {
  applyCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    const origin = req.headers?.origin || '';
    if (origin && !isAllowedOrigin(origin)) {
      return res.status(403).json({ success: false, error: 'Origin not allowed.' });
    }
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed. Use POST.' });
  }

  try {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch (_) {
        return res.status(400).json({ success: false, error: 'Invalid JSON request body.' });
      }
    }

    const result = await dispatchTemplatedEmail({ req, body });
    return res.status(result.status).json(result.json);
  } catch (error) {
    console.error('[Vercel Email API] Unexpected error:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error while processing email request.',
    });
  }
};
