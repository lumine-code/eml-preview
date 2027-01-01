"use strict";

const { parseMessage } = require("./message");
// Include the parser's dependency graph in the worker startup deadline.
require("mailparser");

function connect(port) {
  async function receive({ id, filePath, text }) {
    try {
      const value = await parseMessage({ filePath, text });
      const files = [];
      for (const file of value.attachments) {
        // A small Buffer can share a Node slab with unrelated data.
        // Transfer owned bytes only and avoid copying large attachments.
        const content = file.content;
        if (content.byteOffset || content.byteLength !== content.buffer.byteLength)
          file.content = Uint8Array.from(content);
        if (file.content.byteLength) files.push(file.content.buffer);
      }
      port.postMessage({ id, value }, files);
    } catch (error) {
      port.postMessage({ id, error: error.message || "Unable to parse message", code: error.code });
    }
  }
  if (port.on) port.on("message", receive);
  else port.onmessage = ({ data }) => receive(data);
  port.postMessage({ ready: true });
}
if (require.main === module) connect(require("node:worker_threads").parentPort);
module.exports = { connect };
