require('dotenv').config();
const { execSync } = require('child_process');
const { PrismaClient } = require('@prisma/client');
const warm = async (p) => {
  for (let i = 1; i <= 4; i++) {
    const t = Date.now();
    try { await p.$queryRaw`select 1`; return Date.now() - t; }
    catch (e) { await new Promise(r => setTimeout(r, 3000)); }
  }
  return null;
};
(async () => {
  const p = new PrismaClient();
  for (let cycle = 1; cycle <= 8; cycle++) {
    const ms = await warm(p);
    if (ms === null) { console.log('cycle ' + cycle + ': never warmed'); await new Promise(r => setTimeout(r, 15000)); continue; }
    console.log('cycle ' + cycle + ': warmed in ' + ms + 'ms -> migrate');
    try {
      const out = execSync('npx prisma migrate deploy', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      console.log(out.split('\n').filter(l => l.trim()).slice(-6).join('\n'));
      console.log('MIGRATE_OK');
      await p.$disconnect();
      return process.exit(0);
    } catch (e) {
      const msg = String(e.stdout || e.stderr || e.message);
      console.log('migrate failed: ' + msg.split('\n').filter(Boolean).slice(-3).join(' | '));
      await new Promise(r => setTimeout(r, 15000));
    }
  }
  await p.$disconnect();
  console.log('GAVE_UP');
  process.exit(1);
})();
