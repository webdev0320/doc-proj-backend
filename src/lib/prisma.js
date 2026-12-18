const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['error'],
});

// Local development runs on SQLite (prisma/schema.local.prisma), which has no
// Json column type, so Document.checklists is stored as JSON text there.
// This middleware transparently encodes on write and decodes on read so the API
// shape is identical to PostgreSQL in production. It is only registered when
// DATABASE_URL points at a local file, so production behaviour is untouched.
const isSqlite = String(process.env.DATABASE_URL || '').startsWith('file:');

const parseChecklists = (value) => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
};

if (isSqlite && typeof prisma.$use === 'function') {
  prisma.$use(async (params, next) => {
    const isDocumentModel = params.model === 'Document';
    if (isDocumentModel) {
      const args = params.args || {};
      for (const key of ['data', 'create', 'update']) {
        const target = args[key];
        if (target && typeof target === 'object' && !Array.isArray(target) && 'checklists' in target) {
          const value = target.checklists;
          if (value != null && typeof value !== 'string') target.checklists = JSON.stringify(value);
        }
      }
    }

    const result = await next(params);

    if (!isDocumentModel && params.model !== 'Blob') return result;

    const decode = (row) => {
      if (!row || typeof row !== 'object') return row;
      if (typeof row.checklists === 'string') row = { ...row, checklists: parseChecklists(row.checklists) };
      if (Array.isArray(row.documents)) row = { ...row, documents: row.documents.map(decode) };
      return row;
    };
    return Array.isArray(result) ? result.map(decode) : decode(result);
  });
}

module.exports = { prisma, isSqlite };
