"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");
const Reader = require("../../lib/message-reader");

const filePath = path.join(__dirname, "../../spec/fixtures/review.eml");
function source(text, controller = new AbortController()) {
  return { filePath, text, signal: controller.signal };
}

function fixture(t, options) {
  const starts = [];
  const reader = new Reader(() => {
    const obj = {
      inbox: [],
      released: 0,
      closed: 0,
      worker: {
        postMessage(message) {
          obj.inbox.push(message);
        },
        terminate() {
          obj.closed++;
        },
      },
      release() {
        obj.released++;
      },
      send(data) {
        obj.worker.onmessage({ data });
      },
    };
    starts.push(obj);
    return obj;
  }, options);
  t.after(() => reader.dispose());
  return { reader, starts };
}

test("decodes a real file and reuses the parser for Unicode text and binary attachments", async (t) => {
  const reader = new Reader();
  t.after(() => reader.dispose());
  const message = await reader.read(source());
  assert.ok(message.headers.get("subject"));
  assert.equal(message.attachments[0].name, "survey.csv");
  const owner = reader.record;
  const draft =
    "Subject: New draft\r\nDate: Fri, 1 Jan 2027 12:00:00 +0000\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nZażółć 👋";
  const updated = await reader.read(source(draft));
  assert.equal(updated.headers.get("subject"), "New draft");
  assert.equal(updated.headers.get("date").toISOString(), "2027-01-01T12:00:00.000Z");
  assert.match(updated.text, /Zażółć 👋/);
  const bytes = [Buffer.from([0, 1, 128, 255]), Buffer.alloc(131070, 0xa5)];
  const mail = [
    "Subject: bytes",
    "MIME-Version: 1.0",
    "Content-Type: multipart/mixed; boundary=example",
    "",
    ...bytes.flatMap((data, i) => [
      "--example",
      "Content-Type: application/octet-stream",
      'Content-Disposition: attachment; filename="' + i + '.bin"',
      "Content-Transfer-Encoding: base64",
      "",
      data.toString("base64"),
    ]),
    "--example--",
    "",
  ].join("\r\n");
  const parsed = await reader.read(source(mail));
  assert.equal(parsed.attachments.length, 2);
  for (const [i, { content }] of parsed.attachments.entries()) {
    assert(Buffer.isBuffer(content));
    assert.equal(content.buffer.byteLength, content.length);
    assert(content.equals(bytes[i]));
  }
  await assert.rejects(reader.read({ ...source(), filePath: filePath + ".missing" }), {
    code: "ENOENT",
  });
  assert.ok(reader.record === owner, "the ready worker is reused after a read error");
  assert.equal((await reader.read(source(draft))).headers.get("subject"), "New draft");
});

test("retires a cancelled startup and ignores its late readiness and errors", async (t) => {
  const { reader, starts } = fixture(t);
  const controller = new AbortController();
  const old = reader.read(source("old", controller));
  const newer = reader.read(source("new"));
  assert.equal(starts.length, 1);
  controller.abort();
  await assert.rejects(old, { name: "AbortError" });
  assert.equal(starts.length, 2);
  const [first, second] = starts;
  assert.equal(first.closed, 1);
  assert.equal(first.released, 1);
  first.send({ ready: true });
  first.worker.onerror({ message: "old failure" });
  assert.equal(second.inbox.length, 0);
  second.send({ ready: true });
  second.send({ ready: true });
  assert.equal(second.inbox.length, 1);
  assert.equal(second.inbox[0].text, "new");
  const id = second.inbox[0].id;
  first.send({ id, value: { subject: "old", attachments: [] } });
  second.send({ id, value: { subject: "new", attachments: [] } });
  assert.equal((await newer).subject, "new");
});

test("cancels a queued message and never revives a cancelled parse after disposal", async (t) => {
  const { reader, starts } = fixture(t);
  const active = new AbortController(),
    pending = new AbortController();
  const a = reader.read(source("one", active)),
    b = reader.read(source("two", pending)),
    c = reader.read(source("three"));
  starts[0].send({ ready: true });
  pending.abort();
  await assert.rejects(b, { name: "AbortError" });
  active.abort();
  await assert.rejects(a, { name: "AbortError" });
  assert.equal(starts[0].inbox.length, 1);
  assert.equal(starts[0].closed, 1);
  starts[1].send({ ready: true });
  assert.deepEqual(
    starts[1].inbox.map((v) => v.text),
    ["three"],
  );
  const d = reader.read(source("four"));
  reader.dispose();
  await Promise.all([assert.rejects(c, /closed/), assert.rejects(d, /closed/)]);
  assert.equal(starts[1].closed, 1);
  starts[1].send({ ready: true });
  assert.equal(starts[1].inbox.length, 1);
  await assert.rejects(reader.read(source("gone")), /closed/);
});

test("bounds startup and parsing separately, including a late reply after a timeout", async (t) => {
  const { reader, starts } = fixture(t, { startup: 5, parse: 5 });
  await assert.rejects(reader.read(source("start")), /startup timed out/);
  const stalled = reader.read(source("body"));
  starts[0].send({ ready: true });
  starts[1].send({ ready: true });
  assert.equal(starts[1].inbox.length, 1);
  await assert.rejects(stalled, /parsing timed out/);
  const live = reader.read(source("success"));
  starts[1].send({ id: starts[1].inbox[0].id, value: { attachments: [] } });
  starts[2].send({ ready: true });
  starts[2].send({ id: starts[2].inbox[0].id, value: { ok: true, attachments: [] } });
  assert.equal((await live).ok, true);
});

test("restarts after an unreadable reply and a failed send without leaking the worker", async (t) => {
  const { reader, starts } = fixture(t);
  const first = reader.read(source("first"));
  starts[0].send({ ready: true });
  starts[0].worker.onmessageerror();
  await assert.rejects(first, /reply/);
  const second = reader.read(source("second"));
  starts[1].worker.postMessage = () => {
    throw new Error("send");
  };
  starts[1].send({ ready: true });
  await assert.rejects(second, /send/);
  assert.deepEqual(
    starts.map((s) => [s.closed, s.released]),
    [
      [1, 1],
      [1, 1],
    ],
  );
});

test(
  "releases an idle worker and ignores its callbacks during a cold restart",
  { timeout: 10000 },
  async (t) => {
    const { reader, starts } = fixture(t, { idle: 5 });
    const ended = Promise.withResolvers();
    const first = reader.read(source("one"));
    const old = starts[0];
    const release = old.release;
    old.release = () => {
      release();
      ended.resolve();
    };
    old.send({ ready: true });
    old.send({ id: old.inbox[0].id, value: { subject: "first", attachments: [] } });
    assert.equal((await first).subject, "first");
    await ended.promise;
    assert.equal(reader.record, null);
    assert.equal(old.closed, 1);
    assert.equal(old.released, 1);
    const second = reader.read(source("two"));
    assert.equal(starts.length, 2);
    old.worker.onmessageerror();
    const next = starts[1];
    next.send({ ready: true });
    next.send({ id: next.inbox[0].id, value: { subject: "second", attachments: [] } });
    assert.equal((await second).subject, "second");
  },
);

test("skips a cancelled read before startup and reports constructor failures to the caller", async (t) => {
  const boot = t.mock.fn(() => {
    throw new Error("creation failed");
  });
  const reader = new Reader(boot);
  t.after(() => reader.dispose());
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(reader.read(source("closed", controller)), { name: "AbortError" });
  assert.equal(boot.mock.callCount(), 0);
  await assert.rejects(reader.read(source("later")), /creation failed/);
  assert.equal(boot.mock.callCount(), 1);
  assert.equal(reader.active, undefined);
  assert.equal(reader.queue.length, 0);
});
