"use strict";

const timers = require("node:timers");

function createWorker() {
  const entry = require.resolve("./message-worker");
  if (process.type !== "renderer") {
    const { Worker } = require("node:worker_threads");
    return { worker: new Worker(entry) };
  }
  // Message text and paths are sent as data. The bootstrap contains only
  // a fixed module path, including in an installed package.
  const source = "require(" + JSON.stringify(entry) + ").connect(self)";
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Chromium worker in Electron.
    return { worker: new window.Worker(url), release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

// One MIME parser at a time bounds memory when several tabs are restored.
// A cancelled request cannot block a newer read or publish stale attachments.
module.exports = class MessageReader {
  constructor(start = createWorker, { startup = 30000, parse = 60000, idle = 8000 } = {}) {
    this.start = start;
    this.timeouts = { startup, parse, idle };
    this.queue = [];
    this.sequence = 0;
  }

  read({ filePath, text, signal }) {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.disposed) return Promise.reject(new Error("Message reader closed"));
    return new Promise((resolve, reject) => {
      const job = { filePath, text, signal, resolve, reject, id: ++this.sequence };
      job.abort = () => {
        if (job === this.active) this.finish(job, signal.reason, null, true);
        else {
          const index = this.queue.indexOf(job);
          if (index >= 0) this.queue.splice(index, 1);
          reject(signal.reason);
        }
      };
      signal.addEventListener("abort", job.abort, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  pump() {
    if (this.disposed || this.active) return;
    timers.clearTimeout(this.timer);
    const job = this.queue.shift();
    this.active = job;
    if (!job) {
      const idle = this.record;
      if (idle)
        this.timer = timers.setTimeout(() => {
          if (!this.active && this.record === idle) this.retire();
        }, this.timeouts.idle);
      return;
    }
    try {
      if (this.record) this.send(job);
      else this.launch();
    } catch (error) {
      this.finish(job, error, null, true);
    }
  }

  launch() {
    const record = this.start();
    this.record = record;
    const { worker } = record;
    const fail = (error) => {
      if (record !== this.record) return;
      if (this.active) this.finish(this.active, error, null, true);
      else this.retire();
    };
    const receive = (message) => {
      if (record !== this.record || !this.active) return;
      try {
        if (message.ready) {
          if (!record.ready) {
            record.ready = true;
            this.send(this.active);
          }
          return;
        }
        if (!record.ready || message.id !== this.active.id) return;
        if (message.error) {
          this.finish(this.active, Object.assign(new Error(message.error), { code: message.code }));
          return;
        }
        const value = message.value;
        for (const file of value.attachments) {
          const bytes = file.content;
          file.content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        }
        this.finish(this.active, null, value);
      } catch (error) {
        fail(error);
      }
    };
    const unreadable = () => fail(new Error("Unable to read MIME parser reply"));
    if (worker.on) {
      worker.on("message", receive);
      worker.on("error", fail);
      worker.on("messageerror", unreadable);
      worker.on("exit", () => fail(new Error("MIME parser exited")));
    } else {
      worker.onmessage = ({ data }) => receive(data);
      worker.onmessageerror = unreadable;
      worker.onerror = (event) => {
        event.preventDefault?.();
        fail(new Error(event.message || "MIME parser failed"));
      };
    }
    this.timer = timers.setTimeout(() => {
      if (!record.ready) fail(new Error("MIME parser startup timed out"));
    }, this.timeouts.startup);
  }

  send(job) {
    timers.clearTimeout(this.timer);
    this.timer = timers.setTimeout(() => {
      if (job === this.active) this.finish(job, new Error("Message parsing timed out"), null, true);
    }, this.timeouts.parse);
    this.record.worker.postMessage({ id: job.id, filePath: job.filePath, text: job.text });
    job.text = null;
  }

  finish(job, error, value, retire = false) {
    if (job !== this.active) return;
    this.active = null;
    job.signal.removeEventListener("abort", job.abort);
    if (retire) this.retire();
    if (error || job.signal.aborted) job.reject(error);
    else job.resolve(value);
    this.pump();
  }

  retire() {
    timers.clearTimeout(this.timer);
    const record = this.record;
    this.record = null;
    if (record) {
      try {
        record.worker.terminate();
      } finally {
        record.release?.();
      }
    }
  }

  dispose() {
    this.disposed = true;
    const error = new Error("Message reader closed");
    if (this.active) this.finish(this.active, error);
    for (const job of this.queue) {
      job.signal.removeEventListener("abort", job.abort);
      job.reject(error);
    }
    this.queue.length = 0;
    this.retire();
  }
};
