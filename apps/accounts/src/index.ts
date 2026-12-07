import { buildAccountsApp } from "./app.js";

const { app, config } = await buildAccountsApp();
await app.listen({ port: config.ACCOUNTS_PORT, host: config.ACCOUNTS_HOST });
