const config = require('../config');

function requireRelayApiKey(req, res, next) {
  if (!config.RELAY_API_KEY) {
    return next();
  }
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || token !== config.RELAY_API_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
}

module.exports = requireRelayApiKey;
