'use strict';
// Speichert Sessions in SQLite, damit Logins einen Neustart des Servers überleben.
const { db } = require('./db');

/**
 * Meldet eine Person überall ab, auch dort, wo sie als Admin gerade in der «Ansicht als …» ist.
 * exceptSid: diese Sitzung bleibt bestehen (z.B. die, in der gerade das Passwort geändert wurde).
 */
function endSessions(userId, exceptSid = '') {
  db.prepare(
    "DELETE FROM sessions WHERE sid != ? AND (json_extract(sess, '$.userId') = ? OR json_extract(sess, '$.impersonatorId') = ?)"
  ).run(exceptSid, userId, userId);
}

module.exports = function (session) {
  class SqliteStore extends session.Store {
    constructor() {
      super();
      this.getStmt = db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?');
      this.setStmt = db.prepare(
        'INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?) ' +
          'ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires'
      );
      this.touchStmt = db.prepare("UPDATE sessions SET expires = ?, sess = json_set(sess, '$.cookie.expires', ?) WHERE sid = ?");
      this.delStmt = db.prepare('DELETE FROM sessions WHERE sid = ?');
      // Abgelaufene Sessions stündlich aufräumen.
      const cleanup = () => db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
      cleanup();
      setInterval(cleanup, 60 * 60 * 1000).unref();
    }

    get(sid, cb) {
      try {
        const row = this.getStmt.get(sid);
        if (!row || row.expires < Date.now()) return cb(null, null);
        cb(null, JSON.parse(row.sess));
      } catch (err) {
        cb(err);
      }
    }

    set(sid, sess, cb) {
      try {
        const expires = sess.cookie && sess.cookie.expires
          ? new Date(sess.cookie.expires).getTime()
          : Date.now() + 24 * 60 * 60 * 1000;
        this.setStmt.run(sid, JSON.stringify(sess), expires);
        if (cb) cb(null);
      } catch (err) {
        if (cb) cb(err);
      }
    }

    destroy(sid, cb) {
      try {
        this.delStmt.run(sid);
        if (cb) cb(null);
      } catch (err) {
        if (cb) cb(err);
      }
    }

    /** Nur die Laufzeit verlängern: Der Inhalt könnte inzwischen von einer gleichzeitigen Anfrage geändert oder gelöscht sein. */
    touch(sid, sess, cb) {
      try {
        const expires = new Date(sess.cookie.expires);
        this.touchStmt.run(expires.getTime(), expires.toISOString(), sid);
        if (cb) cb(null);
      } catch (err) {
        if (cb) cb(err);
      }
    }
  }
  return SqliteStore;
};
module.exports.endSessions = endSessions;
