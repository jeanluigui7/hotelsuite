import pino from 'pino';
import { env } from './env';

const isDev = env.NODE_ENV === 'development';

/**
 * Nunca escribir credenciales en los logs: pino-http registra las cabeceras de cada petición
 * (token de acceso en Authorization y token de refresco en la cookie). Se ocultan aquí para
 * que aplique a todo log, también a errores de clientes HTTP que incluyan cabeceras.
 */
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers.apikey',
  'res.headers["set-cookie"]',
  'err.config.headers.Authorization',
  'err.config.headers.authorization',
  'err.config.headers.apikey',
];

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: { paths: REDACT_PATHS, censor: '[oculto]' },
  transport: isDev
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:HH:MM:ss',
          ignore: 'pid,hostname',
        },
      }
    : undefined,
});
