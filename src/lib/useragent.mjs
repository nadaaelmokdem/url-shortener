// Tiny dependency-free UA classifier; good enough for dashboard buckets.
export function parseUserAgent(ua = '') {
  const s = ua.toLowerCase();
  const bot = /bot|crawler|spider|slurp|facebookexternalhit|preview|curl|wget|python-requests|k6|httpclient|headless/.test(s);

  let device = 'desktop';
  if (bot) device = 'bot';
  else if (/ipad|tablet|kindle|silk|(android(?!.*mobile))/.test(s)) device = 'tablet';
  else if (/mobi|iphone|ipod|android.*mobile|windows phone/.test(s)) device = 'mobile';

  let browser = 'other';
  if (/edg\//.test(s)) browser = 'Edge';
  else if (/opr\/|opera/.test(s)) browser = 'Opera';
  else if (/samsungbrowser/.test(s)) browser = 'Samsung';
  else if (/firefox|fxios/.test(s)) browser = 'Firefox';
  else if (/chrome|crios|chromium/.test(s)) browser = 'Chrome';
  else if (/safari/.test(s)) browser = 'Safari';
  else if (bot) browser = 'bot';

  let os = 'other';
  if (/windows/.test(s)) os = 'Windows';
  else if (/iphone|ipad|ipod|ios/.test(s)) os = 'iOS';
  else if (/android/.test(s)) os = 'Android';
  else if (/mac os|macintosh/.test(s)) os = 'macOS';
  else if (/linux/.test(s)) os = 'Linux';

  return { device, browser, os, bot };
}

export function referrerHost(ref) {
  if (!ref) return 'direct';
  try { return new URL(ref).hostname.replace(/^www\./, '') || 'direct'; } catch { return 'unknown'; }
}
