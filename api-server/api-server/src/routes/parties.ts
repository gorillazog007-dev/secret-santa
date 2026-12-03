import { randomInt, randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { getPool } from "../lib/database.js";
import { HttpError } from "../lib/errors.js";
import {
  currentParticipant,
  requireParticipant,
  type Participant,
} from "../middleware/auth.js";

const router: IRouter = Router();
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const JOIN_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type PartyRow = {
  id: string;
  name: string;
  join_code: string;
  member_limit: number | null;
  status: "open" | "drawn";
  organizer_id: string;
  member_count: number;
  ready_count: number;
};

function partyIdOr404(value: string | string[]): string {
  if (typeof value !== "string") {
    throw new HttpError(404, "That group could not be found.");
  }
  if (!UUID_PATTERN.test(value)) throw new HttpError(404, "That group could not be found.");
  return value;
}

function makeJoinCode(): string {
  return Array.from(
    { length: 8 },
    () => JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)],
  ).join("");
}

function participantId(res: Parameters<typeof currentParticipant>[0]): string {
  return currentParticipant(res).id;
}

function partySummary(row: PartyRow, viewerId: string) {
  return {
    id: row.id,
    name: row.name,
    joinCode: row.join_code,
    memberLimit: row.member_limit,
    status: row.status,
    memberCount: Number(row.member_count),
    readyCount: Number(row.ready_count),
    isOrganizer: row.organizer_id === viewerId,
  };
}

router.get("/parties", requireParticipant, async (_req, res) => {
  const viewer = currentParticipant(res);
  const result = await getPool().query<PartyRow>(
    `SELECT p.id, p.name, p.join_code, p.member_limit, p.status, p.organizer_id,
            (SELECT count(*)::int
               FROM party_members pm
              WHERE pm.party_id = p.id) AS member_count,
            (SELECT count(*)::int
               FROM (
                 SELECT wi.participant_id
                   FROM wishlist_items wi
                  WHERE wi.party_id = p.id
                  GROUP BY wi.participant_id
                 HAVING count(*) = 3
               ) ready) AS ready_count
       FROM parties p
      WHERE EXISTS (
        SELECT 1 FROM party_members pm
         WHERE pm.party_id = p.id AND pm.participant_id = $1
      )
      ORDER BY p.created_at DESC`,
    [viewer.id],
  );

  res.json(result.rows.map((row) => partySummary(row, viewer.id)));
});

router.post("/parties", requireParticipant, async (req, res) => {
  const viewer = currentParticipant(res);
  const body = req.body as Record<string, unknown> | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const memberLimit = Number(body?.memberLimit);

  if (name.length < 2 || name.length > 64) {
    throw new HttpError(400, "Group names must be between 2 and 64 characters.");
  }
  if (!Number.isInteger(memberLimit) || memberLimit < 2 || memberLimit > 100) {
    throw new HttpError(400, "Choose a group size between 2 and 100 people.");
  }

  const pool = getPool();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const client = await pool.connect();
    const partyId = randomUUID();
    const joinCode = makeJoinCode();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO parties (id, name, join_code, member_limit, organizer_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [partyId, name, joinCode, memberLimit, viewer.id],
      );
      await client.query(
        "INSERT INTO party_members (party_id, participant_id) VALUES ($1, $2)",
        [partyId, viewer.id],
      );
      await client.query("COMMIT");
      res.status(201).json({ id: partyId, joinCode });
      return;
    } catch (error) {
      await client.query("ROLLBACK");
      const isJoinCodeCollision =
        error &&
        typeof error === "object" &&
        "constraint" in error &&
        error.constraint === "parties_join_code_key";
      if (isJoinCodeCollision && attempt < 4) continue;
      throw error;
    } finally {
      client.release();
    }
  }

  throw new HttpError(503, "A group could not be created right now. Please retry.");
});

router.post("/parties/join", requireParticipant, async (req, res) => {
  const viewer = currentParticipant(res);
  const body = req.body as Record<string, unknown> | null;
  const joinCode =
    typeof body?.joinCode === "string" ? body.joinCode.trim().toUpperCase() : "";
  if (!/^[A-Z0-9]{5,12}$/.test(joinCode)) {
    throw new HttpError(400, "Enter a valid invite code.");
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const partyResult = await client.query<{
      id: string;
      member_limit: number | null;
      status: "open" | "drawn";
    }>(
      `SELECT id, member_limit, status
         FROM parties
        WHERE join_code = $1
        FOR UPDATE`,
      [joinCode],
    );
    const party = partyResult.rows[0];
    if (!party || party.status !== "open") {
      throw new HttpError(404, "That invite code is not available.");
    }

    const existing = await client.query(
      `SELECT 1 FROM party_members
        WHERE party_id = $1 AND participant_id = $2`,
      [party.id, viewer.id],
    );
    if (existing.rowCount) {
      await client.query("COMMIT");
      res.json({ id: party.id });
      return;
    }

    const countResult = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM party_members WHERE party_id = $1",
      [party.id],
    );
    const currentCount = Number(countResult.rows[0]?.count ?? 0);
    if (party.member_limit !== null && currentCount >= party.member_limit) {
      throw new HttpError(409, "This group is full.");
    }

    await client.query(
      "INSERT INTO party_members (party_id, participant_id) VALUES ($1, $2)",
      [party.id, viewer.id],
    );
    await client.query("COMMIT");
    res.status(201).json({ id: party.id });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

router.get("/parties/:partyId/board", requireParticipant, async (req, res) => {
  const viewer = currentParticipant(res);
  const partyId = partyIdOr404(req.params.partyId);
  const pool = getPool();
  const partyResult = await pool.query<PartyRow>(
    `SELECT p.id, p.name, p.join_code, p.member_limit, p.status, p.organizer_id,
            (SELECT count(*)::int FROM party_members pm WHERE pm.party_id = p.id) AS member_count,
            (SELECT count(*)::int
               FROM (
                 SELECT wi.participant_id
                   FROM wishlist_items wi
                  WHERE wi.party_id = p.id
                  GROUP BY wi.participant_id
                 HAVING count(*) = 3
               ) ready) AS ready_count
       FROM parties p
      WHERE p.id = $1
        AND EXISTS (
          SELECT 1 FROM party_members pm
           WHERE pm.party_id = p.id AND pm.participant_id = $2
        )`,
    [partyId, viewer.id],
  );
  const partyRow = partyResult.rows[0];
  if (!partyRow) throw new HttpError(404, "That group could not be found.");
  const party = partySummary(partyRow, viewer.id);

  const memberResult = await pool.query(
    `SELECT p.id, p.username,
            (p.id = $2) AS "isMe",
            count(wi.id)::int AS "wishlistCount"
       FROM party_members pm
       JOIN participants p ON p.id = pm.participant_id
       LEFT JOIN wishlist_items wi
         ON wi.party_id = pm.party_id
        AND wi.participant_id = pm.participant_id
      WHERE pm.party_id = $1
      GROUP BY p.id, p.username, pm.joined_at
      ORDER BY pm.joined_at ASC`,
    [partyId, viewer.id],
  );

  let myWishlist: Array<{ id: string; position: number; title: string; url: string | null }> = [];
  let giftRecipient: {
    username: string;
    wishlist: Array<{ id: string; position: number; title: string; url: string | null }>;
  } | null = null;

  if (party.status === "open") {
    const wishlistResult = await pool.query(
      `SELECT id, position, title, url
         FROM wishlist_items
        WHERE party_id = $1 AND participant_id = $2
        ORDER BY position ASC`,
      [partyId, viewer.id],
    );
    myWishlist = wishlistResult.rows;
  } else {
    const recipientResult = await pool.query(
      `SELECT p.id, p.username
         FROM assignments a
         JOIN participants p ON p.id = a.recipient_id
        WHERE a.party_id = $1 AND a.giver_id = $2`,
      [partyId, viewer.id],
    );
    const recipient = recipientResult.rows[0];
    if (recipient) {
      const wishlistResult = await pool.query(
        `SELECT id, position, title, url
           FROM wishlist_items
          WHERE party_id = $1 AND participant_id = $2
          ORDER BY position ASC`,
        [partyId, recipient.id],
      );
      giftRecipient = {
        username: recipient.username,
        wishlist: wishlistResult.rows,
      };
    }
  }

  res.json({
    party,
    members: memberResult.rows,
    myWishlist,
    giftRecipient,
  });
});

router.put("/parties/:partyId/wishlist", requireParticipant, async (req, res) => {
  const viewer = currentParticipant(res);
  const partyId = partyIdOr404(req.params.partyId);
  const body = req.body as Record<string, unknown> | null;
  const rawItems = body?.items;

  if (!Array.isArray(rawItems) || rawItems.length !== 3) {
    throw new HttpError(400, "Add exactly three gift ideas.");
  }

  const items = rawItems.map((item) => {
    if (!item || typeof item !== "object") {
      throw new HttpError(400, "Each gift idea needs a title.");
    }
    const value = item as Record<string, unknown>;
    const title = typeof value.title === "string" ? value.title.trim() : "";
    const url = value.url === null || value.url === "" ? null : value.url;
    if (!title || title.length > 120) {
      throw new HttpError(400, "Gift idea titles must be between 1 and 120 characters.");
    }
    if (url !== null) {
      if (typeof url !== "string" || url.length > 2048) {
        throw new HttpError(400, "Gift links must be valid web addresses.");
      }
      try {
        const parsed = new URL(url);
        if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("invalid protocol");
      } catch {
        throw new HttpError(400, "Gift links need to start with http:// or https://.");
      }
    }
    return { title, url: url as string | null };
  });

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const partyResult = await client.query<{ status: "open" | "drawn" }>(
      `SELECT status FROM parties WHERE id = $1 FOR UPDATE`,
      [partyId],
    );
    const party = partyResult.rows[0];
    if (!party) throw new HttpError(404, "That group could not be found.");
    if (party.status !== "open") {
      throw new HttpError(409, "Tickets can no longer be changed after the draw.");
    }
    const membership = await client.query(
      "SELECT 1 FROM party_members WHERE party_id = $1 AND participant_id = $2",
      [partyId, viewer.id],
    );
    if (!membership.rowCount) throw new HttpError(404, "That group could not be found.");

    await client.query(
      "DELETE FROM wishlist_items WHERE party_id = $1 AND participant_id = $2",
      [partyId, viewer.id],
    );
    for (const [position, item] of items.entries()) {
      await client.query(
        `INSERT INTO wishlist_items (id, party_id, participant_id, position, title, url)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [randomUUID(), partyId, viewer.id, position, item.title, item.url],
      );
    }

    await client.query("COMMIT");
    res.json({ saved: true });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

router.post("/parties/:partyId/draw", requireParticipant, async (req, res) => {
  const viewer = currentParticipant(res);
  const partyId = partyIdOr404(req.params.partyId);
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const partyResult = await client.query<{
      status: "open" | "drawn";
      organizer_id: string;
      member_limit: number | null;
    }>(
      `SELECT status, organizer_id, member_limit
         FROM parties
        WHERE id = $1
        FOR UPDATE`,
      [partyId],
    );
    const party = partyResult.rows[0];
    if (!party) throw new HttpError(404, "That group could not be found.");
    if (party.organizer_id !== viewer.id) {
      throw new HttpError(403, "Only the organizer can draw names.");
    }
    if (party.status === "drawn") {
      throw new HttpError(409, "Names have already been drawn.");
    }

    const memberResult = await client.query<{ participant_id: string; wishlist_count: number }>(
      `SELECT pm.participant_id, count(wi.id)::int AS wishlist_count
         FROM party_members pm
         LEFT JOIN wishlist_items wi
           ON wi.party_id = pm.party_id
          AND wi.participant_id = pm.participant_id
        WHERE pm.party_id = $1
        GROUP BY pm.participant_id, pm.joined_at
        ORDER BY pm.joined_at ASC`,
      [partyId],
    );
    const members = memberResult.rows;
    const isFull =
      party.member_limit === null || members.length === party.member_limit;
    if (
      members.length < 2 ||
      !isFull ||
      members.some((member) => Number(member.wishlist_count) !== 3)
    ) {
      throw new HttpError(409, "Everyone must join and submit three ideas before the draw.");
    }

    // Sattolo's shuffle creates a random single cycle, so nobody gets themself.
    const recipients = members.map((member) => member.participant_id);
    for (let index = recipients.length - 1; index > 0; index -= 1) {
      const swapIndex = randomInt(index);
      [recipients[index], recipients[swapIndex]] = [
        recipients[swapIndex],
        recipients[index],
      ];
    }
    for (const [index, member] of members.entries()) {
      await client.query(
        `INSERT INTO assignments (party_id, giver_id, recipient_id)
         VALUES ($1, $2, $3)`,
        [partyId, member.participant_id, recipients[index]],
      );
    }

    await client.query(
      "UPDATE parties SET status = 'drawn', drawn_at = now() WHERE id = $1",
      [partyId],
    );
    await client.query("COMMIT");
    res.json({ drawn: true });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

export default router;
