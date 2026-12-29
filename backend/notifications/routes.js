// UPG-08: Server-backed Notification Center, Preferences, and Push Device Registration API.
// Mounted at /api/notifications. Every route requires a valid authenticated session (`session`).

const express = require("express");
const rateLimit = require("express-rate-limit");
const db = require("../db");
const logger = require("../logger");
const { authenticateToken } = require("../auth");
const { notBlocked } = require("../memberSafety");
const {
  NOTIFICATION_TYPE_SET,
  getPreferences,
  validatePreferencesPatch,
  updatePreferences,
  registerDevice,
  disableDeviceByToken,
} = require("./service");
const { getPushConfigPublic } = require("./pushProviders");

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const deviceLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: parseInt(process.env.PUSH_DEVICE_RATE_LIMIT, 10) || 40,
  message: { error: "Too many device registration requests. Try again shortly." },
  standardHeaders: true,
  legacyHeaders: false,
});

router.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store, max-age=0");
  next();
});

// Route: Public push configuration (VAPID public key & enabled flags; NEVER private keys)
router.get("/push-config", authenticateToken, (_req, res) => {
  res.status(200).json(getPushConfigPublic());
});

// Route: Paginated server-backed Notification Center
//   ?limit=25&before=<ISO-timestamp>&unreadOnly=true&type=new_message
router.get("/", authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
  const unreadOnly = req.query.unreadOnly === "true" || req.query.unreadOnly === "1";
  const type = typeof req.query.type === "string" ? req.query.type.trim() : null;
  if (type && !NOTIFICATION_TYPE_SET.has(type)) {
    return res.status(400).json({ error: "Invalid notification type filter." });
  }

  let beforeDate = null;
  if (typeof req.query.before === "string" && req.query.before.trim()) {
    const parsed = Date.parse(req.query.before.trim());
    if (!Number.isFinite(parsed)) {
      return res.status(400).json({ error: "before cursor must be a valid ISO timestamp." });
    }
    beforeDate = new Date(parsed).toISOString();
  }

  try {
    const [pageRes, unreadRes] = await Promise.all([
      db.query(
        `SELECT n.id, n.type, n.title, n.body, n.deep_link, n.actor_id, n.entity_id,
                n.metadata, n.read_at, n.created_at
         FROM notifications n
         WHERE n.user_id = $1
           AND (n.actor_id IS NULL OR ${notBlocked("$1", "n.actor_id")})
           AND ($2::timestamptz IS NULL OR n.created_at < $2::timestamptz)
           AND ($3::boolean = false OR n.read_at IS NULL)
           AND ($4::text IS NULL OR n.type = $4::text)
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT $5`,
        [userId, beforeDate, unreadOnly, type, limit + 1]
      ),
      db.query(
        `SELECT COUNT(*)::int AS unread_count
         FROM notifications n
         WHERE n.user_id = $1
           AND n.read_at IS NULL
           AND (n.actor_id IS NULL OR ${notBlocked("$1", "n.actor_id")})`,
        [userId]
      ),
    ]);

    const hasMore = pageRes.rows.length > limit;
    const items = hasMore ? pageRes.rows.slice(0, limit) : pageRes.rows;
    const nextCursor = hasMore && items.length > 0 ? new Date(items[items.length - 1].created_at).toISOString() : null;

    res.status(200).json({
      notifications: items,
      unread_count: unreadRes.rows[0]?.unread_count ?? 0,
      has_more: hasMore,
      next_cursor: nextCursor,
    });
  } catch (err) {
    logger.error("fetch notifications failed", err);
    res.status(500).json({ error: "Could not load notifications." });
  }
});

// Route: Mark a single notification as read (owner-only)
router.post("/:id/read", authenticateToken, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "Notification not found." });
  try {
    const updated = await db.query(
      `UPDATE notifications
       SET read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2
       RETURNING id, read_at`,
      [req.params.id, req.user.id]
    );
    if (!updated.rowCount) return res.status(404).json({ error: "Notification not found." });
    res.status(200).json(updated.rows[0]);
  } catch (err) {
    logger.error("mark notification read failed", err);
    res.status(500).json({ error: "Could not mark notification read." });
  }
});

// Route: Mark all unread notifications read for the current member
router.post("/read-all", authenticateToken, async (req, res) => {
  try {
    const updated = await db.query(
      "UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL",
      [req.user.id]
    );
    res.status(200).json({ marked_read: updated.rowCount });
  } catch (err) {
    logger.error("mark all notifications read failed", err);
    res.status(500).json({ error: "Could not mark notifications read." });
  }
});

// Route: Notification preferences
router.get("/preferences", authenticateToken, async (req, res) => {
  try {
    const preferences = await getPreferences(req.user.id);
    res.status(200).json({ preferences });
  } catch (err) {
    logger.error("get notification preferences failed", err);
    res.status(500).json({ error: "Could not load notification preferences." });
  }
});

router.patch("/preferences", authenticateToken, async (req, res) => {
  const checked = validatePreferencesPatch(req.body);
  if (checked.error) return res.status(400).json({ error: checked.error });
  try {
    const preferences = await updatePreferences(req.user.id, checked.patch);
    res.status(200).json({ preferences });
  } catch (err) {
    logger.error("update notification preferences failed", err);
    res.status(500).json({ error: "Could not save notification preferences." });
  }
});

// Route: Push device registrations (multi-device, token refresh, logout cleanup)
router.get("/devices", authenticateToken, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT id, platform, provider, device_label, last_seen_at, created_at
       FROM push_devices
       WHERE user_id = $1 AND disabled_at IS NULL
       ORDER BY last_seen_at DESC`,
      [req.user.id]
    );
    res.status(200).json({ devices: rows });
  } catch (err) {
    logger.error("list push devices failed", err);
    res.status(500).json({ error: "Could not load registered devices." });
  }
});

router.post("/devices", deviceLimiter, authenticateToken, async (req, res) => {
  if (req.account?.is_demo) {
    return res.status(403).json({ error: "Push device registration is disabled for demo accounts." });
  }
  try {
    const result = await registerDevice({
      userId: req.user.id,
      platform: req.body?.platform,
      provider: req.body?.provider,
      pushToken: req.body?.push_token,
      subscription: req.body?.subscription ?? null,
      deviceLabel: req.body?.device_label ?? null,
    });
    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json({ device: result.device });
  } catch (err) {
    logger.error("register push device failed", err);
    res.status(500).json({ error: "Could not register push device." });
  }
});

router.post("/devices/unregister", authenticateToken, async (req, res) => {
  const token = typeof req.body?.push_token === "string" ? req.body.push_token.trim() : "";
  if (!token) return res.status(400).json({ error: "push_token is required." });
  try {
    const removed = await disableDeviceByToken(req.user.id, token);
    res.status(200).json({ unregistered: removed > 0 });
  } catch (err) {
    logger.error("unregister push device failed", err);
    res.status(500).json({ error: "Could not unregister device." });
  }
});

router.delete("/devices/:id", authenticateToken, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "Device not found." });
  try {
    const updated = await db.query(
      "UPDATE push_devices SET disabled_at = NOW() WHERE id = $1 AND user_id = $2 AND disabled_at IS NULL RETURNING id",
      [req.params.id, req.user.id]
    );
    if (!updated.rowCount) return res.status(404).json({ error: "Device not found." });
    res.status(200).json({ removed: true, id: req.params.id });
  } catch (err) {
    logger.error("delete push device failed", err);
    res.status(500).json({ error: "Could not remove device." });
  }
});

module.exports = { router };
