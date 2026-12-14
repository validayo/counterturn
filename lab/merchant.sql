CREATE TABLE slots(slot integer PRIMARY KEY);
CREATE TABLE deposits(
    pid integer PRIMARY KEY, slot integer NOT NULL REFERENCES slots,
    cents integer NOT NULL CHECK(cents > 0), expires integer NOT NULL,
    service integer NOT NULL CHECK(service > 0), lose_ack boolean NOT NULL,
    UNIQUE(pid,slot,cents)
);
CREATE TABLE inbox(
    id integer PRIMARY KEY, pid integer NOT NULL REFERENCES deposits,
    due double precision NOT NULL, tries integer NOT NULL DEFAULT 0,
    done boolean NOT NULL DEFAULT false
);
CREATE TABLE ledger(
    pid integer PRIMARY KEY, slot integer NOT NULL,
    status text NOT NULL CHECK(status IN ('confirm','refund')),
    cents integer NOT NULL, at_ms double precision NOT NULL,
    FOREIGN KEY(pid,slot,cents) REFERENCES deposits(pid,slot,cents),
    UNIQUE(pid,cents,status)
);
CREATE UNIQUE INDEX one_winner ON ledger(slot) WHERE status='confirm';
CREATE TABLE outbox(
    pid integer PRIMARY KEY, cents integer NOT NULL,
    status text NOT NULL DEFAULT 'refund' CHECK(status='refund'),
    ack boolean NOT NULL DEFAULT false,
    FOREIGN KEY(pid,cents,status) REFERENCES ledger(pid,cents,status)
);
CREATE TABLE availability(ready boolean);
CREATE TABLE exhausted(
    pid integer NOT NULL REFERENCES deposits,
    delivery integer PRIMARY KEY REFERENCES inbox,
    attempt integer NOT NULL CHECK(attempt >= 0),
    at_ms double precision NOT NULL
);
