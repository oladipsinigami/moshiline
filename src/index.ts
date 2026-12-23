import { createServer } from './server.js';

async function main() {
  const { app, env } = await createServer();

  const shutdown = async (signal: string) => {
    app.log.info(`Received ${signal}; shutting down gracefully...`);
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error(err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: env.PORT, host: env.HOST });
  app.log.info(`${env.APP_NAME} ready at http://${env.HOST}:${env.PORT}`);
  app.log.info(`Browser simulator: http://localhost:${env.PORT}/simulator`);
  app.log.info(`Judge demo page:   http://localhost:${env.PORT}/demo`);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
