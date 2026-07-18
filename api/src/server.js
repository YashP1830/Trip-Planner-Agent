import { createApp } from './app.js';
import { config } from './config.js';
import { initDb, closeDb } from './db.js';

async function main() {
  await initDb();

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`API gateway listening on http://localhost:${config.port}`);
    console.log(`Proxying agent requests to ${config.pythonBaseUrl}`);
  });

  // SSE runs can be long. Node's 5s default header timeout and 120s request
  // timeout would sever a slow trip mid-plan, so both are relaxed here.
  server.headersTimeout = 0;
  server.requestTimeout = 0;

  const shutdown = async (signal) => {
    console.log(`\n${signal} received, shutting down.`);
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start API gateway:', err.message);
  process.exit(1);
});
