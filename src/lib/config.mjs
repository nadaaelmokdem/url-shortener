const num = (k, d) => (process.env[k] ? Number(process.env[k]) : d);

export function loadConfig() {
  const publicBase = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
  return {
    publicBase,
    selfHosts: publicBase ? [new URL(publicBase).hostname] : [],
    originSecret: process.env.ORIGIN_SECRET || '',
    ipSalt: process.env.IP_SALT || '',
    createLimitPerMinute: num('CREATE_LIMIT_PER_MINUTE', 20),
    redirectLimitPerMinute: num('REDIRECT_LIMIT_PER_MINUTE', 300),
    clickRetentionDays: num('CLICK_RETENTION_DAYS', 90),
  };
}
