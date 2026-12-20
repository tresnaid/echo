import { Router, Request, Response } from 'express';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { deleteLocalMediaFiles } from '../services/mediaService.js';

const mediaItemSchema = z.object({
  id: z.number().int().positive().optional(),
  media_type: z.enum(['image', 'video']),
  url: z.string().min(1),
  thumbnail_url: z.string().nullable().optional(),
  medium_url: z.string().nullable().optional(),
  file_path: z.string().nullable().optional(),
  file_name: z.string().nullable().optional(),
  file_size: z.number().nullable().optional(),
  mime_type: z.string().nullable().optional(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  aspect_ratio: z.number().nullable().optional(),
  caption: z.string().nullable().optional(),
});

const promptSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200, 'Title is too long'),
  prompt_text: z.string().refine((val) => val.trim().length > 0, 'Prompt text is required'),
  description: z.string().trim().max(1000).optional().nullable(),
  usage_description: z.string().trim().max(2000).optional().nullable(),
  collection_id: z.number().int().positive().optional().nullable(),
  category_id: z.string().trim().max(50).optional().nullable(),
  tags: z.array(z.string().trim().min(1).max(50)).optional(),
  media: z.array(mediaItemSchema).optional(),
});

function parseId(param: string | string[] | undefined): number {
  const val = Array.isArray(param) ? param[0] : param;
  return parseInt(val || '', 10);
}

interface PromptRow {
  id: number;
  title: string;
  prompt_text: string;
  description: string | null;
  usage_description: string | null;
  collection_id: number | null;
  category_id: string | null;
  created_at: string;
  updated_at: string;
  collection_name: string | null;
  category_name: string | null;
  tags_concat: string | null;
}

interface MediaRow {
  id: number;
  prompt_id: number;
  media_type: 'image' | 'video';
  url: string;
  thumbnail_url: string | null;
  medium_url: string | null;
  file_path: string | null;
  file_name: string | null;
  file_size: number | null;
  mime_type: string | null;
  width: number | null;
  height: number | null;
  aspect_ratio: number | null;
  caption: string | null;
  created_at: string;
}

export function createPromptsRouter(db: Database.Database): Router {
  const router = Router();

  const deletePromptTagsStmt = db.prepare('DELETE FROM prompt_tags WHERE prompt_id = ?');
  const insertTagStmt = db.prepare('INSERT OR IGNORE INTO tags (name, created_at) VALUES (?, ?)');
  const getTagStmt = db.prepare('SELECT id FROM tags WHERE name = ?');
  const linkPromptTagStmt = db.prepare('INSERT OR IGNORE INTO prompt_tags (prompt_id, tag_id) VALUES (?, ?)');

  const getMediaByPromptStmt = db.prepare(`
    SELECT id, prompt_id, media_type, url, thumbnail_url, medium_url,
           file_path, file_name, file_size, mime_type, width, height,
           aspect_ratio, caption, created_at
    FROM prompt_media
    WHERE prompt_id = ?
    ORDER BY id ASC
  `);

  const insertMediaStmt = db.prepare(`
    INSERT INTO prompt_media (
      prompt_id, media_type, url, thumbnail_url, medium_url,
      file_path, file_name, file_size, mime_type, width, height,
      aspect_ratio, caption, created_at
    )
    VALUES (
      @prompt_id, @media_type, @url, @thumbnail_url, @medium_url,
      @file_path, @file_name, @file_size, @mime_type, @width, @height,
      @aspect_ratio, @caption, @created_at
    )
  `);

  const updateMediaCaptionStmt = db.prepare(`
    UPDATE prompt_media
    SET caption = @caption
    WHERE id = @id AND prompt_id = @prompt_id
  `);

  const deleteMediaByIdStmt = db.prepare('DELETE FROM prompt_media WHERE id = ? AND prompt_id = ?');
  const countMediaByUrlStmt = db.prepare('SELECT COUNT(*) as count FROM prompt_media WHERE url = ?');

  const getPromptDetailStmt = db.prepare(`
    SELECT 
      p.id,
      p.title,
      p.prompt_text,
      p.description,
      p.usage_description,
      p.collection_id,
      p.category_id,
      p.created_at,
      p.updated_at,
      c.name as collection_name,
      cat.name as category_name,
      (
        SELECT GROUP_CONCAT(t.name, '|||')
        FROM prompt_tags pt
        JOIN tags t ON t.id = pt.tag_id
        WHERE pt.prompt_id = p.id
      ) as tags_concat
    FROM prompts p
    LEFT JOIN collections c ON c.id = p.collection_id
    LEFT JOIN categories cat ON cat.id = p.category_id
    WHERE p.id = ? AND p.deleted_at IS NULL
  `);

  const insertPromptStmt = db.prepare(`
    INSERT INTO prompts (
      title, prompt_text, description, usage_description,
      collection_id, category_id, created_at, updated_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `);

  const checkPromptActiveStmt = db.prepare('SELECT id FROM prompts WHERE id = ? AND deleted_at IS NULL');

  const updatePromptStmt = db.prepare(`
    UPDATE prompts
    SET title = ?, prompt_text = ?, description = ?, usage_description = ?,
        collection_id = ?, category_id = ?, updated_at = ?
    WHERE id = ? AND deleted_at IS NULL
  `);

  const getPromptForDeleteStmt = db.prepare('SELECT id, title FROM prompts WHERE id = ? AND deleted_at IS NULL');

  const softDeletePromptStmt = db.prepare(`
    UPDATE prompts
    SET deleted_at = ?, updated_at = ?
    WHERE id = ?
  `);

  function formatPromptRow(row: PromptRow, media: MediaRow[]) {
    return {
      id: row.id,
      title: row.title,
      prompt_text: row.prompt_text,
      description: row.description,
      usage_description: row.usage_description,
      collection_id: row.collection_id,
      category_id: row.category_id,
      created_at: row.created_at,
      updated_at: row.updated_at,
      collection_name: row.collection_name,
      category_name: row.category_name,
      tags: row.tags_concat ? row.tags_concat.split('|||').filter(Boolean) : [],
      media,
    };
  }

  // Helper to sync tags for a prompt
  function syncPromptTags(promptId: number, tags: string[] = []) {
    deletePromptTagsStmt.run(promptId);

    if (tags.length === 0) return;

    const now = new Date().toISOString();
    for (const rawTag of tags) {
      const tag = rawTag.trim();
      if (!tag) continue;
      insertTagStmt.run(tag, now);
      const tagRow = getTagStmt.get(tag) as { id: number } | undefined;
      if (tagRow) {
        linkPromptTagStmt.run(promptId, tagRow.id);
      }
    }
  }

  // Helper to sync media items for a prompt, preserving existing rows and returning detached ones
  function syncPromptMedia(promptId: number, mediaItems: z.infer<typeof mediaItemSchema>[] = []): MediaRow[] {
    const existingRows = getMediaByPromptStmt.all(promptId) as MediaRow[];
    const existingById = new Map(existingRows.map((row) => [row.id, row]));
    const retainedIds = new Set<number>();
    const now = new Date().toISOString();

    for (const item of mediaItems) {
      if (item.id && existingById.has(item.id)) {
        retainedIds.add(item.id);
        const prev = existingById.get(item.id)!;
        const nextCaption = item.caption || null;
        if (prev.caption !== nextCaption) {
          updateMediaCaptionStmt.run({ id: item.id, prompt_id: promptId, caption: nextCaption });
        }
        continue;
      }

      insertMediaStmt.run({
        prompt_id: promptId,
        media_type: item.media_type,
        url: item.url,
        thumbnail_url: item.thumbnail_url || null,
        medium_url: item.medium_url || null,
        file_path: item.file_path || null,
        file_name: item.file_name || null,
        file_size: item.file_size || null,
        mime_type: item.mime_type || null,
        width: item.width || null,
        height: item.height || null,
        aspect_ratio: item.aspect_ratio || null,
        caption: item.caption || null,
        created_at: now,
      });
    }

    const removedRows: MediaRow[] = [];
    for (const existing of existingRows) {
      if (!retainedIds.has(existing.id)) {
        deleteMediaByIdStmt.run(existing.id, promptId);
        removedRows.push(existing);
      }
    }

    return removedRows;
  }

  function cleanupOrphanedMedia(removedRows: MediaRow[]) {
    for (const row of removedRows) {
      const refRow = countMediaByUrlStmt.get(row.url) as { count: number };
      if (refRow.count === 0) {
        void deleteLocalMediaFiles(row);
      }
    }
  }

  function getMediaForPrompt(promptId: number): MediaRow[] {
    return getMediaByPromptStmt.all(promptId) as MediaRow[];
  }

  function getMediaForPrompts(promptIds: number[]) {
    if (promptIds.length === 0) return new Map<number, MediaRow[]>();
    const placeholders = promptIds.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT id, prompt_id, media_type, url, thumbnail_url, medium_url,
             file_path, file_name, file_size, mime_type, width, height,
             aspect_ratio, caption, created_at
      FROM prompt_media
      WHERE prompt_id IN (${placeholders})
      ORDER BY id ASC
    `).all(...promptIds) as MediaRow[];

    const map = new Map<number, MediaRow[]>();
    for (const row of rows) {
      const list = map.get(row.prompt_id) || [];
      list.push(row);
      map.set(row.prompt_id, list);
    }
    return map;
  }

  function getPromptDetail(promptId: number) {
    const row = getPromptDetailStmt.get(promptId) as PromptRow | undefined;
    if (!row) return null;
    return formatPromptRow(row, getMediaForPrompt(promptId));
  }

  // GET /api/prompts - List prompts (newest first, soft-deleted excluded)
  router.get('/', (req: Request, res: Response) => {
    try {
      const { collection_id, category_id, tag, search } = req.query;

      let query = `
        SELECT 
          p.id,
          p.title,
          p.prompt_text,
          p.description,
          p.usage_description,
          p.collection_id,
          p.category_id,
          p.created_at,
          p.updated_at,
          c.name as collection_name,
          cat.name as category_name,
          (
            SELECT GROUP_CONCAT(t.name, '|||')
            FROM prompt_tags pt
            JOIN tags t ON t.id = pt.tag_id
            WHERE pt.prompt_id = p.id
          ) as tags_concat
        FROM prompts p
        LEFT JOIN collections c ON c.id = p.collection_id
        LEFT JOIN categories cat ON cat.id = p.category_id
        WHERE p.deleted_at IS NULL
      `;

      const params: (string | number)[] = [];

      // Collection filter
      if (collection_id !== undefined) {
        if (collection_id === 'uncollected' || collection_id === 'null' || collection_id === '') {
          query += ' AND p.collection_id IS NULL';
        } else {
          const colId = parseInt(collection_id as string, 10);
          if (!isNaN(colId)) {
            query += ' AND p.collection_id = ?';
            params.push(colId);
          }
        }
      }

      // Category filter
      if (category_id && typeof category_id === 'string' && category_id.trim() !== '') {
        query += ' AND p.category_id = ?';
        params.push(category_id.trim());
      }

      // Tag filter
      if (tag && typeof tag === 'string' && tag.trim() !== '') {
        query += `
          AND p.id IN (
            SELECT pt.prompt_id
            FROM prompt_tags pt
            JOIN tags t ON t.id = pt.tag_id
            WHERE t.name = ? COLLATE NOCASE
          )
        `;
        params.push(tag.trim());
      }

      // Search filter (matches title, description, and tags)
      if (search && typeof search === 'string' && search.trim() !== '') {
        const term = `%${search.trim()}%`;
        query += `
          AND (
            p.title LIKE ? COLLATE NOCASE
            OR p.description LIKE ? COLLATE NOCASE
            OR p.id IN (
              SELECT pt.prompt_id
              FROM prompt_tags pt
              JOIN tags t ON t.id = pt.tag_id
              WHERE t.name LIKE ? COLLATE NOCASE
            )
          )
        `;
        params.push(term, term, term);
      }

      // Default ordering: newest created first
      query += ' ORDER BY p.created_at DESC, p.id DESC';

      const rows = db.prepare(query).all(...params) as PromptRow[];

      const promptIds = rows.map((r) => r.id);
      const mediaMap = getMediaForPrompts(promptIds);
      const prompts = rows.map((r) => formatPromptRow(r, mediaMap.get(r.id) || []));

      res.json(prompts);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to fetch prompts';
      res.status(500).json({ error: message });
    }
  });

  // GET /api/prompts/:id - Get single prompt details
  router.get('/:id', (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id);
      if (isNaN(id)) {
        res.status(400).json({ error: 'Invalid prompt ID' });
        return;
      }

      const prompt = getPromptDetail(id);
      if (!prompt) {
        res.status(404).json({ error: 'Prompt not found' });
        return;
      }

      res.json(prompt);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to fetch prompt';
      res.status(500).json({ error: message });
    }
  });

  // POST /api/prompts - Create prompt
  router.post('/', (req: Request, res: Response) => {
    try {
      const parseResult = promptSchema.safeParse(req.body);
      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error.errors[0].message });
        return;
      }

      const data = parseResult.data;
      const now = new Date().toISOString();

      const insertTx = db.transaction(() => {
        const info = insertPromptStmt.run(
          data.title,
          data.prompt_text,
          data.description || null,
          data.usage_description || null,
          data.collection_id || null,
          data.category_id || null,
          now,
          now
        );

        const promptId = Number(info.lastInsertRowid);
        if (data.tags) {
          syncPromptTags(promptId, data.tags);
        }
        if (data.media) {
          syncPromptMedia(promptId, data.media);
        }

        return promptId;
      });

      const promptId = insertTx();
      const created = getPromptDetail(promptId);

      res.status(201).json(created);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to create prompt';
      res.status(500).json({ error: message });
    }
  });

  // PUT /api/prompts/:id - Update prompt
  router.put('/:id', (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id);
      if (isNaN(id)) {
        res.status(400).json({ error: 'Invalid prompt ID' });
        return;
      }

      const parseResult = promptSchema.safeParse(req.body);
      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error.errors[0].message });
        return;
      }

      const existing = checkPromptActiveStmt.get(id);
      if (!existing) {
        res.status(404).json({ error: 'Prompt not found' });
        return;
      }

      const data = parseResult.data;
      const now = new Date().toISOString();

      const updateTx = db.transaction(() => {
        updatePromptStmt.run(
          data.title,
          data.prompt_text,
          data.description || null,
          data.usage_description || null,
          data.collection_id || null,
          data.category_id || null,
          now,
          id
        );

        if (data.tags !== undefined) {
          syncPromptTags(id, data.tags);
        }
        if (data.media !== undefined) {
          return syncPromptMedia(id, data.media);
        }
        return [] as MediaRow[];
      });

      const removedMedia = updateTx();
      if (removedMedia.length > 0) {
        cleanupOrphanedMedia(removedMedia);
      }

      const updated = getPromptDetail(id);
      res.json(updated);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to update prompt';
      res.status(500).json({ error: message });
    }
  });

  // DELETE /api/prompts/:id - Soft-delete prompt
  router.delete('/:id', (req: Request, res: Response) => {
    try {
      const id = parseId(req.params.id);
      if (isNaN(id)) {
        res.status(400).json({ error: 'Invalid prompt ID' });
        return;
      }

      const existing = getPromptForDeleteStmt.get(id) as { id: number; title: string } | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Prompt not found' });
        return;
      }

      const now = new Date().toISOString();
      softDeletePromptStmt.run(now, now, id);

      res.json({
        success: true,
        message: `Prompt "${existing.title}" deleted.`,
        deleted_id: id,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to delete prompt';
      res.status(500).json({ error: message });
    }
  });

  return router;
}

// Router for Categories
export function createCategoriesRouter(db: Database.Database): Router {
  const router = Router();
  const listCategoriesStmt = db.prepare('SELECT id, name, description, created_at FROM categories ORDER BY id ASC');

  router.get('/', (_req: Request, res: Response) => {
    try {
      const categories = listCategoriesStmt.all();
      res.json(categories);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to fetch categories';
      res.status(500).json({ error: message });
    }
  });

  return router;
}

// Router for Tags
export function createTagsRouter(db: Database.Database): Router {
  const router = Router();
  const listActiveTagsStmt = db.prepare(`
    SELECT DISTINCT t.name
    FROM tags t
    JOIN prompt_tags pt ON pt.tag_id = t.id
    JOIN prompts p ON p.id = pt.prompt_id
    WHERE p.deleted_at IS NULL
    ORDER BY t.name COLLATE NOCASE ASC
  `);

  router.get('/', (_req: Request, res: Response) => {
    try {
      const tags = listActiveTagsStmt.all() as { name: string }[];
      res.json(tags.map((t) => t.name));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to fetch tags';
      res.status(500).json({ error: message });
    }
  });

  return router;
}
