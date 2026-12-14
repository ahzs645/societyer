CREATE TABLE connections (
  owner TEXT PRIMARY KEY,
  state TEXT,
  started INTEGER,
  sealed TEXT,
  lease INTEGER NOT NULL DEFAULT 0
);
