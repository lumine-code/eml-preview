const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

// Bound the preview, including input streams that grow after opening.
const MAX_BYTES = 96 * 1024 * 1024;
const MAX_BODY = 4 * 1024 * 1024;
function checkSize(bytes) {
  if (bytes > MAX_BYTES) throw new Error("This message exceeds the 96 MiB preview limit.");
}

function safeName(name, fallback) {
  const clean = path.win32
    .basename(name || "")
    .replace(/[<>:"|?*\p{Cc}\p{Cf}]/gu, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
  const ext = path.extname(clean).slice(0, 16);
  const stem = path.parse(clean).name;
  if (!stem || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])([ .]|$)/i.test(stem))
    return fallback + ext;
  return Array.from(stem).slice(0, 100).join("") + ext;
}

async function parseMessage({ filePath, text, signal }) {
  signal?.throwIfAborted();
  const fromDisk = text == null;
  checkSize(fromDisk ? (await fs.promises.stat(filePath)).size : Buffer.byteLength(text));
  const { MailParser } = require("mailparser");
  const parser = new MailParser({
    skipImageLinks: true,
    skipTextLinks: true,
    skipHtmlToText: true,
    skipTextToHtml: true,
    ignoreEmbedded: true,
    checksumAlgo: false,
  });
  const result = { headers: new Map(), raw: "", attachments: [], html: "", text: "" };
  parser.on("headers", (headers) => {
    result.headers = headers;
  });
  parser.on("headerLines", (lines) => {
    result.raw = lines.map((h) => h.line).join("\n");
  });
  const input = fromDisk ? fs.createReadStream(filePath) : Readable.from([Buffer.from(text)]);
  let bytes = 0;
  await pipeline(
    input,
    async function* (stream) {
      for await (const chunk of stream) {
        bytes += chunk.length;
        checkSize(bytes);
        yield chunk;
      }
    },
    parser,
    async (parts) => {
      for await (const part of parts) {
        if (part.type === "text") {
          result.text = part.text || "";
          result.html = part.html || "";
          if (result.text.length + result.html.length > MAX_BODY)
            throw new Error("Message text exceeds the preview limit.");
          continue;
        }
        try {
          if (result.attachments.length >= 500) throw new Error("Too many attachments to preview.");
          const chunks = [];
          for await (const chunk of part.content) {
            signal?.throwIfAborted();
            chunks.push(chunk);
          }
          const type = part.contentType;
          const fallback = "attachment-" + (result.attachments.length + 1);
          let name = safeName(part.filename, fallback);
          if (type === "message/rfc822" && !/\.eml$/i.test(name)) name += ".eml";
          if (type === "application/pdf" && !path.extname(name)) name += ".pdf";
          result.attachments.push({ type, name, cid: part.cid, content: Buffer.concat(chunks) });
        } finally {
          part.release();
        }
      }
    },
    { signal },
  );
  return result;
}

async function saveAll(directory, attachments, signal) {
  for (const { name, content } of attachments) {
    const { name: stem, ext } = path.parse(name);
    for (let i = 0; ; i++) {
      signal?.throwIfAborted();
      const file = path.join(directory, i ? stem + " (" + i + ")" + ext : name);
      try {
        await fs.promises.writeFile(file, content, { flag: "wx", mode: 0o600 });
        break;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
  }
}

module.exports = { parseMessage, safeName, saveAll, checkSize };
