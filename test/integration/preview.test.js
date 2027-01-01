const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

describe("EML Preview", () => {
  let file, dir;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("eml-preview");
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "eml-spec-"));
    const folder = path.join(dir, "Mail [2]");
    await fs.mkdir(folder);
    file = path.join(folder, "Review [2].EML");
    await fs.copyFile(path.join(__dirname, "../../spec/fixtures", "review.eml"), file);
  });
  afterEach(async () => {
    for (const pane of lumine.workspace.getPanes()) await pane.destroyItems();
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function open() {
    const view = await lumine.workspace.open(file);
    await view.ready;
    assert.ok(view.message, view.element.textContent.slice(0, 120));
    return view;
  }

  it("navigates rendered attachments and reopens nested replies without opening files", async () => {
    const view = await open();
    const main = lumine.packages.getActivePackage("eml-preview").mainModule;
    const adapter = main.provideNavigationAdapter();
    assert.equal(adapter.handlesItem(view), true);
    let outline;
    const lease = adapter.observeHeaders(view, (rows) => (outline = rows));
    try {
      assert.deepEqual(
        outline.map((entry) => entry.text),
        ["Headers", "Attachments", "Body"],
      );
      assert.equal(outline[1].children[0].text, "survey.csv");
      const quote = view.viewport.querySelector("details");
      quote.open = false;
      adapter.navigateTo(view, outline[2].children[0], { focus: false });
      assert.equal(quote.open, true);
      view.toggleText();
      assert.equal(outline[2].children[0].element, view.viewport.querySelector("details"));
    } finally {
      lease.dispose();
    }
  });
  it("exposes fresh snapshots for message tools and invalidates them after edits", async () => {
    const view = await open();
    const service = lumine.packages.getActivePackage("eml-preview").mainModule.provideMessage();
    assert.equal(service.itemForTarget(view.header.querySelector("h1")), view);
    const initial = await service.getSource(view);
    assert.equal(Buffer.isBuffer(initial.source), true);
    const editor = await service.openSource(view);
    assert.equal(initial.isCurrent(), false);
    editor.setText("Subject: Unpublished\n\nDraft");
    const draft = await service.getSource(view);
    assert.equal(draft.source, editor.getText());
    editor.undo();
    assert.equal(draft.isCurrent(), false);
  });

  for (const failed of [false, true]) {
    it(
      "keeps the previous preview on a late " +
        (failed ? "error" : "answer") +
        " after a source edit",
      async (t) => {
        const view = await open();
        const editor = await view.openSource();
        await view.ready;
        assert.ok(view.editor === editor, "preview follows the source tab");
        const old = view.message;
        const title = view.header.querySelector("h1").textContent;
        const pending = Promise.withResolvers();
        const request = t.mock.method(view.reader, "read", () => pending.promise, { times: 1 });
        view.reload();
        const waiting = view.ready;
        assert.equal(request.mock.callCount(), 1);
        editor.setText("Subject: Next version\n\nChanged body");
        if (failed)
          pending.reject(Object.assign(new Error("old file missing"), { code: "ENOENT" }));
        else pending.resolve({ ...old, headers: new Map([["subject", "Expired"]]) });
        await waiting;
        assert.ok(
          view.message === old,
          "the old completion cannot replace or retire the visible result",
        );
        assert.equal(view.header.querySelector("h1").textContent, title);
        assert.equal(view.getFileState(), "unmodified");
        view.reload();
        await view.ready;
        assert.equal(view.header.querySelector("h1").textContent, "Next version");
        assert.match(view.viewport.textContent, /Changed body/);
        assert.ok(lumine.workspace.getActiveTextEditor() === editor, "source keeps focus");
        editor.undo();
      },
    );
  }

  it("retires the reader when closed during a pending load and ignores an older answer", async (t) => {
    const view = await open();
    const reader = view.reader;
    const message = view.message;
    const late = [];
    t.mock.method(reader, "read", ({ signal }) => {
      const response = Promise.withResolvers();
      late.push({ signal, response });
      return response.promise;
    });
    view.reload();
    const first = view.ready;
    await conditionPromise(() => late.length === 1, "first read after watcher readiness");
    view.reload();
    const second = view.ready;
    await conditionPromise(() => late.length === 2, "second read after superseding the first");
    assert.equal(late.length, 2);
    assert.equal(late[0].signal.aborted, true);
    late[0].response.resolve(message);
    await first;
    assert.equal(view.element.getAttribute("aria-busy"), "true");
    const closing = lumine.packages.deactivatePackage("eml-preview");
    await closing;
    await conditionPromise(() => view.isDestroyed(), "retired preview on deactivation");
    assert.equal(reader.disposed, true);
    assert.equal(reader.record, null);
    assert.equal(late[1].signal.aborted, true);
    late[1].response.resolve(message);
    await second;
    assert.equal(view.message, null);
    assert.equal(view.content.childNodes.length, 0);
  });

  function expectDragBlocked(image) {
    assert.equal(image.draggable, false);
    const event = new DragEvent("dragstart", { bubbles: true, cancelable: true });
    image.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }

  async function openJpeg() {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 16;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, 32, 16);
    const jpeg = canvas.toDataURL("image/jpeg");
    await fs.writeFile(
      file,
      [
        "Subject: Photo",
        "Content-Type: multipart/related; boundary=m",
        "",
        "--m",
        "Content-Type: text/html",
        "",
        '<img src="cid:photo">',
        "--m",
        "Content-Type: image/jpeg",
        "Content-ID: <photo>",
        'Content-Disposition: inline; filename="bridge.jpg"',
        "Content-Transfer-Encoding: base64",
        "",
        jpeg.split(",")[1],
        "--m--",
        "",
      ].join("\r\n"),
    );
    const view = await open();
    const image = view.viewport.querySelector("img");
    await image.decode();
    return { view, image, jpeg };
  }

  async function copyImage(mock, view, image) {
    const menu = lumine.contextMenu.templateForElement(image);
    assert.equal(
      menu.find((item) => item.command === "eml-preview:copy-image")?.label,
      "Copy Image",
    );
    const write = mock.method(lumine.clipboard, "writeImage", async () => {});
    const copy = mock.method(view, "copyImage");
    lumine.commands.dispatch(image, "eml-preview:copy-image");
    await copy.mock.calls.at(-1).result;
    assert.equal(write.mock.callCount(), 1);
    const png = write.mock.calls.at(-1).arguments[0];
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), image.naturalWidth);
    assert.equal(png.readUInt32BE(20), image.naturalHeight);
    return png;
  }

  it("copies the full image as PNG even when the displayed JPEG is scaled down", async (t) => {
    const { view, image } = await openJpeg();
    image.style.width = "8px";
    const png = await copyImage(t.mock, view, image);
    const result = document.createElement("img");
    result.src = "data:image/png;base64," + png.toString("base64");
    await result.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(result, 0, 0);
    assert.ok(ctx.getImageData(0, 0, 1, 1).data[0] > 240);
    assert.ok(!commands(view.viewport).includes("eml-preview:copy-image"));
  });

  it("does not overwrite the clipboard when the message changes during decoding", async (t) => {
    const { view, image } = await openJpeg();
    const write = t.mock.method(lumine.clipboard, "writeImage", async () => {});
    const copying = view.copyImage(image);
    view.paint();
    await copying;
    assert.equal(write.mock.callCount(), 0);
  });

  it("offers a temporary image tab only while the image editor service is connected", async (t) => {
    const { view, image, jpeg } = await openJpeg();
    const command = "eml-preview:open-in-image-editor";
    assert.ok(!commands(image).includes(command));
    await lumine.packages.activatePackage("image-editor");
    let item;
    try {
      assert.deepEqual(commands(image).slice(0, 3), [
        command,
        "eml-preview:copy-image",
        "eml-preview:save-image-as",
      ]);
      const openImage = t.mock.method(view, "openInImageEditor");
      lumine.commands.dispatch(image, command);
      item = await openImage.mock.calls.at(-1).result;
      assert.equal(item.isTemporary(), true);
      assert.equal(item.getPath(), null);
      assert.equal(item.getTitle(), "bridge.jpg");
      assert.equal(item.getDataUrl(), jpeg);
      assert.equal(lumine.workspace.paneForItem(item), lumine.workspace.paneForItem(view));
    } finally {
      item?.destroy();
      await lumine.packages.deactivatePackage("image-editor");
    }
    assert.ok(!commands(image).includes(command));
    assert.ok(commands(image).includes("eml-preview:copy-image"));
  });

  async function saveImage(mock, view, image, expectedName, data) {
    const menu = lumine.contextMenu.templateForEvent({ target: image });
    assert.equal(
      menu.find((item) => item.command === "eml-preview:save-image-as")?.label,
      "Save Image As…",
    );
    assert.equal(
      menu.some((item) => item.command === "eml-preview:toggle-headers"),
      false,
    );
    assert.equal(
      menu.some((item) => item.command === "eml-preview:toggle-plain-text"),
      false,
    );
    assert.equal(
      menu.some((item) => item.command === "eml-preview:save-all-attachments"),
      false,
    );
    const output = path.join(dir, "exported.png");
    const host = lumine.workspace.getWindowForElement(view.element);
    const dialog = mock.method(host, "showSaveDialog", async () => ({ filePath: output }));
    const save = mock.method(view, "saveAttachments");
    lumine.commands.dispatch(image, "eml-preview:save-image-as");
    assert.deepEqual(globalThis.callArgs(dialog), [
      [
        {
          defaultPath: path.join(path.dirname(file), expectedName),
        },
      ],
    ]);
    await save.mock.calls.at(-1).result;
    assert.equal((await fs.readFile(output)).equals(data), true);
  }

  it("aligns each address field on its own row even in a wide pane", async () => {
    await fs.writeFile(
      file,
      [
        "From: Ana <ana@example.org>",
        "To: Rui <rui@example.org>, Ari <ari@example.org>",
        "Cc: team@example.org",
        "Bcc: review@example.org",
        "Reply-To: reply@example.org",
        "",
        "Message",
      ].join("\n"),
    );
    const view = await open();
    view.element.style.cssText = "position:absolute; width:1600px; height:600px; top:0; left:0";
    const fields = [...view.header.querySelectorAll(".eml-field")];
    assert.deepEqual(
      fields.map((field) => [...field.querySelectorAll("a")].map((link) => link.href)),
      [
        ["mailto:ana@example.org"],
        ["mailto:rui@example.org", "mailto:ari@example.org"],
        ["mailto:team@example.org"],
        ["mailto:review@example.org"],
        ["mailto:reply@example.org"],
      ],
    );
    assert.deepEqual(
      fields.map((field) => field.firstElementChild.textContent.trim()),
      ["From", "To", "Cc", "Bcc", "Reply to"],
    );
    const values = fields.map((field) =>
      field.querySelector(".eml-address").getBoundingClientRect(),
    );
    assert.ok(values[0].width > 0);
    for (let i = 1; i < values.length; i++) {
      assert.ok(values[i].top >= values[i - 1].bottom);
      assert.equal(values[i].left, values[0].left);
    }
  });
  it("links each complete display name and mailbox and requests confirmation once", async (t) => {
    await fs.writeFile(
      file,
      "From: Ana Novak <ana+review@example.org>\nTo: Team: Sam <sam@example.org>, Jo <jo@example.org>;\n\nHello",
    );
    const view = await open();
    const links = [...view.header.querySelectorAll(".eml-address a")];
    assert.deepEqual(
      links.map((node) => node.textContent),
      ["Ana Novak <ana+review@example.org>", "Sam <sam@example.org>", "Jo <jo@example.org>"],
    );
    const host = lumine.workspace.getWindowForElement(view.element);
    const confirm = t.mock.method(host, "confirm", async () => 0);
    const openLink = t.mock.method(lumine.shell, "openExternal", async () => {});
    links[0].click();
    await flushMicrotasks();
    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(openLink.mock.callCount(), 0);
    confirm.mock.mockImplementation(async () => 1);
    links[0].click();
    await flushMicrotasks();
    assert.deepEqual(globalThis.callArgs(openLink), [["mailto:ana+review@example.org"]]);
  });
  it("copies only the clicked mailbox without selecting text or opening a mail app", async (t) => {
    await fs.writeFile(
      file,
      [
        "From: Ana Novak <ana+review@example.org>",
        "To: Team: Sam <sam@example.org>, Jo Jones <jo@example.org>;",
        "Cc: copy@example.org",
        "Bcc: private@example.org",
        "Reply-To: Replies <reply@example.org>",
        "Content-Type: text/html; charset=UTF-8",
        "",
        '<a href="mailto:contact%2Btest@example.org?subject=Review&amp;cc=team@example.org"><b>Contact us</b></a>',
        '<a href="https://example.org">Site</a>',
      ].join("\r\n"),
    );
    const view = await open();
    const command = "eml-preview:copy-email-address";
    const write = t.mock.method(lumine.clipboard, "write", () => {});
    const visit = t.mock.method(view, "visit", () => {});
    const links = [...view.header.querySelectorAll(".eml-address a")];
    links[0].focus();
    view.element.ownerDocument.getSelection().removeAllRanges();
    for (const target of [...links, view.viewport.querySelector("b")]) {
      const menu = lumine.contextMenu.templateForElement(target);
      assert.equal(menu.find((item) => item.command === command)?.label, "Copy Email Address");
      assert.equal(
        menu.some((item) => item.command === "core:copy"),
        false,
      );
      lumine.commands.dispatch(target, command);
    }
    assert.deepEqual(globalThis.callArgs(write), [
      ["ana+review@example.org"],
      ["sam@example.org"],
      ["jo@example.org"],
      ["copy@example.org"],
      ["private@example.org"],
      ["reply@example.org"],
      ["contact+test@example.org"],
    ]);
    assert.equal(visit.mock.callCount(), 0);
    assert.ok(!commands(view.header.querySelector("h1")).includes(command));
    assert.ok(!commands(view.viewport.querySelector("a:last-of-type")).includes(command));
  });
  it("copies the clicked web address separately from its label and confirms browser opens", async (t) => {
    await fs.writeFile(
      file,
      [
        "Subject: Web",
        "Content-Type: text/html; charset=utf-8",
        "",
        '<a href="https://example.org/first">First</a>',
        '<a href="https://example.org/report?lang=pl&amp;item=2#files">View <b>report</b></a>',
        '<a href="mailto:ana@example.org">Ana</a>',
        '<a href="file:///private.txt">File</a>',
        '<a href="https://user:pass@example.org/">Credentials</a>',
      ].join("\n"),
    );
    const view = await open();
    const [first, second, ...other] = view.viewport.querySelectorAll("a");
    const target = second.querySelector("b");
    first.focus();
    const host = lumine.workspace.getWindowForElement(view.element);
    const confirm = t.mock.method(host, "confirm", async () => 0);
    const external = t.mock.method(lumine.shell, "openExternal", async () => {});
    const write = t.mock.method(lumine.clipboard, "write", () => {});
    const url = "https://example.org/report?lang=pl&item=2#files";
    const menu = lumine.contextMenu.templateForElement(target);
    assert.equal(
      menu.find((item) => item.command === "eml-preview:copy-link-address")?.label,
      "Copy Link Address",
    );
    assert.deepEqual(commands(target).slice(0, 3), [
      "eml-preview:open-link-in-browser",
      "eml-preview:copy-link-address",
      "eml-preview:copy-link-text",
    ]);
    for (const link of other) assert.ok(!commands(link).includes("eml-preview:copy-link-address"));
    lumine.commands.dispatch(target, "eml-preview:copy-link-address");
    lumine.commands.dispatch(target, "eml-preview:copy-link-text");
    assert.deepEqual(globalThis.callArgs(write), [[url], ["View report"]]);
    assert.equal(confirm.mock.callCount(), 0);
    lumine.commands.dispatch(target, "eml-preview:open-link-in-browser");
    await flushMicrotasks();
    assert.equal(confirm.mock.calls.at(-1).arguments[0].detail, url);
    assert.equal(external.mock.callCount(), 0);
    confirm.mock.mockImplementation(async () => 1);
    lumine.commands.dispatch(target, "eml-preview:open-link-in-browser");
    await flushMicrotasks();
    assert.deepEqual(globalThis.callArgs(external), [[url]]);
  });
  it("recognizes plain text URLs in quoted replies and leaves punctuation outside", async (t) => {
    await fs.writeFile(
      file,
      "Subject: Text\n\nVisit https://example.org.\n> See (http://example.org/note?x=3#part).\n> Skip https://user:pass@example.org.",
    );
    const view = await open();
    const links = view.viewport.querySelectorAll("a");
    assert.equal(links.length, 2);
    assert.equal(links[0].textContent, "https://example.org");
    assert.ok(!commands(links[0]).includes("eml-preview:copy-link-text"));
    assert.ok(links[1].closest("blockquote"));
    const write = t.mock.method(lumine.clipboard, "write", () => {});
    lumine.commands.dispatch(links[1], "eml-preview:copy-link-address");
    assert.deepEqual(globalThis.callArgs(write), [["http://example.org/note?x=3#part"]]);
  });
  it("uses live Lumine icons for virtual attachments and releases old rows", async () => {
    const view = await open();
    const title = view.header.querySelector(".eml-filename");
    assert.equal(title.classList.contains("icon"), true);
    const { Icon } = require("lumine");
    const provider = lumine.icons.addProvider(
      {
        id: "eml-test-icons",
        handles: ["path"],
        usesContext: true,
        iconFor(target) {
          if (
            target.context === "eml-preview" &&
            target.hints.virtual &&
            target.path === path.join(file, "survey.csv")
          )
            return Icon.classes(["icon-eml-survey"]);
          return null;
        },
      },
      { priority: 100 },
    );
    try {
      await conditionPromise(() => title.classList.contains("icon-eml-survey"), "attachment icon");
      view.toggleText();
      assert.equal(title.classList.contains("icon"), false);
      assert.equal(
        view.header.querySelector(".eml-filename").classList.contains("icon-eml-survey"),
        true,
      );
    } finally {
      provider.dispose();
    }
    await conditionPromise(() => !view.header.querySelector(".icon-eml-survey"), "icon fallback");
  });
  it("uses the default path opener and keeps the text editor available", async () => {
    const choices = lumine.workspace.getAvailablePathOpeners(file);
    assert.equal(choices[0].id, "eml-preview");
    assert.equal(
      choices.some((c) => c.id === "text-editor"),
      true,
    );
    const view = await open();
    assert.equal(view.element.querySelector("h1").textContent, "Riverside footbridge review");
    assert.equal(view.element.querySelectorAll("td").length, 6);
    assert.equal(view.element.querySelector("details").open, true);
    assert.equal(view.getMetadata()[0].rows[1].value, 1);
    assert.ok(view.message.attachments[0].content.toString().includes("deck,3.20"));
    assert.equal(getComputedStyle(view.header.querySelector(".eml-raw")).display, "none");
    assert.equal(await lumine.workspace.open(file), view);
    const editor = await view.openSource();
    assert.equal(editor.getPath(), file);
    assert.ok(editor.getText().includes("multipart/mixed"));
    assert.equal(view.editor, editor);
  });
  it("uses the indentation line to fold expanded quotes in both formats", async () => {
    const view = await open();
    view.element.style.cssText = "position:absolute; width:800px; height:800px; top:0; left:0";
    for (const plain of [false, true]) {
      if (plain) view.toggleText();
      const details = view.viewport.querySelector("details");
      const summary = details.querySelector("summary");
      const label = summary.querySelector("span");
      const quote = details.querySelector("blockquote");
      assert.equal(details.open, true);
      assert.equal(getComputedStyle(label).display, "none");
      assert.equal(summary.offsetHeight, quote.offsetHeight);
      assert.ok(summary.offsetHeight > 0);
      assert.equal(getComputedStyle(summary, "::before").width, "1px");
      quote.click();
      assert.equal(details.open, true);
      summary.click();
      assert.equal(details.open, false);
      assert.ok(label.getBoundingClientRect().width > 0);
      label.click();
      assert.equal(details.open, true);
      assert.equal(getComputedStyle(label).display, "none");
    }
  });
  it("folds a nested quote independently from its parent", async () => {
    await fs.writeFile(
      file,
      "Subject: Replies\nContent-Type: text/html\n\n<blockquote>One<blockquote>Two</blockquote></blockquote>",
    );
    const view = await open();
    const [outer, inner] = view.viewport.querySelectorAll("details");
    assert.equal(outer.open && inner.open, true);
    inner.querySelector("summary").click();
    assert.equal(outer.open, true);
    assert.equal(inner.open, false);
    outer.querySelector("summary").click();
    assert.equal(outer.open, false);
    outer.querySelector("summary").click();
    assert.equal(inner.open, false);
  });

  function commands(target) {
    return lumine.contextMenu
      .templateForElement(target)
      .map((item) => item.command)
      .filter(Boolean);
  }
  it("only offers Copy for a selection in the clicked area of the same view", async (t) => {
    const view = await open();
    const subject = view.header.querySelector("h1");
    const paragraph = view.viewport.querySelector("p");
    const selection = view.element.ownerDocument.getSelection();
    const write = t.mock.method(lumine.clipboard, "write", () => {});
    selection.removeAllRanges();
    assert.ok(!commands(subject).includes("core:copy"));
    assert.ok(!commands(paragraph).includes("core:copy"));
    view.element.style.cssText = "position:absolute;width:700px;height:520px;top:0;left:0";
    selection.selectAllChildren(paragraph);
    assert.deepEqual(commands(paragraph).slice(0, 2), ["core:copy", "core:select-all"]);
    assert.ok(!commands(subject).includes("core:copy"));
    lumine.commands.dispatch(paragraph, "core:copy");
    assert.deepEqual(globalThis.callArgs(write), [[paragraph.textContent]]);
    selection.collapseToEnd();
    assert.ok(!commands(paragraph).includes("core:copy"));
    lumine.commands.dispatch(subject, "core:select-all");
    assert.ok(commands(subject).includes("core:copy"));
    assert.ok(!commands(paragraph).includes("core:copy"));
    assert.ok(!selection.toString().includes("Hello team"));
    lumine.commands.dispatch(paragraph, "core:select-all");
    assert.ok(selection.toString().includes("Hello team"));
    assert.ok(!selection.toString().includes(subject.textContent));
    selection.removeAllRanges();
  });
  it("dispatches scoped commands and restores view preferences without serializing content", async (t) => {
    const view = await open();
    const subject = view.header.querySelector("h1");
    assert.equal(view.header.querySelector("button:not(.eml-file):not(.eml-load-images)"), null);
    assert.deepEqual(commands(subject), [
      "eml-preview:copy-subject",
      "core:select-all",
      "eml-preview:open-source",
      "eml-preview:toggle-plain-text",
      "eml-preview:toggle-headers",
      "eml-preview:save-all-attachments",
      "eml-preview:print",
    ]);
    const write = t.mock.method(lumine.clipboard, "write", () => {});
    lumine.commands.dispatch(subject, "eml-preview:copy-subject");
    assert.deepEqual(globalThis.callArgs(write), [["Riverside footbridge review"]]);
    const bodyCommands = ["core:select-all", "eml-preview:print"];
    assert.deepEqual(commands(view.viewport.querySelector("td")), bodyCommands);
    assert.deepEqual(commands(view.viewport), bodyCommands);
    lumine.commands.dispatch(subject, "eml-preview:toggle-plain-text");
    assert.ok(view.element.querySelector(".eml-text"));
    assert.deepEqual(commands(view.viewport.querySelector(".eml-text")), bodyCommands);
    assert.ok(commands(view.header).includes("eml-preview:toggle-plain-text"));
    lumine.commands.dispatch(view.header, "eml-preview:toggle-headers");
    assert.ok(view.element.querySelector(".eml-raw").textContent.includes("Message-ID"));
    assert.equal(view.element.querySelector(".eml-raw").hidden, false);
    assert.ok(!JSON.stringify(view.serialize()).includes("Riverside"));
    const copy = view.copy();
    try {
      await copy.ready;
      assert.notEqual(copy.element, view.element);
      assert.equal(copy.plain && copy.headers, true);
    } finally {
      copy.destroy();
    }
  });
  it("renders untrusted markup without network access, scripts, styles or file links", async () => {
    await fs.writeFile(
      file,
      'Subject: Safe\nContent-Type: text/html\n\n<script>bad()</script><style>*{display:none}</style><img src="https://example.org/a"><iframe src="file:///"></iframe><a href="file:///x">File</a><a href="javascript:bad()">Bad</a><b style="color:red" onclick="bad()">Hello</b>',
    );
    const view = await open();
    const body = view.element.querySelector(".eml-body");
    assert.equal(
      body.querySelectorAll("script,style,img,iframe,[href],[role=link],[style],[onclick]").length,
      0,
    );
    assert.equal(body.querySelector("b").textContent, "Hello");
    assert.ok(view.element.querySelector(".eml-notice").textContent.includes("1 image"));
  });
  it("saves the clicked inline image and keeps header actions out of its context menu", async (t) => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    await fs.writeFile(
      file,
      [
        "Subject: Images",
        "Content-Type: multipart/related; boundary=m",
        "",
        "--m",
        "Content-Type: text/html",
        "",
        '<p>Document</p><img src="cid:first"><a href="https://example.org/"><img draggable="true" src="cid:second"></a>',
        ...["first", "second"].flatMap((id) => [
          "--m",
          "Content-Type: image/png",
          "Content-ID: <" + id + ">",
          'Content-Disposition: inline; filename="' + id + '.png"',
          "Content-Transfer-Encoding: base64",
          "",
          png.toString("base64"),
        ]),
        "--m--",
        "",
      ].join("\r\n"),
    );
    const view = await open();
    const images = view.viewport.querySelectorAll("img");
    assert.equal(images.length, 2);
    assert.ok(commands(images[1]).includes("eml-preview:copy-link-address"));
    assert.ok(!commands(images[1]).includes("eml-preview:copy-link-text"));
    assert.ok(!commands(images[1]).includes("eml-preview:copy-image-address"));
    for (const image of images) expectDragBlocked(image);
    const visit = t.mock.method(view, "visit", () => {});
    images[1].click();
    assert.deepEqual(globalThis.callArgs(visit), [["https://example.org/"]]);
    assert.equal(
      lumine.contextMenu
        .templateForElement(view.viewport.querySelector("p"))
        .some((row) => row.command === "eml-preview:save-image-as"),
      false,
    );
    await saveImage(t.mock, view, images[1], "second.png", png);
  });
  it("keeps local inline images and attached messages", async () => {
    await fs.writeFile(
      file,
      'Subject: Files\nContent-Type: multipart/related; boundary=m\n\n--m\nContent-Type: text/html\n\n<img src="cid:test">\n--m\nContent-Type: image/png\nContent-ID: <test>\nContent-Transfer-Encoding: base64\n\niVBORw0KGgo=\n--m\nContent-Type: message/rfc822\nContent-Disposition: attachment\n\nSubject: Child\n\nHello\n--m--\n',
    );
    const view = await open();
    assert.match(view.element.querySelector("img").src, /^data:image\/png;base64,/);
    assert.match(view.message.attachments[1].name, /\.eml$/);
    assert.ok(view.message.attachments[1].content.toString().includes("Subject: Child"));
  });
  it("keeps the message bar pinned and uses the full width of a wide pane", async () => {
    const source = await fs.readFile(file, "utf8");
    await fs.writeFile(
      file,
      source.replace("<p>Hello team,</p>", "<p>Hello team,</p>".repeat(300)),
    );
    const view = await open();
    view.element.style.cssText = "position:absolute; width:1600px; height:600px; top:0; left:0";
    await conditionPromise(() => lumine.scrollbars.getGeometry(view.viewport)?.canScrollVertically);
    assert.equal(lumine.scrollbars.getGeometry(view.viewport).layout, "overlay");
    const body = view.viewport.querySelector(".eml-body");
    assert.ok(body.clientWidth > 1500);
    const fileRow = view.header.querySelector(".eml-file");
    const top = fileRow.getBoundingClientRect().top;
    const before = body.getBoundingClientRect().top;
    view.viewport.scrollTop = 500;
    assert.equal(view.serialize().scrollTop, 500);
    assert.equal(fileRow.getBoundingClientRect().top, top);
    assert.equal(body.getBoundingClientRect().top, before - 500);
    view.toggleHeaders();
    assert.equal(view.viewport.scrollTop, 500);
    assert.equal(view.header.querySelector(".eml-raw").hidden, false);
    assert.ok(view.header.querySelector(".eml-raw").clientHeight > 0);
    view.toggleHeaders();
    assert.equal(view.header.querySelector(".eml-raw").clientHeight, 0);
    assert.equal(view.viewport.scrollTop, 500);
  });
  it("limits the bar in a small split and scrolls long metadata separately", async () => {
    const recipients = Array(80).fill("Design Team <team@example.org>").join(", ");
    await fs.writeFile(file, "Subject: Long\nTo: " + recipients + "\n\n" + "Line\n".repeat(300));
    const view = await open();
    view.element.style.cssText = "position:absolute; width:320px; height:300px; top:0; left:0";
    await conditionPromise(() => view.header.scrollHeight > view.header.clientHeight);
    assert.ok(view.viewport.clientHeight >= 150);
    assert.ok(view.header.scrollWidth <= view.header.clientWidth);
    view.header.scrollTop = 100;
    assert.equal(view.header.scrollTop, 100);
    assert.equal(view.viewport.scrollTop, 0);
  });
  it("applies wheel settings to the message and the header independently", async () => {
    lumine.config.set("core.smoothScrolling", false);
    lumine.config.set("core.wheelScrollMultiplier", 0.5);
    const recipients = Array(80).fill("Design Team <team@example.org>").join(", ");
    await fs.writeFile(file, "Subject: Long\nTo: " + recipients + "\n\n" + "Line\n".repeat(300));
    const view = await open();
    view.element.style.cssText = "position:absolute; width:320px; height:300px; top:0; left:0";
    await waitForFrames(() => view.header.scrollHeight > view.header.clientHeight + 60);
    for (const port of [view.header, view.viewport]) {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
      port.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
      await (port === view.header ? view.headerNavigation : view.bodyNavigation).finished;
      assert.equal(port.scrollTop, 60);
      assert.equal(view.viewport.scrollTop, port === view.header ? 0 : 60);
      assert.equal(view.header.scrollTop, 60);
    }
  });
  for (const retain of [true, false])
    it(`preserves the offset across a hidden reload (retained layout: ${retain})`, async () => {
      await fs.writeFile(file, "Subject: Long\n\n" + "Line\n".repeat(300));
      const view = await open();
      assert.ok(view.element.hasAttribute("data-retain-pane-layout"));
      if (!retain) view.element.removeAttribute("data-retain-pane-layout");
      const pane = lumine.workspace.paneForItem(view);
      const moved = new Promise((resolve) =>
        view.viewport.addEventListener("scroll", resolve, { once: true }),
      );
      view.viewport.scrollTop = 500;
      await moved;
      const other = await lumine.workspace.open();
      assert.equal(view.viewport.checkVisibility(), false);
      const active = document.activeElement;
      view.focus();
      assert.equal(document.activeElement, active);
      assert.equal(view.serialize().scrollTop, 500);
      view.reload();
      await view.ready;
      assert.equal(view.serialize().scrollTop, 500);
      pane.activateItem(view);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      assert.equal(view.viewport.scrollTop, 500);
      view.focus();
      assert.equal(document.activeElement, view.content);
      lumine.commands.dispatch(view.content, "core:move-to-top");
      assert.equal(view.viewport.scrollTop, 0);
      other.destroy();
    });
  it("opens a split beside the source and follows edits", async () => {
    const editor = await lumine.workspace.open(file, { opener: "text-editor" });
    lumine.commands.dispatch(editor.getElement(), "eml-preview:toggle");
    await conditionPromise(
      () => lumine.workspace.getCenter().getPanes().length === 2,
      "split",
      1200,
    );
    const view = lumine.workspace.getPaneItems().find((item) => item !== editor);
    await view.ready;
    assert.equal(view.editor, editor);
    editor.setText("Subject: Edited\n\nBody");
    await conditionPromise(
      () => view.element.querySelector("h1")?.textContent === "Edited",
      "edited",
      1200,
    );
    await editor.save();
    lumine.commands.dispatch(editor.getElement(), "eml-preview:toggle");
    await conditionPromise(() => view.destroyed, "destroyed", 1200);
  });
  it("keeps generated names local and never overwrites an existing attachment", async () => {
    const { safeName, saveAll } = require("../../lib/message");
    assert.equal(safeName("../folder\\résumé.pdf", "file"), "résumé.pdf");
    assert.equal(safeName("NUL.txt", "file"), "file.txt");
    const entry = { name: "test.txt", content: Buffer.from("content") };
    await fs.writeFile(path.join(dir, "test.txt"), "original");
    await saveAll(dir, [entry, entry]);
    assert.equal(await fs.readFile(path.join(dir, "test.txt"), "utf8"), "original");
    assert.equal(await fs.readFile(path.join(dir, "test (2).txt"), "utf8"), "content");
  });
  it("decodes international headings, quoted-printable text and attachment names", async (t) => {
    await fs.writeFile(
      file,
      [
        "Subject: =?UTF-8?Q?Za=C5=BC=C3=B3=C5=82=C4=87?=",
        'Content-Type: multipart/mixed; boundary="m"',
        "",
        "--m",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: quoted-printable",
        "",
        "=C5=81=C3=B3d=C5=BA",
        "> Previous message",
        "--m",
        "Content-Type: application/pdf",
        "Content-Disposition: attachment;",
        " filename*=UTF-8''plan-%C5%82.pdf",
        "Content-Transfer-Encoding: base64",
        "",
        "JVBERi0=",
        "--m--",
        "",
      ].join("\r\n"),
    );
    const view = await open();
    assert.equal(view.element.querySelector("h1").textContent, "Zażółć");
    assert.ok(view.element.querySelector(".eml-body").textContent.includes("Łódź"));
    assert.ok(view.element.querySelector("blockquote").textContent.includes("Previous message"));
    assert.equal(view.message.attachments[0].name, "plan-ł.pdf");
    const host = lumine.workspace.getWindowForElement(view.element);
    const choose = t.mock.method(host, "showOpenDialog", async () => ({ filePaths: [dir] }));
    await view.saveAttachments();
    assert.deepEqual(globalThis.callArgs(choose), [
      [
        {
          defaultPath: path.dirname(file),
          properties: ["openDirectory", "createDirectory"],
        },
      ],
    ]);
    assert.equal(await fs.readFile(path.join(dir, "plan-ł.pdf"), "utf8"), "%PDF-");
  });
  it("restores a serialized view and observes changes on disk", async () => {
    const view = await open();
    view.toggleHeaders();
    const state = view.serialize();
    await view.close();
    const restored = await lumine.deserializers.deserialize(state);
    await lumine.workspace.open(restored);
    await restored.ready;
    assert.equal(restored.headers, true);
    await fs.writeFile(file, "Subject: Changed\n\nNew");
    await conditionPromise(
      () => restored.element.querySelector("h1")?.textContent === "Changed",
      "file update",
    );
    await fs.unlink(file);
    await conditionPromise(() => restored.getFileState() === "removed", "removed message");
    await fs.writeFile(file, "Subject: Restored\n\nContent");
    await conditionPromise(
      () => restored.element.querySelector("h1")?.textContent === "Restored",
      "file recreation",
    );
  });
  it("releases the temporary attachment when its last tab closes", async () => {
    const view = await open();
    view.header.querySelector(".eml-filename").click();
    await conditionPromise(
      () => lumine.workspace.getActivePaneItem() !== view,
      "attachment opened",
    );
    const item = lumine.workspace.getActivePaneItem();
    assert.notEqual(item.getPath(), file);
    const target = item.getPath();
    assert.ok((await fs.readFile(target, "utf8")).includes("deck,3.20"));
    await lumine.workspace.paneForItem(item).destroyItem(item);
    await conditionPromise(() => !require("node:fs").existsSync(target), "temporary file cleanup");
  });
  it("uses the right-clicked attachment for menu actions independently of focus", async (t) => {
    const source = await fs.readFile(file, "utf8");
    await fs.writeFile(
      file,
      source.replace(
        "--review--",
        [
          "--review",
          "Content-Type: text/plain",
          'Content-Disposition: attachment; filename="second.txt"',
          "",
          "Second file",
          "--review--",
        ].join("\n"),
      ),
    );
    const view = await open();
    const rows = view.header.querySelectorAll(".eml-file");
    assert.equal(rows.length, 2);
    assert.equal(view.header.querySelector(".eml-files .btn"), null);
    rows[0].focus();
    const target = rows[1].querySelector(".eml-muted");
    const menu = lumine.contextMenu.templateForEvent({ target });
    assert.deepEqual(
      menu.filter((row) => row.command).map((row) => row.command),
      [
        "eml-preview:open-attachment",
        "eml-preview:copy-file-name",
        "eml-preview:save-attachment-as",
        "eml-preview:save-all-attachments",
      ],
    );
    const write = t.mock.method(lumine.clipboard, "write", () => {});
    lumine.commands.dispatch(target, "eml-preview:copy-file-name");
    assert.deepEqual(globalThis.callArgs(write), [["second.txt"]]);
    const host = lumine.workspace.getWindowForElement(view.element);
    const savePath = path.join(dir, "saved.txt");
    const show = t.mock.method(host, "showSaveDialog", async () => ({ filePath: savePath }));
    lumine.commands.dispatch(target, "eml-preview:save-attachment-as");
    assert.deepEqual(globalThis.callArgs(show), [
      [
        {
          defaultPath: path.join(path.dirname(file), "second.txt"),
        },
      ],
    ]);
    await conditionPromise(() => require("node:fs").existsSync(savePath), "saved attachment");
    assert.equal((await fs.readFile(savePath, "utf8")).trim(), "Second file");
    const openFile = t.mock.method(view, "openAttachment", () => {});
    lumine.commands.dispatch(target, "eml-preview:open-attachment");
    assert.deepEqual(globalThis.callArgs(openFile), [[view.message.attachments[1]]]);
    view.toggleText();
    lumine.commands.dispatch(target, "eml-preview:open-attachment");
    assert.equal(openFile.mock.callCount(), 1);
  });
  it("offers saving for unsupported attachment types without executing them", async (t) => {
    const source = await fs.readFile(file, "utf8");
    await fs.writeFile(file, source.replaceAll("survey.csv", "program.exe"));
    const view = await open();
    const host = lumine.workspace.getWindowForElement(view.element);
    const save = t.mock.method(host, "showSaveDialog", async () => ({ canceled: true }));
    const row = view.header.querySelector(".eml-file");
    const openFile = t.mock.method(view, "openAttachment", () => {});
    lumine.commands.dispatch(row, "eml-preview:open-attachment");
    row.click();
    assert.equal(openFile.mock.callCount(), 0);
    assert.deepEqual(globalThis.callArgs(save), [
      [
        {
          defaultPath: path.join(path.dirname(file), "program.exe"),
        },
      ],
    ]);
  });
  it("loads remote images only on request, reuses them in this message and retries failures", async (t) => {
    const https = require("node:https");
    const { Readable } = require("node:stream");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    let fail = true;
    const get = t.mock.method(https, "get", (url, options, resolve) => {
      const response = Readable.from([png]);
      response.statusCode = fail ? 404 : 200;
      response.headers = { "content-type": "image/png" };
      resolve(response);
      return response;
    });
    const source = await fs.readFile(file, "utf8");
    await fs.writeFile(
      file,
      source.replace(
        "<p>Hello team,</p>",
        '<img src="https://example.org/a.png" alt="Logo"><img src="https://example.org/a.png">',
      ),
    );
    const view = await open();
    assert.equal(get.mock.callCount(), 0);
    const load = view.header.querySelector(".eml-load-images");
    assert.equal(load.textContent, "Load images");
    load.click();
    await conditionPromise(() => load.textContent === "Retry", "retry action", 1700);
    assert.equal(get.mock.callCount(), 1);
    fail = false;
    load.click();
    await conditionPromise(
      () => !view.header.querySelector(".eml-notice"),
      "remote image decode",
      1700,
    );
    assert.equal(get.mock.callCount(), 2);
    assert.equal(view.viewport.querySelectorAll('img[src^="data:image/png"]').length, 2);
    assert.equal(view.viewport.querySelector("img").alt, "Logo");
    const write = t.mock.method(lumine.clipboard, "write", () => {});
    const image = view.viewport.querySelector("img");
    assert.ok(commands(image).includes("eml-preview:copy-image-address"));
    lumine.commands.dispatch(image, "eml-preview:copy-image-address");
    assert.deepEqual(globalThis.callArgs(write), [["https://example.org/a.png"]]);
    for (const image of view.viewport.querySelectorAll("img")) expectDragBlocked(image);
    view.toggleText();
    view.toggleText();
    assert.equal(view.viewport.querySelectorAll("img").length, 2);
    expectDragBlocked(view.viewport.querySelector("img"));
    await saveImage(t.mock, view, view.viewport.querySelector("img"), "a.png", png);
    await copyImage(t.mock, view, view.viewport.querySelector("img"));
    assert.equal(get.mock.callCount(), 2);
    view.reload();
    await view.ready;
    assert.equal(view.viewport.querySelector("img"), null);
    assert.equal(get.mock.callCount(), 2);
  });
  it("does not offer to load images from local files, private hosts or invalid sources", async () => {
    const images = [
      "file:///logo.png",
      "http://127.0.0.1/logo",
      "https://[::1]/",
      "http://printer.local/",
      "cid:missing",
      "https://user:pass@example.org/",
    ];
    await fs.writeFile(
      file,
      "Subject: Unavailable\nContent-Type: text/html\n\n" +
        images.map((src) => '<img src="' + src + '">').join(""),
    );
    const view = await open();
    assert.ok(view.header.querySelector(".eml-notice").textContent.includes("6 images blocked"));
    assert.equal(view.header.querySelector(".eml-load-images"), null);
  });
  it("checks remote destinations again after redirects and rejects private DNS answers", async (t) => {
    const https = require("node:https");
    const dns = require("node:dns");
    const { Readable } = require("node:stream");
    const get = t.mock.method(https, "get", (_url, _options, resolve) => {
      const response = Readable.from([]);
      response.statusCode = 302;
      response.headers = { location: "https://127.0.0.1/image" };
      resolve(response);
      return response;
    });
    await fs.writeFile(
      file,
      'Subject: Remote\nContent-Type: text/html\n\n<img src="https://example.org/a.png">',
    );
    const view = await open();
    const load = view.header.querySelector(".eml-load-images");
    load.click();
    await conditionPromise(() => load.textContent === "Retry", "rejected redirect");
    assert.equal(get.mock.callCount(), 1);
    const options = get.mock.calls.at(0).arguments[1];
    assert.equal(options.agent, false);
    assert.equal(options.headers, undefined);
    t.mock.method(dns, "lookup", (_host, _options, callback) =>
      callback(null, [{ address: "192.168.1.1", family: 4 }]),
    );
    const error = await new Promise((resolve) => options.lookup("example.org", {}, resolve));
    assert.ok(error.message.includes("Local"));
    assert.equal(view.viewport.querySelector("img"), null);
  });
  it("retires open views and registrations on deactivation", async () => {
    const view = await open();
    await lumine.packages.deactivatePackage("eml-preview");
    await conditionPromise(() => view.isDestroyed(), "preview cleanup");
    assert.equal(
      lumine.workspace.getAvailablePathOpeners(file).some((c) => c.id === "eml-preview"),
      false,
    );
    await lumine.packages.activatePackage("eml-preview");
    assert.equal((await open()).isDestroyed(), false);
  });
});
