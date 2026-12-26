const express = require('express');
const escapeHtml = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );

module.exports = function feed(pool, auth) {
  const router = express.Router();
  router.use(express.json({ limit: '8kb' }));
  const route = (fn) => async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      next(err);
    }
  };
  router.use(
    route(async (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      const header = req.get('Authorization');
      if (header) {
        if (!auth)
          return res
            .status(503)
            .json({ error: 'Firebase project is not configured' });
        if (!/^Bearer [^ ]+$/i.test(header)) return res.sendStatus(401);
        try {
          req.viewer = await auth.verifyIdToken(
            header.replace(/^Bearer /i, ''),
          );
        } catch (err) {
          console.warn('Feed token verification failed', err.code || 'invalid');
          return res.sendStatus(401);
        }
      }
      if (!req.viewer && !['HEAD', 'GET'].includes(req.method))
        return res.sendStatus(401);
      next();
    }),
  );
  // Match these paths before the numeric spot-ID middleware.
  router.get('/me/:kind', route(async (req, res) => {
    if (!req.viewer?.uid) return res.sendStatus(401);
    const kind = req.params.kind;
    if (kind !== 'likes' && kind !== 'comments') return res.sendStatus(404);
    const offset = req.query.offset ?? '0';
    if (typeof offset !== 'string' || !/^\d{1,9}$/.test(offset))
      return res.sendStatus(400);
    const likes = kind === 'likes';
    const result = await pool.query(
      `SELECT s.id::text AS spot_id, s.title, s.image_url, s.category,
              s.description, s.latitude, s.longitude, a.created_at,
              ${likes ? 'a.spot_id::text AS activity_id' : 'a.id::text AS activity_id, a.body'}
       FROM ${likes ? 'tripsutra_likes' : 'tripsutra_comments'} a
       JOIN spots s ON s.id = a.spot_id
       WHERE a.uid = $1 AND s.status = 'approved'
         AND (s.category IS DISTINCT FROM 'Event' OR s.event_date IS NULL OR s.event_time IS NULL
           OR s.event_date + s.event_time::interval >= NOW() AT TIME ZONE 'Asia/Kolkata')
       ORDER BY a.created_at DESC NULLS LAST, ${likes ? 'a.spot_id' : 'a.id'} DESC
       LIMIT 31 OFFSET $2`,
      [req.viewer.uid, Number(offset)],
    );
    res.json({ items: result.rows.slice(0, 30), more: result.rows.length > 30 });
  }));

  router.use(
    '/:id',
    route(async (req, res, next) => {
      if (
        !/^\d{1,10}$/.test(req.params.id) ||
        Number(req.params.id) > 2147483647
      )
        return res.sendStatus(404);
      const result = await pool.query(
        `SELECT id::text AS id,title,description,category,image_url,latitude,longitude FROM spots WHERE id=$1 AND status='approved'
        AND (category != 'Event' OR event_date IS NULL OR event_time IS NULL
          OR event_date + event_time::interval >= NOW() AT TIME ZONE 'Asia/Kolkata')`,
        [req.params.id],
      );
      if (!result.rows.length) return res.sendStatus(404);
      req.spot = result.rows[0];
      next();
    }),
  );
  async function counts(req, res) {
    const result = await pool.query(
      `
      SELECT count(*)::int AS likes, coalesce(bool_or(uid=$2),false) AS liked,
        (SELECT count(*)::int FROM tripsutra_comments WHERE spot_id=$1) AS comments
      FROM tripsutra_likes WHERE spot_id=$1`,
      [req.spot.id, req.viewer?.uid ?? null],
    );
    res.json(result.rows[0]);
  }
  router.get('/:id/social', route(counts));
  router.put(
    '/:id/like',
    route(async (req, res) => {
      if (typeof req.body?.liked !== 'boolean') return res.sendStatus(400);
      await pool.query(
        req.body.liked
          ? 'INSERT INTO tripsutra_likes(spot_id,uid) VALUES($1,$2) ON CONFLICT DO NOTHING'
          : 'DELETE FROM tripsutra_likes WHERE spot_id=$1 AND uid=$2',
        [req.spot.id, req.viewer.uid],
      );
      await counts(req, res);
    }),
  );
  router.get(
    '/:id/comments',
    route(async (req, res) => {
      const before = req.query.before;
      if (before !== undefined && !/^\d{1,18}$/.test(String(before)))
        return res.sendStatus(400);
      const result = await pool.query(
        `
      SELECT id::text AS cursor,author,body,created_at,coalesce(uid=$2,false) AS mine
      FROM tripsutra_comments WHERE spot_id=$1 AND ($3::bigint IS NULL OR id<$3)
      ORDER BY id DESC LIMIT 31`,
        [req.spot.id, req.viewer?.uid ?? null, before ?? null],
      );
      res.json({
        items: result.rows.slice(0, 30),
        more: result.rows.length > 30,
      });
    }),
  );
  router.post(
    '/:id/comments',
    route(async (req, res) => {
      const body =
        typeof req.body?.body === 'string' ? req.body.body.trim() : '';
      if (!body || body.length > 500 || body.includes('\u0000'))
        return res.sendStatus(400);
      const name = String(req.viewer.name || '')
        .trim()
        .slice(0, 60);
      await pool.query(
        'INSERT INTO tripsutra_comments(spot_id,uid,author,body) VALUES($1,$2,$3,$4)',
        [
          req.spot.id,
          req.viewer.uid,
          name && !name.includes('@') ? name : 'Traveller',
          body,
        ],
      );
      res.status(201).json({ ok: true });
    }),
  );
  router.delete(
    '/:id/comments/:cursor',
    route(async (req, res) => {
      if (!/^\d{1,18}$/.test(req.params.cursor)) return res.sendStatus(400);
      const r = await pool.query(
        'DELETE FROM tripsutra_comments WHERE spot_id=$1 AND uid=$2 AND id=$3 RETURNING id',
        [req.spot.id, req.viewer.uid, req.params.cursor],
      );
      res.sendStatus(r.rows.length ? 204 : 404);
    }),
  );
  router.get(
    '/:id',
    route(async (req, res) => {
      const s = req.spot,
        e = escapeHtml;
      const q =
        s.latitude != null && s.longitude != null
          ? s.latitude + ',' + s.longitude
          : s.title;
      const img = /^https:\/\//i.test(s.image_url || '')
        ? '<img alt="" src="' + e(s.image_url) + '">'
        : '';
      res.set(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src https:; base-uri 'none'; frame-ancestors 'none'",
      );
      res.type('html')
        .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${e(s.title)} | TripSutra</title><style>body{max-width:640px;margin:32px auto;padding:0 20px;font:17px/1.55 system-ui;color:#262442}
      img{width:100%;border-radius:20px}b,a{color:#4845c7}p{white-space:pre-wrap;overflow-wrap:anywhere}</style>
      <b>TripSutra · ${e(s.category)}</b><h1>${e(s.title)}</h1>${img}<p>${e(s.description)}</p>
      <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}">Open in Google Maps ↗</a>`);
    }),
  );
  router.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = [400, 413].includes(err.status) ? err.status : 500;
    console.error(
      'Feed request failed',
      req.method,
      req.path,
      err.code || err.type || status,
    );
    res
      .status(status)
      .json({
        error: status === 500 ? 'Feed request failed' : 'Invalid request',
      });
  });
  return router;
};
