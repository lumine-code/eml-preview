const { renderText, renderHtml } = require("./body");
const { canOpen } = require("./attachments");

function bytes(size) {
  if (size < 1024) return size + " B";
  return size < 1048576 ? Math.ceil(size / 1024) + " KiB" : (size / 1048576).toFixed(1) + " MiB";
}

function render(view) {
  const { content, message } = view;
  const { headers, attachments } = message;
  const doc = content.ownerDocument;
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

  const fragment = doc.createDocumentFragment();
  const head = add(fragment, "header", "eml-head");
  const line = add(head, "div", "eml-line");
  add(line, "h1", "", headers.get("subject") || "(No subject)");
  const date = headers.get("date");
  if (date && Number.isFinite(+date))
    add(
      line,
      "time",
      "",
      new Date(+date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
    );
  const addresses = add(head, "div", "eml-addresses");
  for (const [field, label] of [
    ["from", "From"],
    ["to", "To"],
    ["cc", "Cc"],
    ["bcc", "Bcc"],
    ["reply-to", "Reply to"],
  ]) {
    const value = [headers.get(field)]
      .flat()
      .map((x) => {
        if (!x?.value?.length || x.value.some((entry) => entry.group)) return x?.text;
        return x.value
          .map(({ name, address }) =>
            name && address ? name + " <" + address + ">" : address || name,
          )
          .join(", ");
      })
      .filter(Boolean)
      .join(", ");
    if (value) {
      add(addresses, "span", "eml-muted", label);
      add(addresses, "span", "", value);
    }
  }
  const actions = add(head, "div", "eml-actions");
  if (view.hasAlternatives()) {
    button(
      actions,
      "HTML",
      () => {
        if (view.plain) view.toggleText();
      },
      !view.plain,
    );
    button(
      actions,
      "Plain Text",
      () => {
        if (!view.plain) view.toggleText();
      },
      view.plain,
    );
  }
  if (message.raw) button(actions, "Headers", () => view.toggleHeaders(), view.headers);
  button(actions, "Open Source", () => view.openSource());
  button(actions, "Print…", () => view.print());
  if (view.headers) add(head, "pre", "eml-raw", message.raw);

  if (attachments.length) {
    const section = add(fragment, "section", "eml-files");
    const list = add(section, "div", "eml-line");
    add(
      list,
      "h2",
      "",
      attachments.length + (attachments.length === 1 ? " attachment" : " attachments"),
    );
    button(list, "Save All…", () => view.saveAll());
    for (const file of attachments) {
      const row = add(section, "div", "eml-file");
      const icon =
        file.type === "application/pdf"
          ? "file-pdf"
          : file.type === "message/rfc822"
            ? "mail"
            : "file-text";
      const title = add(row, "span", "icon icon-" + icon, file.name);
      title.title = file.type;
      add(row, "span", "eml-muted", bytes(file.content.length));
      if (canOpen(file)) button(row, "Open", () => view.openAttachment(file));
      button(row, "Save As…", () => view.saveAll(file));
    }
  }

  const body = add(fragment, "section", "eml-body");
  if (message.html && (!view.plain || !message.text)) {
    let blocked;
    try {
      blocked = renderHtml(body, message, (url) => view.run(() => view.visit(url)));
    } catch (error) {
      // Complex HTML must not prevent access to the text or attachments.
      body.replaceChildren();
      add(head, "span", "eml-muted eml-notice", error.message);
      body.classList.add("eml-text");
      renderText(body, message.text || "(No plain text alternative)");
    }
    if (blocked) {
      const note = add(
        head,
        "span",
        "eml-muted eml-notice",
        blocked + (blocked === 1 ? " image blocked" : " images blocked"),
      );
      note.title = "Only embedded images from this message can be displayed.";
    }
  } else {
    body.classList.add("eml-text");
    renderText(body, message.text || "(No message body)");
  }
  content.replaceChildren(fragment);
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
      "body {font:11pt/1.5 sans-serif;overflow-wrap:anywhere} .eml-addresses {display:grid;grid-template-columns:auto 1fr;gap:0 12px} .eml-file span {margin-right:1em} .eml-text, pre {white-space:pre-wrap} img {max-width:100%} td,th {border:1px solid #999;padding:5px} header, .eml-files {border-bottom:1px solid #aaa;padding-bottom:1em;margin-bottom:1em}";
    target.head.append(style);
    const copy = view.content.cloneNode(true);
    for (const node of copy.querySelectorAll("button,.eml-actions,.eml-notice")) node.remove();
    target.body.append(copy);
    frame.contentWindow.print();
  } finally {
    frame.remove();
  }
}

module.exports = { render, printMessage };
