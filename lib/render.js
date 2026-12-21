const path = require("node:path");
const { renderText, renderHtml } = require("./body");
const { canOpen } = require("./attachments");

function bytes(size) {
  if (size < 1024) return size + " B";
  return size < 1048576 ? Math.ceil(size / 1024) + " KiB" : (size / 1048576).toFixed(1) + " MiB";
}

function appendAddresses(parent, entries, visit) {
  for (const [index, { name, address, group }] of entries.entries()) {
    if (index) parent.append(", ");
    if (group) {
      parent.append(name + ": ");
      appendAddresses(parent, group, visit);
      parent.append(";");
      continue;
    }
    const label = name && address ? name + " <" + address + ">" : address || name || "";
    if (!address || !/^[^\s@,;<>\p{Cc}]+@[^\s@,;<>?#\p{Cc}]+$/u.test(address)) {
      parent.append(label);
      continue;
    }
    // Encode the mailbox separately so it cannot add mailto query parameters.
    const href = "mailto:" + encodeURIComponent(address).replace("%40", "@").replaceAll("%2B", "+");
    const link = parent.ownerDocument.createElement("a");
    link.href = href;
    link.title = address;
    link.textContent = label;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      // Lumine also opens anchor clicks at the document level.
      event.stopPropagation();
      visit(href);
    });
    link.addEventListener("auxclick", (event) => event.preventDefault());
    parent.append(link);
  }
}

function render(view) {
  const { content, message } = view;
  const { headers, attachments } = message;
  const doc = content.ownerDocument;
  const visit = (url) => view.run(() => view.visit(url));
  function add(parent, tag, cls = "", text = "") {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  }
  function button(parent, label, action, pressed) {
    const node = add(parent, "button", "btn btn-xs", label);
    node.type = "button";
    if (pressed != null) node.setAttribute("aria-pressed", String(pressed));
    node.addEventListener("click", () => view.run(action));
    return node;
  }

  const head = doc.createDocumentFragment();
  const line = add(head, "div", "eml-line");
  add(line, "h1", "", headers.get("subject") || "(No subject)");
  const actions = add(line, "div", "eml-actions");
  const meta = add(head, "div", "eml-meta");
  const addresses = add(meta, "div", "eml-addresses");
  const date = headers.get("date");
  if (date && Number.isFinite(+date))
    add(
      meta,
      "time",
      "",
      new Date(+date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
    );
  for (const [field, label] of [
    ["from", "From"],
    ["to", "To"],
    ["cc", "Cc"],
    ["bcc", "Bcc"],
    ["reply-to", "Reply to"],
  ]) {
    const entries = [headers.get(field)]
      .flat()
      .flatMap((x) => (x?.value?.length ? x.value : x?.text ? [{ name: x.text }] : []));
    if (entries.length) {
      const row = add(addresses, "span", "eml-field");
      add(row, "span", "eml-muted", label + " ");
      appendAddresses(add(row, "span", "eml-address"), entries, visit);
    }
  }
  if (view.hasAlternatives()) {
    const formats = add(actions, "div", "btn-group");
    formats.setAttribute("role", "group");
    formats.setAttribute("aria-label", "Message format");
    button(
      formats,
      "HTML",
      () => {
        if (view.plain) view.toggleText();
      },
      !view.plain,
    );
    button(
      formats,
      "Plain Text",
      () => {
        if (!view.plain) view.toggleText();
      },
      view.plain,
    );
  }
  if (message.raw)
    button(actions, "Headers", () => view.toggleHeaders(), view.headers).classList.add(
      "eml-headers-toggle",
    );
  button(actions, "Open Source", () => view.openSource());
  button(actions, "Print…", () => view.print());

  if (attachments.length) {
    const section = add(head, "section", "eml-files");
    section.setAttribute("aria-label", "Attachments");
    const list = add(section, "div", "eml-file-list");
    for (const file of attachments) {
      const row = add(list, "button", "eml-file");
      row.type = "button";
      row.dataset.contextMenuBoundary = "";
      const openable = canOpen(file);
      view.attachmentRows.set(row, { file, canOpen: openable });
      row.title = (openable ? "Open " : "Save as… ") + file.name + " (" + file.type + ")";
      row.addEventListener("click", () => {
        lumine.commands.dispatch(
          row,
          openable ? "eml-preview:open-attachment" : "eml-preview:save-attachment-as",
        );
      });
      const title = add(row, "span", "eml-filename", file.name);
      view.attachmentIcons.add(
        lumine.icons.applyTo(
          title,
          {
            path: path.join(view.getPath(), file.name),
            context: "eml-preview",
            hints: { directory: false, virtual: true },
          },
          { setData: false },
        ),
      );
      add(row, "span", "eml-muted", bytes(file.content.length));
    }
  }

  const body = doc.createElement("section");
  body.className = "eml-body";
  if (message.html && (!view.plain || !message.text)) {
    let images;
    try {
      images = renderHtml(body, message, visit, view.remoteImages);
    } catch (error) {
      // Complex HTML must not prevent access to the text or attachments.
      body.replaceChildren();
      add(head, "span", "eml-muted eml-notice", error.message);
      body.classList.add("eml-text");
      renderText(body, message.text || "(No plain text alternative)");
    }
    if (images?.blocked) {
      const { blocked, remote } = images;
      const notice = add(head, "div", "eml-muted eml-notice");
      const label = add(notice, "span");
      label.setAttribute("aria-live", "polite");
      const count = (n) => n + (n === 1 ? " image blocked" : " images blocked");
      label.textContent = count(blocked);
      if (remote.length) {
        const loader = view.remoteImages;
        const load = add(notice, "button", "eml-load-images", "Load images");
        load.type = "button";
        load.title =
          "Request images from external servers. The sender may learn that you opened this message.";
        load.addEventListener("click", async () => {
          if (load.disabled || loader.signal.aborted) return;
          load.disabled = true;
          load.textContent = "Loading…";
          await loader.load(remote.filter((entry) => body.contains(entry.placeholder)));
          if (loader.signal.aborted || !view.header.contains(notice)) return;
          const failed = remote.filter((entry) => body.contains(entry.placeholder)).length;
          const remaining = blocked - remote.length + failed;
          if (!remaining) return notice.remove();
          label.textContent = count(remaining);
          if (!failed || loader.remaining <= 0) return load.remove();
          load.disabled = false;
          load.textContent = "Retry";
        });
      }
    }
  } else {
    body.classList.add("eml-text");
    renderText(body, message.text || "(No message body)");
  }
  if (message.raw) add(head, "pre", "eml-raw", message.raw).hidden = !view.headers;
  view.header.replaceChildren(head);
  view.header.hidden = false;
  view.viewport.replaceChildren(body);
}

// Print only the already reconstructed message, without application chrome.
function printMessage(view) {
  const doc = view.element.ownerDocument;
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.className = "eml-print";
  doc.body.append(frame);
  try {
    const target = frame.contentDocument;
    const style = target.createElement("style");
    style.textContent =
      "body {font:11pt/1.5 sans-serif;overflow-wrap:anywhere} .eml-field {display:block} .eml-file span {margin-right:1em} .eml-text, pre {white-space:pre-wrap} img {max-width:100%} td,th {border:1px solid #999;padding:5px} header {border-bottom:1px solid #aaa;padding-bottom:1em;margin-bottom:1em}";
    target.head.append(style);
    const copy = view.content.cloneNode(true);
    for (const row of copy.querySelectorAll(".eml-file")) {
      const entry = target.createElement("div");
      entry.className = "eml-file";
      entry.append(...row.childNodes);
      row.replaceWith(entry);
    }
    for (const node of copy.querySelectorAll("button,.eml-actions,.eml-notice,[hidden]"))
      node.remove();
    target.body.append(copy);
    frame.contentWindow.print();
  } finally {
    frame.remove();
  }
}

module.exports = { render, printMessage };
