const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const ipaddr = require("ipaddr.js");
const { safeName } = require("./message");

const MAX_IMAGE = 4 * 1024 * 1024;
const MAX_TOTAL = 12 * 1024 * 1024;
const MAX_REQUESTS = 32;

// Keep the original bytes associated with the exact rendered image. Saving
// must not fetch its URL again or re-encode animated or transparent images.
const displayed = new WeakMap();

function displayImage(node, file, src) {
  const type = file.type.toLowerCase();
  const ext = type === "image/jpeg" ? ".jpg" : "." + type.slice(6);
  const name = safeName(file.name, "image");
  const suffix = path.extname(name).toLowerCase();
  const matches = suffix === ext || (ext === ".jpg" && suffix === ".jpeg");
  const dataUrl = src ?? "data:" + type + ";base64," + file.content.toString("base64");
  displayed.set(node, {
    name: matches ? name : path.parse(name).name + ext,
    content: file.content,
    dataUrl,
    sourceUrl: file.sourceUrl,
  });
  node.src = dataUrl;
}

function imageFor(node) {
  return displayed.get(node);
}

function publicAddress(address) {
  return ipaddr.parse(address).range() === "unicast";
}

// Pure URL filtering during rendering. DNS and network access start only
// after the reader explicitly requests the images for this message.
function imageURL(src) {
  if (!src || src.length > 8192 || !/^https?:\/\//i.test(src) || !URL.canParse(src)) return null;
  const url = new URL(src);
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
  if (url.username || url.password || url.port || !host) return null;
  if (net.isIP(host)) {
    if (!publicAddress(host)) return null;
  } else if (!host.includes(".") || /\.(local|localhost|internal)$/i.test(host)) return null;
  url.hash = "";
  return url.href;
}

// Validate the addresses returned directly to the socket, including after
// redirects. No second resolution, browser cookies, referrer or shared agent.
function lookup(host, options, done) {
  dns.lookup(host, { all: true }, (error, addresses) => {
    if (error) return done(error);
    if (!addresses.length || addresses.some((entry) => !publicAddress(entry.address)))
      return done(new Error("Local image destination"));
    if (options.all) return done(null, addresses);
    done(null, addresses[0].address, addresses[0].family);
  });
}

async function download(src, signal, budget) {
  const sourceUrl = src;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const href = imageURL(src);
    if (!href) throw new Error("Unsupported image address");
    const client = href.startsWith("https:") ? https : http;
    const response = await new Promise((resolve, reject) => {
      client.get(href, { signal, agent: false, lookup }, resolve).on("error", reject);
    });
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        src = new URL(response.headers.location, href).href;
        if (client === https && !src.startsWith("https:")) throw new Error("Insecure redirect");
        continue;
      }
      const mime = response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
      if (response.statusCode !== 200 || !/^image\/(?:png|jpeg|gif|webp)$/.test(mime))
        throw new Error("Unsupported image response");
      const chunks = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        budget.remaining -= chunk.length;
        if (size > MAX_IMAGE || budget.remaining < 0) throw new Error("Image limit reached");
        chunks.push(chunk);
      }
      const basename = new URL(href).pathname.split("/").pop();
      let name = "image";
      try {
        name = decodeURIComponent(basename);
      } catch {
        // A malformed URL path need not prevent displaying a valid image.
      }
      return { type: mime, name, content: Buffer.concat(chunks), sourceUrl };
    } finally {
      response.destroy();
    }
  }
  throw new Error("Too many redirects");
}

class RemoteImages {
  constructor(signal) {
    this.signal = signal;
    this.cache = new Map();
    this.pending = new Map();
    this.remaining = MAX_TOTAL;
  }

  async load(entries) {
    // A signature can occur in every quoted reply. Fetch and decode each
    // distinct URL only once per batch, even when the response is an error.
    const groups = new Map();
    for (const entry of entries) {
      if (!groups.has(entry.href)) groups.set(entry.href, []);
      groups.get(entry.href).push(entry);
    }
    const queue = [...groups.keys()].slice(0, MAX_REQUESTS);
    const worker = async () => {
      while (queue.length && !this.signal.aborted && this.remaining > 0) {
        const href = queue.shift();
        const group = groups.get(href);
        try {
          if (!this.cache.has(href) && !this.pending.has(href)) {
            const signal = AbortSignal.any([this.signal, AbortSignal.timeout(10000)]);
            const task = download(href, signal, this).finally(() => this.pending.delete(href));
            this.pending.set(href, task);
          }
          const file = this.cache.get(href) ?? (await this.pending.get(href));
          this.signal.throwIfAborted();
          const first = group[0].node;
          displayImage(first, file);
          await first.decode();
          this.signal.throwIfAborted();
          this.cache.set(href, file);
          for (const { placeholder, node } of group) {
            if (node !== first) displayImage(node, file, first.src);
            placeholder.replaceWith(node);
          }
        } catch {
          // Leave the placeholder for a retry without discarding other images.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  }
}

module.exports = { RemoteImages, imageURL, displayImage, imageFor };
