const config = {
  PORT: parseInt(process.env.PORT || '3000', 10),
  CALLBACK_SECRET: process.env.CALLBACK_SECRET || '',
  MAX_SIGNATURE_AGE_SEC: parseInt(process.env.MAX_SIGNATURE_AGE_SEC || '300', 10),
  JOB_TTL_SEC: parseInt(process.env.JOB_TTL_SEC || '3600', 10),
  MAX_QUEUE_SIZE: parseInt(process.env.MAX_QUEUE_SIZE || '1000', 10),
  RELAY_API_KEY: process.env.RELAY_API_KEY || '',
};

module.exports = config;
