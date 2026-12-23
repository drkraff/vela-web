import { Router, Request, Response, type RequestHandler } from "express";
import { authenticateToken } from "../middleware/auth.js";
import { logRequestFailure } from "../log/logger.js";
import { isUuid } from "../uuid.js";
import { applyCatalogArchivePatch, type ArchiveQueryFn } from "../catalog/archive.js";
import { LIST_ACTIVE_CATALOG_SQL } from "../catalog/list.js";
import {
  insertCatalogItem,
  insertCatalogItemIdempotent,
  parseCatalogClientKey,
} from "../catalog/create.js";
import { catalogUpdateAssignments } from "../catalog/update.js";
import {
  catalogUnitErrorMessage,
  parseCatalogUnit,
} from "../catalog/units.js";
import type {
  CatalogItemResponse,
  CreateCatalogItemBody,
  UpdateCatalogItemBody,
} from "../types/catalog.js";

const defaultQuery: ArchiveQueryFn = async (text, params) => {
  const { query } = await import("../db/connection.js");
  return query(text, params);
};

export function createCatalogRouter(deps: {
  queryFn?: ArchiveQueryFn;
  authenticate?: RequestHandler;
} = {}): Router {
  const router = Router();
  const queryFn = deps.queryFn ?? defaultQuery;
  const authenticate = deps.authenticate ?? authenticateToken;

type CatalogRow = {
  id: string;
  name: string;
  unit: string;
  unit_price_cents: number;
  trade_category: string | null;
  is_archived: boolean;
  created_at: Date;
  updated_at: Date;
};

function rowToResponse(row: CatalogRow): CatalogItemResponse {
  return {
    id: row.id,
    name: row.name,
    unit: parseCatalogUnit(row.unit) ?? row.unit,
    unitPriceCents: row.unit_price_cents,
    tradeCategory: row.trade_category,
    isArchived: row.is_archived,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

// GET / — list active items
router.get("/", authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const contractorId = req.contractor!.contractorId;
    const result = await queryFn(LIST_ACTIVE_CATALOG_SQL, [contractorId]);
    const items = (result.rows as CatalogRow[]).map(rowToResponse);
    res.json({ items });
  } catch (err) {
    logRequestFailure(req, err, "GET /catalog error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST / — create item
router.post("/", authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const contractorId = req.contractor!.contractorId;
    const body = req.body as CreateCatalogItemBody;

    // Validate name
    if (!body.name || typeof body.name !== "string" || body.name.trim() === "") {
      res.status(400).json({ error: "name is required and must be a non-empty string" });
      return;
    }

    const unit = parseCatalogUnit(body.unit);
    if (!unit) {
      res.status(400).json({ error: catalogUnitErrorMessage() });
      return;
    }

    // Validate unitPriceCents
    if (
      body.unitPriceCents === undefined ||
      body.unitPriceCents === null ||
      !Number.isInteger(body.unitPriceCents) ||
      body.unitPriceCents <= 0
    ) {
      res.status(400).json({ error: "unitPriceCents must be an integer greater than 0" });
      return;
    }

    const parsedKey = parseCatalogClientKey(
      (body as { clientKey?: unknown }).clientKey,
    );
    if (!parsedKey.ok) {
      res.status(400).json({ error: parsedKey.error });
      return;
    }

    const fields = {
      name: body.name,
      unit,
      unitPriceCents: body.unitPriceCents,
      tradeCategory: body.tradeCategory,
    };
    if (parsedKey.clientKey) {
      const outcome = await insertCatalogItemIdempotent(queryFn, contractorId, {
        ...fields,
        clientKey: parsedKey.clientKey,
      });
      const item = rowToResponse(outcome.row as CatalogRow);
      res.status(outcome.created ? 201 : 200).json({ item });
      return;
    }

    const row = await insertCatalogItem(queryFn, contractorId, fields);
    const item = rowToResponse(row as CatalogRow);
    res.status(201).json({ item });
  } catch (err) {
    logRequestFailure(req, err, "POST /catalog error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /:id — update item
router.put("/:id", authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const contractorId = req.contractor!.contractorId;
    const { id } = req.params as { id: string };
    if (!isUuid(id)) {
      res.status(404).json({ error: "Item not found" });
      return;
    }
    const body = req.body as UpdateCatalogItemBody;

    const validated: UpdateCatalogItemBody = {};

    if (body.name !== undefined) {
      if (typeof body.name !== "string" || body.name.trim() === "") {
        res.status(400).json({ error: "name must be a non-empty string" });
        return;
      }
      validated.name = body.name.trim();
    }

    if (body.unit !== undefined) {
      const unit = parseCatalogUnit(body.unit);
      if (!unit) {
        res.status(400).json({ error: catalogUnitErrorMessage() });
        return;
      }
      validated.unit = unit;
    }

    if (body.unitPriceCents !== undefined) {
      if (!Number.isInteger(body.unitPriceCents) || body.unitPriceCents <= 0) {
        res.status(400).json({ error: "unitPriceCents must be an integer greater than 0" });
        return;
      }
      validated.unitPriceCents = body.unitPriceCents;
    }

    if (body.tradeCategory !== undefined) {
      validated.tradeCategory = body.tradeCategory;
    }

    const { setClauses, params } = catalogUpdateAssignments(validated);

    if (setClauses.length === 0) {
      res.status(400).json({ error: "At least one field required" });
      return;
    }

    params.push(id);
    const idParam = params.length;
    params.push(contractorId);
    const contractorParam = params.length;

    const result = await queryFn(
      `UPDATE catalog_items
       SET ${setClauses.join(", ")}
       WHERE id = $${idParam} AND contractor_id = $${contractorParam}
       RETURNING id, name, unit, unit_price_cents, trade_category, is_archived, created_at, updated_at`,
      params
    );

    if (result.rows.length === 0) {
      res.status(404).json({ error: "Item not found" });
      return;
    }

    const item = rowToResponse(result.rows[0] as CatalogRow);
    res.json({ item });
  } catch (err) {
    logRequestFailure(req, err, "PUT /catalog/:id error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /:id/archive — soft-delete or undo-unarchive (`{ archived: false }`)
router.patch("/:id/archive", authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const contractorId = req.contractor!.contractorId;
    const { id } = req.params as { id: string };
    const outcome = await applyCatalogArchivePatch(queryFn, {
      itemId: id,
      contractorId,
      body: req.body,
    });
    res.status(outcome.status).json(outcome.json);
  } catch (err) {
    logRequestFailure(req, err, "PATCH /catalog/:id/archive error");
    res.status(500).json({ error: "Internal server error" });
  }
});

  return router;
}

export const router = createCatalogRouter();
