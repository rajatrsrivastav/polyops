const configuredOrigin = process.env.EXPO_PUBLIC_API_URL?.trim() || 'https://polyops-api.rajatsrivastav.dev';

// An unsafe override must never send rehearsal credentials to the hosted default.
export const apiOrigin = /^https:\/\/[^/\s]/i.test(configuredOrigin) ? configuredOrigin : '';
