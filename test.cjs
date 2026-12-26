const { PGlite } = require('@electric-sql/pglite');
const { createApp, firebaseAuth } = require('./server');
const assert = require('node:assert/strict');
(async () => {
  const db = new PGlite();
  await db.exec(
    "CREATE TABLE spots(id int primary key,title text,description text,category text,image_url text,latitude float,longitude float,status text,event_date date,event_time time);INSERT INTO spots(id,title,status) VALUES(1,'<script>','approved'),(2,'Hidden','pending');",
  );
  await db.exec(require('fs').readFileSync(__dirname + '/feed.sql', 'utf8'));
  await db.exec(require('fs').readFileSync(__dirname + '/feed.sql', 'utf8'));
  await db.exec(`
    CREATE TABLE travel_shorts(id int,is_active boolean,display_order int);
    INSERT INTO travel_shorts VALUES(1,true,1),(2,false,2);
    INSERT INTO spots(id,category,status,event_date,event_time) VALUES(3,'Event','approved','2000-01-01','10:00');
  `);
  process.env.CLOUDINARY_API_KEY = 'test';
  process.env.CLOUDINARY_API_SECRET = 'test';
  process.env.FIREBASE_PROJECT_ID = 'demo-trip';
  const verifier = firebaseAuth();
  await assert.rejects(verifier.verifyIdToken('malformed'));
  const app = createApp(
    db,
    {},
    {
      verifyIdToken: async (uid) => {
        if (uid === 'bad') throw Error();
        return { uid };
      },
    },
  );
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const call = (path, method = 'GET', uid = '', body) =>
      fetch('http://127.0.0.1:' + server.address().port + '/feed/' + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(uid ? { Authorization: 'Bearer ' + uid } : {}),
        },
        body: JSON.stringify(body),
      });
    assert.equal((await call('3/social')).status, 404);
    const base = 'http://127.0.0.1:' + server.address().port;
    assert.equal(
      await (await fetch(base + '/')).text(),
      'TripSutra API Running',
    );
    assert.equal(
      (await (await fetch(base + '/approved-spots')).json())[0].id,
      1,
    );
    assert.equal(
      (await (await fetch(base + '/pending-spots')).json())[0].id,
      2,
    );
    assert.equal(
      (await db.query('SELECT id FROM spots WHERE id=3')).rows.length,
      0,
    );
    assert.equal(
      (await (await fetch(base + '/travel-shorts')).json()).length,
      1,
    );
    const edit = await fetch(base + '/edit-spot/2', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test temple', category: 'Temple' }),
    });
    assert.equal((await edit.json()).data.title, 'Test temple');
    assert.equal((await call('2')).status, 404);
    assert.ok((await (await call('1')).text()).includes('&lt;script&gt;'));
    assert.equal((await call('1/like', 'PUT')).status, 401);
    assert.equal((await call('1/like', 'PUT', 'bad')).status, 401);
    for (let i = 0; i < 2; i++)
      assert.equal(
        (await (await call('1/like', 'PUT', 'amy', { liked: true })).json())
          .likes,
        1,
      );
    assert.equal(
      (await (await call('1/social', 'GET', 'tom')).json()).liked,
      false,
    );
    assert.equal(
      (await (await call('1/like', 'PUT', 'amy', { liked: false })).json())
        .likes,
      0,
    );
    assert.equal(
      (await call('1/comments', 'POST', 'amy', { body: '  ' })).status,
      400,
    );
    assert.equal(
      (await call('1/comments', 'POST', 'amy', { body: 'Great!' })).status,
      201,
    );
    const c = (await (await call('1/comments')).json()).items[0];
    assert.equal(c.body, 'Great!');
    assert.equal(
      (await call('1/comments/' + c.cursor, 'DELETE', 'tom')).status,
      404,
    );
    assert.equal(
      (await call('1/comments/' + c.cursor, 'DELETE', 'amy')).status,
      204,
    );
    await db.exec(
      "INSERT INTO tripsutra_comments(spot_id,uid,author,body) SELECT '1','amy','Traveller',g::text FROM generate_series(1,32) g",
    );
    const page = await (await call('1/comments')).json();
    assert.equal(page.items.length, 30);
    assert.equal(page.more, true);
    const end = await (
      await call('1/comments?before=' + page.items.at(-1).cursor)
    ).json();
    assert.equal(end.items.length, 2);
    assert.equal(end.more, false);
    assert.equal((await (await call('1/social')).json()).comments, 32);
    await db.exec('DELETE FROM spots WHERE id=1');
    assert.equal(
      (await db.query('SELECT count(*)::int as n FROM tripsutra_comments'))
        .rows[0].n,
      0,
    );
    console.log('Feed tests passed.');
  } finally {
    server.close();
    await db.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
