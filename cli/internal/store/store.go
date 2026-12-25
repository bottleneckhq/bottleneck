// Package store reads and writes the SQLite database shared with the desktop app.
//
// The app's rules apply here too: every change to a project, task, run, or event
// is saved in one transaction with its timeline event and change_log entry.
package store

import (
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

// The SQL files are exported from the desktop app (see the README), so both
// programs run byte-for-byte the same migrations.
//
//go:embed migrations/*.sql
var migrationFiles embed.FS

// minMigrationKey holds the oldest migration a program must know to write safely.
const minMigrationKey = "min_migration"

// ErrMoveNeeded means the data is still where older desktop apps kept it.
var ErrMoveNeeded = errors.New("your data is still in the desktop app's old folder. Update the Bottleneck desktop app and open it once, then try again")

type queryer interface {
	Exec(string, ...any) (sql.Result, error)
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

// Conn is the database, or one transaction on it.
type Conn struct {
	q        queryer
	DeviceID string
}

type Store struct {
	Conn
	db *sql.DB
}

// Dir is the data folder. BOTTLENECK_USER_DATA overrides it in the app and the CLI.
func Dir() (string, error) {
	if dir := os.Getenv("BOTTLENECK_USER_DATA"); dir != "" {
		return dir, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".bottleneck", "data"), nil
}

// Open opens the shared database, creating it when this is the first program to run.
func Open() (*Store, error) {
	dir, err := Dir()
	if err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "bottleneck.db")
	if _, err := os.Stat(path); errors.Is(err, fs.ErrNotExist) && os.Getenv("BOTTLENECK_USER_DATA") == "" {
		// Starting an empty database here would strand the existing one.
		if config, err := os.UserConfigDir(); err == nil {
			if _, err := os.Stat(filepath.Join(config, "Bottleneck", "bottleneck.db")); err == nil {
				return nil, ErrMoveNeeded
			}
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return OpenPath(path)
}

// WriteBlocked reports whether the database couldn't be written, as in an agent's sandbox.
// Opening and reading still work there.
func WriteBlocked(err error) bool {
	var failure *sqlite.Error
	if errors.As(err, &failure) {
		// The low byte is the kind of error; the rest says more about it.
		code := failure.Code() & 0xff
		return code == sqlite3.SQLITE_READONLY || code == sqlite3.SQLITE_CANTOPEN
	}
	return errors.Is(err, fs.ErrPermission)
}

func OpenPath(path string) (*Store, error) {
	// Taking the write lock up front lets busy_timeout cover the whole transaction.
	db, err := sql.Open("sqlite", "file:"+strings.NewReplacer("%", "%25", "?", "%3f", "#", "%23").Replace(path)+
		"?_txlock=immediate&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{Conn: Conn{q: db}, db: db}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	if err := s.Tx(func(c *Conn) error {
		id, err := c.Meta("device_id")
		if err == nil && id == "" {
			id = NewID()
			err = c.SetMeta("device_id", id)
		}
		s.DeviceID = id
		return err
	}); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

// Tx runs work in one transaction. Use only the given Conn inside it.
func (s *Store) Tx(work func(*Conn) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := work(&Conn{q: tx, DeviceID: s.DeviceID}); err != nil {
		return err
	}
	return tx.Commit()
}

type migration struct {
	id        int
	name, sql string
}

func migrations() ([]migration, error) {
	entries, err := migrationFiles.ReadDir("migrations")
	if err != nil {
		return nil, err
	}
	var list []migration
	for i, entry := range entries {
		number, name, _ := strings.Cut(strings.TrimSuffix(entry.Name(), ".sql"), "-")
		id, err := strconv.Atoi(number)
		if err != nil || id != i+1 {
			return nil, fmt.Errorf("unexpected migration file %s", entry.Name())
		}
		body, err := migrationFiles.ReadFile("migrations/" + entry.Name())
		if err != nil {
			return nil, err
		}
		list = append(list, migration{id, name, string(body)})
	}
	return list, nil
}

func (s *Store) migrate() error {
	known, err := migrations()
	if err != nil {
		return err
	}
	// The usual case needs no write lock.
	var latest int
	if s.db.QueryRow("SELECT COALESCE(MAX(id), 0) FROM schema_migrations").Scan(&latest) == nil && latest == len(known) {
		return s.check(&s.Conn, known)
	}
	return s.Tx(func(c *Conn) error {
		if _, err := c.q.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  ) STRICT`); err != nil {
			return err
		}
		if err := s.check(c, known); err != nil {
			return err
		}
		var applied int
		if err := c.q.QueryRow("SELECT COUNT(*) FROM schema_migrations").Scan(&applied); err != nil {
			return err
		}
		for _, m := range known[min(applied, len(known)):] {
			if _, err := c.q.Exec(m.sql); err != nil {
				return fmt.Errorf("migration %d (%s) failed: %w", m.id, m.name, err)
			}
			if _, err := c.q.Exec("INSERT INTO schema_migrations (id, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
				m.id, m.name, checksum(m.sql), now()); err != nil {
				return err
			}
		}
		return nil
	})
}

// check confirms the applied migrations are the ones this version knows. Newer
// ones are fine unless they say this version can no longer write safely.
func (s *Store) check(c *Conn, known []migration) error {
	rows, err := c.q.Query("SELECT id, name, checksum FROM schema_migrations ORDER BY id")
	if err != nil {
		return err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var id int
		var name, sum string
		if err := rows.Scan(&id, &name, &sum); err != nil {
			return err
		}
		if count++; id != count {
			return errors.New("the database's upgrade history has gaps. Restore a backup")
		}
		if id <= len(known) && (known[id-1].name != name || checksum(known[id-1].sql) != sum) {
			return fmt.Errorf("database upgrade %d (%s) doesn't match this version of Bottleneck", id, name)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	if count > len(known) {
		value, err := c.Meta(minMigrationKey)
		if err != nil {
			return err
		}
		if needed, _ := strconv.Atoi(value); needed > len(known) {
			return errors.New("a newer version of Bottleneck upgraded your data. Update the Bottleneck CLI to keep using it")
		}
	}
	return nil
}

func checksum(sql string) string {
	sum := sha256.Sum256([]byte(sql))
	return hex.EncodeToString(sum[:])
}

func now() int64 { return time.Now().UnixMilli() }

// Meta reads a local bookkeeping value, or "" when it isn't set.
func (c *Conn) Meta(key string) (string, error) {
	var value string
	err := c.q.QueryRow("SELECT value FROM meta WHERE key = ?", key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return value, err
}

func (c *Conn) SetMeta(key, value string) error {
	_, err := c.q.Exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value)
	return err
}

// Setting reads one of the desktop app's own settings as JSON, or "" when it isn't set.
func (c *Conn) Setting(key string) (string, error) {
	var value string
	err := c.q.QueryRow("SELECT value FROM settings WHERE scope = 'app' AND key = ? AND deleted_at IS NULL", key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return value, err
}

func (c *Conn) DeleteMeta(key string) error {
	_, err := c.q.Exec("DELETE FROM meta WHERE key = ?", key)
	return err
}

func (c *Conn) log(entity, id string, at int64) error {
	_, err := c.q.Exec("INSERT INTO change_log (entity, entity_id, changed_at) VALUES (?, ?, ?)", entity, id, at)
	return err
}

// Path is the open database's file.
func (s *Store) Path() (path string, err error) {
	err = s.db.QueryRow("SELECT file FROM pragma_database_list WHERE name = 'main'").Scan(&path)
	return path, err
}
