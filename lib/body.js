const { imageURL, displayImage } = require("./remote-images");

// Match the complete URL including credentials so link() can reject it as a
// whole. Never guess a scheme for a bare domain.
let webLinks;

function getLinks() {
  if (!webLinks) {
    const { LinkifyIt } = require("linkify-it");
    webLinks = new LinkifyIt({ fuzzyLink: false, fuzzyEmail: false, urlAuth: true });
  }
  return webLinks;
}

// Parse outside the browser. Only create known elements, text, and local
// raster images. No sender-controlled markup is passed to the live DOM.
const allowed = new Set(
  "p div span br hr em strong b i u s del sub sup small pre code h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption img a blockquote".split(
    " ",
  ),
);
const ignore = new Set(
  "head title script style template svg math form iframe object embed noscript video audio".split(
    " ",
  ),
);

function quote(document) {
  const details = document.createElement("details");
  details.open = true;
  const summary = document.createElement("summary");
  summary.setAttribute("aria-label", "Quoted message");
  const label = document.createElement("span");
  label.textContent = "Quoted message";
  summary.append(label);
  const content = document.createElement("blockquote");
  details.append(summary, content);
  return { details, content };
}

function renderText(root, text, visit) {
  let linksLeft = 10000;
  function appendText(parent, value) {
    let offset = 0;
    if (linksLeft && /https?:\/\//i.test(value)) {
      for (const match of getLinks().match(value) ?? []) {
        if (!/^https?:$/i.test(match.schema)) continue;
        const node = parent.ownerDocument.createElement("a");
        if (!link(node, match.raw, visit)) continue;
        node.textContent = match.raw;
        parent.append(value.slice(offset, match.index), node);
        offset = match.lastIndex;
        if (--linksLeft === 0) break;
      }
    }
    parent.append(value.slice(offset));
  }
  // Keep long runs of plain text in a single DOM node.
  const quotes = /^(?:[ \t]*>[^\n]*(?:\n|$))+/gm;
  let start = 0,
    count = 0;
  for (const match of text.matchAll(quotes)) {
    if (++count > 1000) break;
    appendText(root, text.slice(start, match.index));
    const { details, content } = quote(root.ownerDocument);
    appendText(content, match[0].replace(/^[ \t]*> ?/gm, ""));
    root.append(details);
    start = match.index + match[0].length;
  }
  appendText(root, text.slice(start));
}

function isMailbox(address) {
  return /^[^\s@,;<>\p{Cc}]+@[^\s@,;<>?#\p{Cc}]+$/u.test(address);
}

function link(node, href, visit) {
  if (!/^(?:https?:\/\/|mailto:)/i.test(href) || !URL.canParse(href)) return;
  const url = new URL(href);
  if (url.username || url.password) return;
  if (url.protocol === "mailto:") {
    try {
      const address = decodeURIComponent(url.pathname);
      if (isMailbox(address)) node.dataset.emailAddress = address;
    } catch {
      // Invalid percent escapes leave the original link without a copy action.
    }
  } else {
    node.dataset.linkAddress = url.href;
  }
  node.title = url.href;
  node.tabIndex = 0;
  node.setAttribute("role", "link");
  node.addEventListener("click", () => visit(url.href));
  node.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      visit(url.href);
    }
  });
  return true;
}

function renderHtml(root, message, visit, remoteImages) {
  const document = root.ownerDocument;
  const stack = [root];
  const images = new Map();
  const remote = [];
  let count = 0,
    imageBytes = 0,
    blocked = 0;
  for (const file of message.attachments) {
    if (file.cid && /^image\/(png|gif|jpeg|webp)$/i.test(file.type)) images.set(file.cid, file);
  }
  const { Parser } = require("htmlparser2");
  const parser = new Parser({
    onopentag(name, attrs) {
      if (++count > 30000 || stack.length > 128) throw new Error("HTML is too complex to preview.");
      const parent = stack.at(-1);
      if (!parent || ignore.has(name)) {
        stack.push(null);
        return;
      }
      if (!allowed.has(name)) {
        stack.push(parent);
        return;
      }
      if (name === "blockquote") {
        const { details, content } = quote(document);
        parent.append(details);
        stack.push(content);
        return;
      }
      const node = document.createElement(name);
      if (name === "img") {
        node.draggable = false;
        node.addEventListener("dragstart", (event) => event.preventDefault());
        const href = imageURL(attrs.src);
        const file = /^cid:/i.test(attrs.src) && images.get(attrs.src.slice(4));
        node.alt = attrs.alt || file?.name || "";
        if (href && remoteImages.cache.has(href)) {
          displayImage(node, remoteImages.cache.get(href));
        } else if (file && (imageBytes += file.content.length) <= 8 * 1024 * 1024) {
          displayImage(node, file);
        } else {
          blocked++;
          const placeholder = document.createTextNode(attrs.alt ? "[" + attrs.alt + "]" : "");
          parent.append(placeholder);
          if (href) remote.push({ href, placeholder, node });
          stack.push(null);
          return;
        }
      }
      if (name === "a") link(node, attrs.href, visit);
      if (name === "td" || name === "th") {
        for (const key of ["colspan", "rowspan"])
          if (/^[1-9]\d?$/.test(attrs[key])) node.setAttribute(key, attrs[key]);
      }
      if (attrs.dir === "rtl" || attrs.dir === "ltr") node.dir = attrs.dir;
      parent.append(node);
      stack.push(node);
    },
    onclosetag() {
      stack.pop();
    },
    ontext(text) {
      if (++count > 60000) throw new Error("HTML is too complex to preview.");
      stack.at(-1)?.append(text);
    },
  });
  parser.end(message.html);
  return { blocked, remote };
}

module.exports = { renderText, renderHtml, isMailbox };
