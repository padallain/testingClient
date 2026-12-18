const cors = require('cors');

function createCorsMiddleware(isAllowedOrigin) {
  const middleware = cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) return callback(null, true);
      console.warn(`[cors] blocked origin: ${origin}`);
      const error = new Error('Not allowed by CORS');
      error.code = 'CORS_ORIGIN_DENIED';
      return callback(error);
    },
    credentials: true,
    optionsSuccessStatus: 204,
  });

  function handleCorsError(error, req, res, next) {
    if (error.code !== 'CORS_ORIGIN_DENIED') return next(error);
    return res.status(403).json({ message: 'Origen no autorizado.' });
  }

  return [middleware, handleCorsError];
}

module.exports = { createCorsMiddleware };