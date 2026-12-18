const express = require('express');
const { prisma } = require('../lib/prisma');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { updateEnv } = require('../utils/env');

const router = express.Router();

// Case-insensitive matching (`mode`) is a PostgreSQL-only Prisma option.
// Local SQLite's `contains` already matches ASCII case-insensitively, so the
// flag is dropped there and PostgreSQL keeps its current behaviour.
const insensitiveMode = String(process.env.DATABASE_URL || '').startsWith('file:')
  ? {}
  : { mode: 'insensitive' };

// Temporary helper to seed production database from backend environment variables
router.get('/temp-seed', async (req, res) => {
  try {
    const s = await prisma.storageSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        provider: 'SFTP',
        sftpHost: process.env.SFTP_HOST,
        sftpPort: parseInt(process.env.SFTP_PORT || '22'),
        sftpUser: process.env.SFTP_USERNAME,
        sftpPass: process.env.SFTP_PASSWORD
      },
      update: {
        provider: 'SFTP',
        sftpHost: process.env.SFTP_HOST,
        sftpPort: parseInt(process.env.SFTP_PORT || '22'),
        sftpUser: process.env.SFTP_USERNAME,
        sftpPass: process.env.SFTP_PASSWORD
      }
    });
    res.json({ success: true, message: 'Production DB seeded successfully!', provider: s.provider, sftpHost: s.sftpHost, sftpUser: s.sftpUser });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Apply auth protection to all routes in this file
router.use(authMiddleware);

// --- USER MANAGEMENT ---

// GET /api/admin/users - List all employees
router.get('/users', adminMiddleware, async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { blobs: true, documents: true }
        }
      }
    });
    // Remove passwords before sending
    const safeUsers = users.map(u => {
      const { password, ...safe } = u;
      return safe;
    });
    res.json({ success: true, data: safeUsers });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/admin/users - Create new user (Admin only, does NOT set session)
router.post('/users', adminMiddleware, async (req, res) => {
  const { email, password, name, role } = req.body;
  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Email and password are required' });
  }

  try {
    const bcrypt = require('bcryptjs');
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(400).json({ success: false, message: 'User already exists' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        name,
        role: role || 'OPERATOR',
      },
    });

    const { password: _, ...safeUser } = user;
    res.json({ success: true, data: safeUser });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/admin/users/:id/reset-password - Reset user password
router.post('/users/:id/reset-password', adminMiddleware, async (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ success: false, message: 'Password is required' });

  try {
    const bcrypt = require('bcryptjs');
    const hashedPassword = await bcrypt.hash(password, 10);
    await prisma.user.update({
      where: { id: req.params.id },
      data: { password: hashedPassword }
    });
    res.json({ success: true, message: 'Password reset successfully' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/admin/users/:id - Update user role or status
router.patch('/users/:id', adminMiddleware, async (req, res) => {
  const { role, status, name } = req.body;
  try {
    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { role, status, name }
    });
    res.json({ success: true, data: user });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/admin/users/:id - Remove user
router.delete('/users/:id', adminMiddleware, async (req, res) => {
  try {
    await prisma.user.delete({ where: { id: req.params.id } });
    res.json({ success: true, message: 'User deleted successfully' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- DOCUMENT TEMPLATES (SCHEMA CONFIG) ---

// GET /api/admin/doc-types
router.get('/doc-types', async (req, res) => {
  try {
    const types = await prisma.configuredDocType.findMany({
      orderBy: { label: 'asc' }
    });
    res.json({ success: true, data: types });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/admin/doc-types - Add new template
router.post('/doc-types', adminMiddleware, async (req, res) => {
  const { code, label, description, isCommon } = req.body;
  try {
    const type = await prisma.configuredDocType.create({
      data: { code, label, description, isCommon }
    });
    res.json({ success: true, data: type });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/admin/doc-types/:id - Update template
router.patch('/doc-types/:id', adminMiddleware, async (req, res) => {
  const { code, label, description, isCommon } = req.body;
  try {
    const type = await prisma.configuredDocType.update({
      where: { id: req.params.id },
      data: { code, label, description, isCommon }
    });
    res.json({ success: true, data: type });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/admin/doc-types/:id
router.delete('/doc-types/:id', adminMiddleware, async (req, res) => {
  try {
    await prisma.configuredDocType.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- CHECKLISTS ---

// GET /api/admin/checklists
router.get('/checklists', async (req, res) => {
  try {
    const items = await prisma.checklistItem.findMany({
      orderBy: { createdAt: 'asc' }
    });
    res.json({ success: true, data: items });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/admin/checklists
router.post('/checklists', adminMiddleware, async (req, res) => {
  const { text } = req.body;
  try {
    const item = await prisma.checklistItem.create({
      data: { text }
    });
    res.json({ success: true, data: item });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/admin/checklists/:id
router.delete('/checklists/:id', adminMiddleware, async (req, res) => {
  try {
    await prisma.checklistItem.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- STORAGE SETTINGS ---

// GET /api/admin/storage-settings
router.get('/storage-settings', adminMiddleware, async (req, res) => {
  try {
    let settings = await prisma.storageSettings.findUnique({ where: { id: 'default' } });
    if (!settings) {
      settings = await prisma.storageSettings.create({ data: { id: 'default' } });
    }
    res.json({ success: true, data: settings });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- ENGINE / PROCESSING INSIGHTS ---

// GET /api/admin/engine/errors - recent engine-related audit logs
router.get('/engine/errors', adminMiddleware, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit || '50', 10);
    const logs = await prisma.auditLog.findMany({
      where: { action: { in: ['ENGINE_FAILED', 'ENGINE_FAILED_TRIGGER', 'ENGINE_ATTEMPT', 'ENGINE_REQUEUE', 'ENGINE_TRIGGERED'] } },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { blob: { select: { id: true, filename: true, status: true } } }
    });
    res.json({ success: true, data: logs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/admin/engine/failed-blobs - list blobs currently marked FAILED
router.get('/engine/failed-blobs', adminMiddleware, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit || '100', 10);
    const blobs = await prisma.blob.findMany({
      where: { status: 'FAILED' },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      include: { _count: { select: { pages: true, documents: true } } }
    });
    res.json({ success: true, data: blobs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/admin/storage-settings
router.put('/storage-settings', adminMiddleware, async (req, res) => {
  try {
    const data = req.body;
    // Don't update id
    delete data.id;
    delete data.updatedAt;

    const settings = await prisma.storageSettings.upsert({
      where: { id: 'default' },
      create: { id: 'default', ...data },
      update: { ...data }
    });

    // Update .env file
    const envUpdates = {};
    if (data.provider === 'SFTP') {
      if (data.sftpHost) envUpdates.SFTP_HOST = data.sftpHost;
      if (data.sftpPort) envUpdates.SFTP_PORT = data.sftpPort;
      if (data.sftpUser) envUpdates.SFTP_USERNAME = data.sftpUser;
      if (data.sftpPass) envUpdates.SFTP_PASSWORD = data.sftpPass;
    } else if (data.provider === 'S3') {
      if (data.s3Bucket) envUpdates.S3_BUCKET = data.s3Bucket;
      if (data.s3Region) envUpdates.S3_REGION = data.s3Region;
      if (data.s3AccessKey) envUpdates.S3_ACCESS_KEY = data.s3AccessKey;
      if (data.s3SecretKey) envUpdates.S3_SECRET_KEY = data.s3SecretKey;
    }
    
    if (Object.keys(envUpdates).length > 0) {
      updateEnv(envUpdates);
    }

    res.json({ success: true, data: settings });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- DOCUMENT INDEXING (Per-Blob View) ---

// GET /api/admin/blobs - List all blobs with document counts (searchable, paginated)
router.get('/blobs', adminMiddleware, async (req, res) => {
  try {
    const { search, page = 1, limit = 50 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const where = search
      ? {
          OR: [
            { filename: { contains: search, ...insensitiveMode } },
            { batchNo: { contains: search, ...insensitiveMode } },
          ],
        }
      : {};

    const [blobs, total] = await Promise.all([
      prisma.blob.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take: parseInt(limit),
        include: {
          _count: { select: { documents: true, pages: true } },
        },
      }),
      prisma.blob.count({ where }),
    ]);

    res.json({ success: true, data: blobs, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/admin/documents - All documents uploaded by users (flat list, searchable, paginated)
router.get('/documents', adminMiddleware, async (req, res) => {
  try {
    const { search, userId, documentType, page = 1, limit = 50 } = req.query;
    const pageNum = Math.max(parseInt(page) || 1, 1);
    const take = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
    const skip = (pageNum - 1) * take;

    const and = [];
    if (userId) and.push({ userId });
    if (documentType) and.push({ documentType });
    if (search) {
      and.push({
        OR: [
          { name: { contains: search, ...insensitiveMode } },
          { documentType: { contains: search, ...insensitiveMode } },
          { blob: { filename: { contains: search, ...insensitiveMode } } },
          { blob: { batchNo: { contains: search, ...insensitiveMode } } },
          { user: { email: { contains: search, ...insensitiveMode } } },
          { user: { name: { contains: search, ...insensitiveMode } } },
        ],
      });
    }
    const where = and.length ? { AND: and } : {};

    const [documents, total] = await Promise.all([
      prisma.document.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          user: { select: { id: true, name: true, email: true } },
          blob: { select: { id: true, filename: true, batchNo: true, status: true } },
          _count: { select: { pages: true, extractedValues: true } },
        },
      }),
      prisma.document.count({ where }),
    ]);

    res.json({ success: true, data: documents, total, page: pageNum, limit: take });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/admin/blobs/:id/documents - Get all documents for a blob with pages and extracted data
router.get('/blobs/:id/documents', adminMiddleware, async (req, res) => {
  try {
    const documents = await prisma.document.findMany({
      where: { blobId: req.params.id },
      include: {
        pages: {
          include: {
            page: {
              include: { extractedValues: true },
            },
          },
          orderBy: { order: 'asc' },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const blob = await prisma.blob.findUnique({
      where: { id: req.params.id },
      select: { id: true, filename: true, batchNo: true, pageCount: true, status: true },
    });

    res.json({ success: true, data: { blob, documents } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/admin/documents/:id/rename - Update document name and/or documentType
router.patch('/documents/:id/rename', adminMiddleware, async (req, res) => {
  const { name, documentType } = req.body;
  try {
    const doc = await prisma.$transaction(async (tx) => {
      const updated = await tx.document.update({
        where: { id: req.params.id },
        data: {
          ...(name !== undefined && { name }),
          ...(documentType !== undefined && { documentType }),
        },
        include: {
          pages: {
            include: { page: { include: { extractedValues: true } } },
            orderBy: { order: 'asc' },
          },
        },
      });

      // Update extractedValues documentName if documentType changed
      if (documentType) {
        const docPages = await tx.documentPage.findMany({
          where: { documentId: req.params.id },
        });
        const pageIds = docPages.map(dp => dp.pageId);
        if (pageIds.length > 0) {
          await tx.extractedValue.updateMany({
            where: { pageId: { in: pageIds } },
            data: { documentName: documentType, documentId: req.params.id },
          });
        }
      }

      await tx.auditLog.create({
        data: {
          blobId: updated.blobId,
          documentId: updated.id,
          action: 'ADMIN_RENAME',
          payload: JSON.stringify({ name, documentType, performedBy: req.user?.id }),
        },
      });

      return updated;
    });

    res.json({ success: true, data: doc });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/admin/documents/:id/extracted-data - Update extracted values for a document's pages
router.patch('/documents/:id/extracted-data', adminMiddleware, async (req, res) => {
  const { extractedData, pageId } = req.body;
  try {
    const doc = await prisma.$transaction(async (tx) => {
      const document = await tx.document.findUnique({
        where: { id: req.params.id },
        include: { pages: { include: { page: true }, orderBy: { order: 'asc' } } },
      });

      if (!document) throw new Error('Document not found');

      const targetPageId = pageId || document.pages[0]?.pageId;
      if (!targetPageId) throw new Error('No pages found for this document');

      const pageRecord = await tx.page.findUnique({ where: { id: targetPageId } });
      if (!pageRecord) throw new Error('Page not found');

      // Delete existing extracted values for this page and re-insert
      await tx.extractedValue.deleteMany({ where: { pageId: targetPageId } });

      if (extractedData && Object.keys(extractedData).length > 0) {
        await tx.extractedValue.createMany({
          data: Object.entries(extractedData).map(([fieldName, extractedValue]) => ({
            blobId: document.blobId,
            pageId: targetPageId,
            documentId: document.id,
            documentName: document.documentType || 'UNCLASSIFIED',
            fieldName,
            extractedValue: extractedValue != null ? String(extractedValue) : '',
          })),
        });
      }

      await tx.auditLog.create({
        data: {
          blobId: document.blobId,
          documentId: document.id,
          action: 'ADMIN_UPDATE_EXTRACTED_DATA',
          payload: JSON.stringify({ pageId: targetPageId, fields: Object.keys(extractedData || {}), performedBy: req.user?.id }),
        },
      });

      const updated = await tx.document.findUnique({
        where: { id: req.params.id },
        include: {
          pages: { include: { page: true }, orderBy: { order: 'asc' } },
          extractedValues: true,
        },
      });

      return updated;
    });

    res.json({ success: true, data: doc });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── UPLOADED PACKAGES (one package = one uploaded blob) ─────────────────────
// Admin tools that work on a whole package: list packages, view a package's
// pages / documents / extracted values / checklist, and set AI page
// classifications, extracted values and the Missing Document Checklist from JSON.

const MAX_JSON_ENTRIES = 5000;
const sourceName = (source) => (typeof source === 'string' ? source.slice(0, 200) : null);

// GET /api/admin/packages - All uploaded packages with uploader + counts (searchable, paginated)
router.get('/packages', adminMiddleware, async (req, res) => {
  try {
    const { search, userId, status, page = 1, limit = 50 } = req.query;
    const pageNum = Math.max(parseInt(page) || 1, 1);
    const take = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
    const skip = (pageNum - 1) * take;

    const and = [];
    if (userId) and.push({ userId });
    if (status) and.push({ status });
    if (search) {
      and.push({
        OR: [
          { filename: { contains: search, ...insensitiveMode } },
          { batchNo: { contains: search, ...insensitiveMode } },
          { user: { email: { contains: search, ...insensitiveMode } } },
          { user: { name: { contains: search, ...insensitiveMode } } },
        ],
      });
    }
    const where = and.length ? { AND: and } : {};

    const [blobs, total] = await Promise.all([
      prisma.blob.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          user: { select: { id: true, name: true, email: true } },
          _count: { select: { documents: true, pages: true, extractedValues: true } },
        },
      }),
      prisma.blob.count({ where }),
    ]);

    // Number of distinct checklist questions answered per package
    const ids = blobs.map(b => b.id);
    const results = ids.length
      ? await prisma.documentChecklistResult.findMany({
          where: { document: { blobId: { in: ids } } },
          select: { checklistItemId: true, document: { select: { blobId: true } } },
        })
      : [];
    const questionsByBlob = new Map();
    for (const r of results) {
      const key = r.document.blobId;
      if (!questionsByBlob.has(key)) questionsByBlob.set(key, new Set());
      questionsByBlob.get(key).add(r.checklistItemId);
    }

    const data = blobs.map(b => ({ ...b, checklistCount: questionsByBlob.get(b.id)?.size || 0 }));
    res.json({ success: true, data, total, page: pageNum, limit: take });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Collapses per-document checklist rows into one answer per question for the package.
// The most common answer wins; `mixed` tells the admin documents disagree.
const summarisePackageChecklist = (rows) => {
  const byQuestion = new Map();
  for (const r of rows) {
    if (!byQuestion.has(r.checklistItemId)) byQuestion.set(r.checklistItemId, { question: r.checklistItem?.text || '', rows: [] });
    byQuestion.get(r.checklistItemId).rows.push(r);
  }
  return [...byQuestion.entries()].map(([checklistItemId, { question, rows: list }]) => {
    const counts = new Map();
    list.forEach(r => counts.set(r.answer || '', (counts.get(r.answer || '') || 0) + 1));
    const [answer] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const sample = list.find(r => (r.answer || '') === answer) || list[0];
    return {
      checklistItemId,
      question,
      answer: answer || null,
      comment: sample.comment || null,
      flagged: list.some(r => r.flagged),
      documents: list.length,
      mixed: counts.size > 1,
    };
  }).sort((a, b) => a.question.localeCompare(b.question));
};

// GET /api/admin/packages/:id - One package with pages, documents, extracted values and checklist
router.get('/packages/:id', adminMiddleware, async (req, res) => {
  try {
    const blob = await prisma.blob.findUnique({
      where: { id: req.params.id },
      select: {
        id: true, filename: true, batchNo: true, pageCount: true, status: true, createdAt: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });
    if (!blob) return res.status(404).json({ success: false, error: 'Package not found' });

    const [pages, documents, values, checklistRows] = await Promise.all([
      prisma.page.findMany({
        where: { blobId: blob.id },
        orderBy: { pageIndex: 'asc' },
        select: { id: true, pageIndex: true, aiLabel: true, confidenceScore: true },
      }),
      prisma.document.findMany({
        where: { blobId: blob.id },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, name: true, documentType: true, status: true,
          pages: { select: { pageId: true, order: true }, orderBy: { order: 'asc' } },
        },
      }),
      prisma.extractedValue.findMany({
        where: { blobId: blob.id },
        select: { id: true, pageId: true, documentId: true, documentName: true, fieldName: true, extractedValue: true, qaValue: true },
      }),
      prisma.documentChecklistResult.findMany({
        where: { document: { blobId: blob.id } },
        include: { checklistItem: { select: { text: true } } },
      }),
    ]);

    res.json({
      success: true,
      data: {
        blob,
        pages,
        documents: documents.map(d => ({ ...d, pageIds: d.pages.map(p => p.pageId), pages: undefined })),
        extractedValues: values,
        checklist: summarisePackageChecklist(checklistRows),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/admin/packages/:id/ai-labels - Set page AI classifications for a package from JSON
// body: { updates: [{ pageIndex (0-based), aiLabel }], regroup?: boolean, source?: string }
// With `regroup`, the package's documents are rebuilt as contiguous runs of the
// same label; checklist answers are carried over and extracted values re-linked.
router.patch('/packages/:id/ai-labels', adminMiddleware, async (req, res) => {
  try {
    const { updates, regroup, source } = req.body || {};
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ success: false, error: 'No label updates provided' });
    }
    if (updates.length > MAX_JSON_ENTRIES) {
      return res.status(400).json({ success: false, error: `Too many updates (max ${MAX_JSON_ENTRIES})` });
    }

    const clean = new Map();
    for (const u of updates) {
      const pageIndex = Number(u && u.pageIndex);
      const aiLabel = typeof u?.aiLabel === 'string' ? u.aiLabel.trim() : '';
      if (!Number.isInteger(pageIndex) || pageIndex < 0 || !aiLabel || aiLabel.length > 200) {
        return res.status(400).json({ success: false, error: `Invalid update entry: ${JSON.stringify(u)}` });
      }
      clean.set(pageIndex, aiLabel); // last entry wins
    }

    const blob = await prisma.blob.findUnique({ where: { id: req.params.id }, select: { id: true, userId: true } });
    if (!blob) return res.status(404).json({ success: false, error: 'Package not found' });

    const pages = await prisma.page.findMany({
      where: { blobId: blob.id },
      orderBy: { pageIndex: 'asc' },
      select: { id: true, pageIndex: true, aiLabel: true },
    });
    if (!pages.length) return res.status(400).json({ success: false, error: 'This package has no pages yet' });
    const byIndex = new Map(pages.map(p => [p.pageIndex, p]));

    const changed = [...clean.entries()].filter(([idx, label]) => byIndex.has(idx) && (byIndex.get(idx).aiLabel || '') !== label);
    const matched = [...clean.keys()].filter(idx => byIndex.has(idx)).length;

    const summary = await prisma.$transaction(async (tx) => {
      // 1. Page labels (one updateMany per distinct label)
      const idsByLabel = new Map();
      for (const [idx, label] of changed) {
        if (!idsByLabel.has(label)) idsByLabel.set(label, []);
        idsByLabel.get(label).push(byIndex.get(idx).id);
      }
      for (const [label, ids] of idsByLabel) {
        await tx.page.updateMany({ where: { id: { in: ids } }, data: { aiLabel: label } });
      }

      let documentsCreated = null;
      if (regroup) {
        // 2. Keep the package's checklist answers so they survive the rebuild
        const oldResults = await tx.documentChecklistResult.findMany({
          where: { document: { blobId: blob.id } },
          include: { checklistItem: { select: { text: true } } },
        });
        const carry = summarisePackageChecklist(oldResults);

        // 3. Rebuild documents as contiguous runs of the same label
        const finalPages = pages.map(p => ({ ...p, aiLabel: clean.get(p.pageIndex) ?? p.aiLabel ?? 'UNCLASSIFIED' }));
        const runs = [];
        for (const p of finalPages) {
          const last = runs[runs.length - 1];
          if (last && last.label === p.aiLabel && last.pages[last.pages.length - 1].pageIndex === p.pageIndex - 1) last.pages.push(p);
          else runs.push({ label: p.aiLabel, pages: [p] });
        }

        await tx.document.deleteMany({ where: { blobId: blob.id } });

        const newDocIds = [];
        for (const run of runs) {
          const first = run.pages[0].pageIndex + 1;
          const last = run.pages[run.pages.length - 1].pageIndex + 1;
          const doc = await tx.document.create({
            data: {
              userId: blob.userId,
              blobId: blob.id,
              name: `${run.label} (${first === last ? `p.${first}` : `p.${first}-${last}`})`,
              documentType: run.label,
              status: 'AI_CLASSIFIED',
            },
          });
          newDocIds.push(doc.id);
          const pageIds = run.pages.map(p => p.id);
          await tx.documentPage.createMany({
            data: run.pages.map((p, order) => ({ documentId: doc.id, pageId: p.id, order })),
          });
          await tx.extractedValue.updateMany({
            where: { pageId: { in: pageIds } },
            data: { documentId: doc.id, documentName: run.label },
          });
        }

        if (carry.length) {
          await tx.documentChecklistResult.createMany({
            data: newDocIds.flatMap(documentId => carry.map(c => ({
              documentId,
              checklistItemId: c.checklistItemId,
              answer: c.answer,
              comment: c.comment,
              flagged: c.flagged,
            }))),
          });
        }
        documentsCreated = runs.length;
      }

      const result = {
        updated: changed.length,
        unchanged: matched - changed.length,
        outsidePackage: clean.size - matched,
        documentsCreated,
        source: sourceName(source),
      };

      if (changed.length || regroup) {
        await tx.auditLog.create({
          data: {
            blobId: blob.id,
            action: 'ADMIN_IMPORT_AI_LABELS',
            payload: JSON.stringify({ ...result, regroup: !!regroup, performedBy: req.user?.id }),
            performedBy: req.user?.email || 'admin',
          },
        });
      }
      return result;
    }, { timeout: 60000, maxWait: 10000 });

    res.json({ success: true, data: summary });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/admin/packages/:id/extracted-values - Set extracted values for a package from JSON
// body: { values: [{ pageIndex (0-based) | pageId, fieldName, value }], mode?: 'merge' | 'replace', source? }
// merge   → only the given (page, field) pairs are written; everything else is kept
// replace → every extracted value in the package is removed first
router.patch('/packages/:id/extracted-values', adminMiddleware, async (req, res) => {
  try {
    const { values, mode = 'merge', source } = req.body || {};
    if (!Array.isArray(values) || values.length === 0) {
      return res.status(400).json({ success: false, error: 'No extracted values provided' });
    }
    if (values.length > MAX_JSON_ENTRIES) {
      return res.status(400).json({ success: false, error: `Too many values (max ${MAX_JSON_ENTRIES})` });
    }
    if (!['merge', 'replace'].includes(mode)) {
      return res.status(400).json({ success: false, error: "mode must be 'merge' or 'replace'" });
    }

    const blob = await prisma.blob.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!blob) return res.status(404).json({ success: false, error: 'Package not found' });

    const [pages, docPages] = await Promise.all([
      prisma.page.findMany({ where: { blobId: blob.id }, select: { id: true, pageIndex: true, aiLabel: true } }),
      prisma.documentPage.findMany({
        where: { document: { blobId: blob.id } },
        select: { pageId: true, document: { select: { id: true, documentType: true } } },
      }),
    ]);
    const pageById = new Map(pages.map(p => [p.id, p]));
    const pageByIndex = new Map(pages.map(p => [p.pageIndex, p]));
    const docByPage = new Map(docPages.map(dp => [dp.pageId, dp.document]));

    const rows = new Map(); // `${pageId}\u0000${fieldName}` → row (last entry wins)
    for (const v of values) {
      const page = v?.pageId ? pageById.get(v.pageId) : pageByIndex.get(Number(v?.pageIndex));
      const fieldName = typeof v?.fieldName === 'string' ? v.fieldName.trim() : '';
      if (!page) return res.status(400).json({ success: false, error: `Page not found in this package: ${JSON.stringify(v)}` });
      if (!fieldName || fieldName.length > 300) return res.status(400).json({ success: false, error: `Invalid field name: ${JSON.stringify(v)}` });
      const raw = v.value;
      const value = raw == null ? '' : typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
      if (value.length > 20000) return res.status(400).json({ success: false, error: `Value too long for field "${fieldName}"` });
      const doc = docByPage.get(page.id);
      rows.set(`${page.id}\u0000${fieldName}`, {
        blobId: blob.id,
        pageId: page.id,
        documentId: doc?.id || null,
        documentName: doc?.documentType || page.aiLabel || 'UNCLASSIFIED',
        fieldName,
        extractedValue: value,
      });
    }
    const list = [...rows.values()];

    const summary = await prisma.$transaction(async (tx) => {
      let removed = 0;
      if (mode === 'replace') {
        removed = (await tx.extractedValue.deleteMany({ where: { blobId: blob.id } })).count;
      } else {
        const fieldsByPage = new Map();
        list.forEach(r => {
          if (!fieldsByPage.has(r.pageId)) fieldsByPage.set(r.pageId, []);
          fieldsByPage.get(r.pageId).push(r.fieldName);
        });
        for (const [pageId, fields] of fieldsByPage) {
          removed += (await tx.extractedValue.deleteMany({ where: { pageId, fieldName: { in: fields } } })).count;
        }
      }
      await tx.extractedValue.createMany({ data: list });

      const result = {
        written: list.length,
        replaced: mode === 'replace' ? removed : Math.min(removed, list.length),
        pages: new Set(list.map(r => r.pageId)).size,
        mode,
        source: sourceName(source),
      };
      await tx.auditLog.create({
        data: {
          blobId: blob.id,
          action: 'ADMIN_SET_EXTRACTED_VALUES',
          payload: JSON.stringify({ ...result, performedBy: req.user?.id }),
          performedBy: req.user?.email || 'admin',
        },
      });
      return result;
    }, { timeout: 60000, maxWait: 10000 });

    res.json({ success: true, data: summary });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Missing Document Checklist ────────────────────────────────────────────
// Accepts the same shapes the admin UI parses: report tuples ["Note", "YES"],
// objects ({ document: "Note", answer: "Yes", ... }) and a flat { "Note": "Yes" }
// map. Entries are stored as "Is <Document> Available In Package ?" unless the
// text already reads as a question.
const CL_NAME_KEYS = ['name', 'document', 'documentName', 'document_name', 'documentType', 'doc', 'item', 'label', 'question'];
const CL_ANSWER_KEYS = ['answer', 'status', 'category', 'available', 'value'];
const CL_COMMENT_KEYS = ['comment', 'notes', 'note', 'remark'];

const pickStr = (obj, keys) => {
  for (const k of keys) {
    const v = obj?.[k];
    if (v == null || v === '') continue;
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  }
  return null;
};

const normaliseAnswer = (value) => {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (/^(y|yes|true|1|available|present|found)$/i.test(s)) return 'Yes';
  if (/^(n|no|false|0|missing|not\s*available|absent)$/i.test(s)) return 'No';
  return s;
};

const toQuestion = (name) => {
  const trimmed = String(name).trim();
  return /\?\s*$/.test(trimmed) ? trimmed : `Is ${trimmed} Available In Package ?`;
};

const normaliseChecklistItems = (input) => {
  const out = [];
  const push = (name, answer, comment, flagged) => {
    const question = toQuestion(name);
    if (question && question.length <= 300) {
      out.push({
        question,
        answer: normaliseAnswer(answer),
        comment: comment == null || comment === '' ? null : String(comment).slice(0, 500),
        flagged: !!flagged,
      });
    }
  };

  if (Array.isArray(input)) {
    for (const entry of input) {
      if (Array.isArray(entry)) {
        const [name, answer, comment] = entry;
        if (name != null && name !== '') push(name, answer, comment, false);
      } else if (entry && typeof entry === 'object') {
        const name = pickStr(entry, CL_NAME_KEYS);
        if (name) push(name, pickStr(entry, CL_ANSWER_KEYS), pickStr(entry, CL_COMMENT_KEYS), entry.flagged === true || entry.flag === true);
      }
    }
    return out;
  }

  if (input && typeof input === 'object') {
    for (const [name, value] of Object.entries(input)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        push(name, pickStr(value, CL_ANSWER_KEYS), pickStr(value, CL_COMMENT_KEYS), value.flagged === true || value.flag === true);
      } else {
        push(name, value, null, false);
      }
    }
  }
  return out;
};

// PATCH /api/admin/packages/:id/missing-checklist - Set a package's Missing Document Checklist from JSON
// body: { items, replace?: boolean, source? }. Answers are written to every document in
// the package (the workspace reads them per document). With `replace`, answers for
// questions that are not in the JSON are removed from this package.
router.patch('/packages/:id/missing-checklist', adminMiddleware, async (req, res) => {
  try {
    const { items, replace, source } = req.body || {};
    const parsed = normaliseChecklistItems(items);
    if (!parsed.length) {
      return res.status(400).json({ success: false, error: 'No checklist items found in the payload' });
    }
    if (parsed.length > 500) {
      return res.status(400).json({ success: false, error: 'Too many checklist items (max 500)' });
    }

    // Last entry wins when the same question appears twice
    const deduped = new Map();
    parsed.forEach(i => deduped.set(i.question, i));
    const list = [...deduped.values()];

    const blob = await prisma.blob.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!blob) return res.status(404).json({ success: false, error: 'Package not found' });

    const documents = await prisma.document.findMany({ where: { blobId: blob.id }, select: { id: true } });
    if (!documents.length) {
      return res.status(400).json({ success: false, error: 'This package has no documents yet, so there is nothing to attach the checklist to' });
    }
    const docIds = documents.map(d => d.id);

    const summary = await prisma.$transaction(async (tx) => {
      let createdQuestions = 0;
      const itemIds = [];
      const rows = [];
      for (const item of list) {
        let questionRow = await tx.checklistItem.findFirst({ where: { text: item.question } });
        if (!questionRow) {
          questionRow = await tx.checklistItem.create({ data: { text: item.question } });
          createdQuestions++;
        }
        itemIds.push(questionRow.id);
        for (const documentId of docIds) {
          rows.push({ documentId, checklistItemId: questionRow.id, answer: item.answer, comment: item.comment, flagged: item.flagged });
        }
      }

      const removedWhere = replace
        ? { documentId: { in: docIds } }
        : { documentId: { in: docIds }, checklistItemId: { in: itemIds } };
      const before = replace
        ? new Set((await tx.documentChecklistResult.findMany({ where: removedWhere, select: { checklistItemId: true } })).map(r => r.checklistItemId))
        : null;
      await tx.documentChecklistResult.deleteMany({ where: removedWhere });
      await tx.documentChecklistResult.createMany({ data: rows });

      const removedQuestions = before ? [...before].filter(id => !itemIds.includes(id)).length : 0;

      await tx.auditLog.create({
        data: {
          blobId: blob.id,
          action: 'ADMIN_MISSING_CHECKLIST',
          payload: JSON.stringify({
            items: list.length,
            documents: docIds.length,
            createdQuestions,
            removedQuestions,
            replace: !!replace,
            source: sourceName(source),
            performedBy: req.user?.id,
          }),
          performedBy: req.user?.email || 'admin',
        },
      });

      return { total: list.length, documents: docIds.length, createdQuestions, removedQuestions };
    }, { timeout: 60000, maxWait: 10000 });

    res.json({ success: true, data: summary });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
