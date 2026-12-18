require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
(async () => {
  const p = new PrismaClient();
  for (let i = 1; i <= 12; i++) {
    const t = Date.now();
    try { await p.$queryRaw`select 1`; console.log('warm OK attempt ' + i + ' (' + (Date.now() - t) + 'ms)'); await p.$disconnect(); return process.exit(0); }
    catch (e) { console.log('warm fail ' + i + ' (' + (Date.now() - t) + 'ms)'); await new Promise(r => setTimeout(r, 2000)); }
  }
  console.log('warm never succeeded'); process.exit(1);
})();
