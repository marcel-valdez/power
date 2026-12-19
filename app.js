#!/usr/bin/env node

const http = require('http');
const yargs = require('yargs');
const { hideBin } = require('yargs/helpers');
const express = require('express');
const { Server: SocketIOServer } = require('socket.io');


async function main({ port, staticPath }) {
  const [{ default: Matchmaker }, { default: MatchmakingService }] = await Promise.all([
    import('./server/matchmaker.mjs'),
    import('./server/matchmakingService.mjs')
  ]);

  const app = express();
  app.use(express.static(staticPath));

  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cookie: false,
    pingTimeout: 30000,
    pingInterval: 10000
  });
  const matchmakingService = new MatchmakingService(new Matchmaker());
  matchmakingService.attach(io);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.removeListener('error', reject);
      const address = server.address();
      const listeningPort = address && typeof address === 'object' ? address.port : port;
      console.log(`Listening on port ${listeningPort}.`);
      console.log(`Static path is: ${staticPath}.`);
      resolve();
    });
  });

  return { app, server, io, matchmakingService };
}

function parseArgs() {
  return yargs(hideBin(process.argv))
    .option('port', {
      alias: 'p',
      describe: 'Set the port on which to host the app',
      type: 'number',
      default: 80
    })
    .option('static_path', {
      alias: 's',
      describe: 'Path on which to host static files',
      type: 'string',
      default: 'dist'
    })
    .help()
    .alias('help', 'h')
    .wrap(80)
    .argv;
}

if (require.main === module) {
  const { static_path, port } = parseArgs();
  main({ port, staticPath: static_path }).catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { main, parseArgs };
