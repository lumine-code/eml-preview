const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

describe("EML Preview", () => {
  let file, dir;
  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("eml-preview");
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "eml-spec-"));
    const folder = path.join(dir, "Mail [2]");
    await fs.mkdir(folder);
    file = path.join(folder, "Review [2].EML");
    await fs.copyFile(path.join(__dirname, "fixtures", "review.eml"), file);
  });
  afterEach(async () => {
    for (const pane of lumine.workspace.getPanes()) await pane.destroyItems();
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function open() {
    const view = await lumine.workspace.open(file);
    await view.ready;
    expect(view.message).withContext(view.element.textContent.slice(0, 120)).toBeTruthy();
    return view;
  }

  it("navigates rendered attachments and reopens nested replies without opening files", async () => {
    const view = await open();
    const main = lumine.packages.getActivePackage("eml-preview").mainModule;
    const adapter = main.provideNavigationAdapter();
    expect(adapter.handlesItem(view)).toBe(true);
    let outline;
    const lease = adapter.observeHeaders(view, (rows) => (outline = rows));
    try {
      expect(outline.map((entry) => entry.text)).toEqual(["Headers", "Attachments", "Body"]);
      expect(outline[1].children[0].text).toBe("survey.csv");
      const quote = view.viewport.querySelector("details");
      quote.open = false;
      adapter.navigateTo(view, outline[2].children[0], { focus: false });
      expect(quote.open).toBe(true);
      view.toggleText();
      expect(outline[2].children[0].element).toBe(view.viewport.querySelector("details"));
    } finally {
      lease.dispose();
    }
  });
  it("exposes fresh snapshots for message tools and invalidates them after edits", async () => {
    const view = await open();
    const service = lumine.packages.getActivePackage("eml-preview").mainModule.provideMessage();
    expect(service.itemForTarget(view.header.querySelector("h1"))).toBe(view);
    const initial = await service.getSource(view);
    expect(Buffer.isBuffer(initial.source)).toBe(true);
    const editor = await service.openSource(view);
    expect(initial.isCurrent()).toBe(false);
    editor.setText("Subject: Unpublished\n\nDraft");
    const draft = await service.getSource(view);
    expect(draft.source).toBe(editor.getText());
    editor.undo();
    expect(draft.isCurrent()).toBe(false);
  });

  function expectDragBlocked(image) {
    expect(image.draggable).toBe(false);
    const event = new DragEvent("dragstart", { bubbles: true, cancelable: true });
    image.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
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

  async function copyImage(view, image) {
    const menu = lumine.contextMenu.templateForElement(image);
    expect(menu.find((item) => item.command === "eml-preview:copy-image")?.label).toBe(
      "Copy Image",
    );
    const write = spyOn(lumine.clipboard, "writeImage").and.resolveTo();
    const copy = spyOn(view, "copyImage").and.callThrough();
    lumine.commands.dispatch(image, "eml-preview:copy-image");
    await copy.calls.mostRecent().returnValue;
    expect(write).toHaveBeenCalledTimes(1);
    const png = write.calls.mostRecent().args[0];
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(png.readUInt32BE(16)).toBe(image.naturalWidth);
    expect(png.readUInt32BE(20)).toBe(image.naturalHeight);
    return png;
  }

  it("copies the full image as PNG even when the displayed JPEG is scaled down", async () => {
    const { view, image } = await openJpeg();
    image.style.width = "8px";
    const png = await copyImage(view, image);
    const result = document.createElement("img");
    result.src = "data:image/png;base64," + png.toString("base64");
    await result.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(result, 0, 0);
    expect(ctx.getImageData(0, 0, 1, 1).data[0]).toBeGreaterThan(240);
    expect(commands(view.viewport)).not.toContain("eml-preview:copy-image");
  });

  it("does not overwrite the clipboard when the message changes during decoding", async () => {
    const { view, image } = await openJpeg();
    const write = spyOn(lumine.clipboard, "writeImage").and.resolveTo();
    const pending = view.copyImage(image);
    view.paint();
    await pending;
    expect(write).not.toHaveBeenCalled();
  });

  it("offers a temporary image tab only while the image editor service is connected", async () => {
    const { view, image, jpeg } = await openJpeg();
    const command = "eml-preview:open-in-image-editor";
    expect(commands(image)).not.toContain(command);
    await lumine.packages.activatePackage("image-editor");
    let item;
    try {
      expect(commands(image).slice(0, 3)).toEqual([
        command,
        "eml-preview:copy-image",
        "eml-preview:save-image-as",
      ]);
      const openImage = spyOn(view, "openInImageEditor").and.callThrough();
      lumine.commands.dispatch(image, command);
      item = await openImage.calls.mostRecent().returnValue;
      expect(item.isTemporary()).toBe(true);
      expect(item.getPath()).toBeNull();
      expect(item.getTitle()).toBe("bridge.jpg");
      expect(item.getDataUrl()).toBe(jpeg);
      expect(lumine.workspace.paneForItem(item)).toBe(lumine.workspace.paneForItem(view));
    } finally {
      item?.destroy();
      await lumine.packages.deactivatePackage("image-editor");
    }
    expect(commands(image)).not.toContain(command);
    expect(commands(image)).toContain("eml-preview:copy-image");
  });

  async function saveImage(view, image, expectedName, data) {
    const menu = lumine.contextMenu.templateForEvent({ target: image });
    expect(menu.find((item) => item.command === "eml-preview:save-image-as")?.label).toBe(
      "Save Image As…",
    );
    expect(menu.some((item) => item.command === "eml-preview:toggle-headers")).toBe(false);
    expect(menu.some((item) => item.command === "eml-preview:toggle-plain-text")).toBe(false);
    expect(menu.some((item) => item.command === "eml-preview:save-all-attachments")).toBe(false);
    const output = path.join(dir, "exported.png");
    const host = lumine.workspace.getWindowForElement(view.element);
    const dialog = spyOn(host, "showSaveDialog").and.resolveTo({ filePath: output });
    const save = spyOn(view, "saveAttachments").and.callThrough();
    lumine.commands.dispatch(image, "eml-preview:save-image-as");
    expect(dialog).toHaveBeenCalledOnceWith({
      defaultPath: path.join(path.dirname(file), expectedName),
    });
    await save.calls.mostRecent().returnValue;
    expect((await fs.readFile(output)).equals(data)).toBe(true);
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
    expect(
      fields.map((field) => [...field.querySelectorAll("a")].map((link) => link.href)),
    ).toEqual([
      ["mailto:ana@example.org"],
      ["mailto:rui@example.org", "mailto:ari@example.org"],
      ["mailto:team@example.org"],
      ["mailto:review@example.org"],
      ["mailto:reply@example.org"],
    ]);
    expect(fields.map((field) => field.firstElementChild.textContent.trim())).toEqual([
      "From",
      "To",
      "Cc",
      "Bcc",
      "Reply to",
    ]);
    const values = fields.map((field) =>
      field.querySelector(".eml-address").getBoundingClientRect(),
    );
    expect(values[0].width).toBeGreaterThan(0);
    for (let i = 1; i < values.length; i++) {
      expect(values[i].top).toBeGreaterThanOrEqual(values[i - 1].bottom);
      expect(values[i].left).toBe(values[0].left);
    }
  });
  it("links each complete display name and mailbox and requests confirmation once", async () => {
    await fs.writeFile(
      file,
      "From: Ana Novak <ana+review@example.org>\nTo: Team: Sam <sam@example.org>, Jo <jo@example.org>;\n\nHello",
    );
    const view = await open();
    const links = [...view.header.querySelectorAll(".eml-address a")];
    expect(links.map((node) => node.textContent)).toEqual([
      "Ana Novak <ana+review@example.org>",
      "Sam <sam@example.org>",
      "Jo <jo@example.org>",
    ]);
    const host = lumine.workspace.getWindowForElement(view.element);
    const confirm = spyOn(host, "confirm").and.resolveTo(0);
    const openLink = spyOn(lumine.shell, "openExternal").and.resolveTo();
    links[0].click();
    await flushMicrotasks();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(openLink).not.toHaveBeenCalled();
    confirm.and.resolveTo(1);
    links[0].click();
    await flushMicrotasks();
    expect(openLink).toHaveBeenCalledOnceWith("mailto:ana+review@example.org");
  });
  it("copies only the clicked mailbox without selecting text or opening a mail app", async () => {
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
    const write = spyOn(lumine.clipboard, "write");
    const visit = spyOn(view, "visit");
    const links = [...view.header.querySelectorAll(".eml-address a")];
    links[0].focus();
    view.element.ownerDocument.getSelection().removeAllRanges();
    for (const target of [...links, view.viewport.querySelector("b")]) {
      const menu = lumine.contextMenu.templateForElement(target);
      expect(menu.find((item) => item.command === command)?.label).toBe("Copy Email Address");
      expect(menu.some((item) => item.command === "core:copy")).toBe(false);
      lumine.commands.dispatch(target, command);
    }
    expect(write.calls.allArgs()).toEqual([
      ["ana+review@example.org"],
      ["sam@example.org"],
      ["jo@example.org"],
      ["copy@example.org"],
      ["private@example.org"],
      ["reply@example.org"],
      ["contact+test@example.org"],
    ]);
    expect(visit).not.toHaveBeenCalled();
    expect(commands(view.header.querySelector("h1"))).not.toContain(command);
    expect(commands(view.viewport.querySelector("a:last-of-type"))).not.toContain(command);
  });
  it("copies the clicked web address separately from its label and confirms browser opens", async () => {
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
    const confirm = spyOn(host, "confirm").and.resolveTo(0);
    const external = spyOn(lumine.shell, "openExternal").and.resolveTo();
    const write = spyOn(lumine.clipboard, "write");
    const url = "https://example.org/report?lang=pl&item=2#files";
    const menu = lumine.contextMenu.templateForElement(target);
    expect(menu.find((item) => item.command === "eml-preview:copy-link-address")?.label).toBe(
      "Copy Link Address",
    );
    expect(commands(target).slice(0, 3)).toEqual([
      "eml-preview:open-link-in-browser",
      "eml-preview:copy-link-address",
      "eml-preview:copy-link-text",
    ]);
    for (const link of other) expect(commands(link)).not.toContain("eml-preview:copy-link-address");
    lumine.commands.dispatch(target, "eml-preview:copy-link-address");
    lumine.commands.dispatch(target, "eml-preview:copy-link-text");
    expect(write.calls.allArgs()).toEqual([[url], ["View report"]]);
    expect(confirm).not.toHaveBeenCalled();
    lumine.commands.dispatch(target, "eml-preview:open-link-in-browser");
    await flushMicrotasks();
    expect(confirm.calls.mostRecent().args[0].detail).toBe(url);
    expect(external).not.toHaveBeenCalled();
    confirm.and.resolveTo(1);
    lumine.commands.dispatch(target, "eml-preview:open-link-in-browser");
    await flushMicrotasks();
    expect(external).toHaveBeenCalledOnceWith(url);
  });
  it("recognizes plain text URLs in quoted replies and leaves punctuation outside", async () => {
    await fs.writeFile(
      file,
      "Subject: Text\n\nVisit https://example.org.\n> See (http://example.org/note?x=3#part).\n> Skip https://user:pass@example.org.",
    );
    const view = await open();
    const links = view.viewport.querySelectorAll("a");
    expect(links.length).toBe(2);
    expect(links[0].textContent).toBe("https://example.org");
    expect(commands(links[0])).not.toContain("eml-preview:copy-link-text");
    expect(links[1].closest("blockquote")).toBeTruthy();
    const write = spyOn(lumine.clipboard, "write");
    lumine.commands.dispatch(links[1], "eml-preview:copy-link-address");
    expect(write).toHaveBeenCalledOnceWith("http://example.org/note?x=3#part");
  });
  it("uses live Lumine icons for virtual attachments and releases old rows", async () => {
    const view = await open();
    const title = view.header.querySelector(".eml-filename");
    expect(title.classList.contains("icon")).toBe(true);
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
      expect(title.classList.contains("icon")).toBe(false);
      expect(view.header.querySelector(".eml-filename").classList.contains("icon-eml-survey")).toBe(
        true,
      );
    } finally {
      provider.dispose();
    }
    await conditionPromise(() => !view.header.querySelector(".icon-eml-survey"), "icon fallback");
  });
  it("uses the default path opener and keeps the text editor available", async () => {
    const choices = lumine.workspace.getAvailablePathOpeners(file);
    expect(choices[0].id).toBe("eml-preview");
    expect(choices.some((c) => c.id === "text-editor")).toBe(true);
    const view = await open();
    expect(view.element.querySelector("h1").textContent).toBe("Riverside footbridge review");
    expect(view.element.querySelectorAll("td").length).toBe(6);
    expect(view.element.querySelector("details").open).toBe(true);
    expect(view.getMetadata()[0].rows[1].value).toBe(1);
    expect(view.message.attachments[0].content.toString()).toContain("deck,3.20");
    expect(getComputedStyle(view.header.querySelector(".eml-raw")).display).toBe("none");
    expect(await lumine.workspace.open(file)).toBe(view);
    const editor = await view.openSource();
    expect(editor.getPath()).toBe(file);
    expect(editor.getText()).toContain("multipart/mixed");
    expect(view.editor).toBe(editor);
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
      expect(details.open).toBe(true);
      expect(getComputedStyle(label).display).toBe("none");
      expect(summary.offsetHeight).toBe(quote.offsetHeight);
      expect(summary.offsetHeight).toBeGreaterThan(0);
      expect(getComputedStyle(summary, "::before").width).toBe("1px");
      quote.click();
      expect(details.open).toBe(true);
      summary.click();
      expect(details.open).toBe(false);
      expect(label.getBoundingClientRect().width).toBeGreaterThan(0);
      label.click();
      expect(details.open).toBe(true);
      expect(getComputedStyle(label).display).toBe("none");
    }
  });
  it("folds a nested quote independently from its parent", async () => {
    await fs.writeFile(
      file,
      "Subject: Replies\nContent-Type: text/html\n\n<blockquote>One<blockquote>Two</blockquote></blockquote>",
    );
    const view = await open();
    const [outer, inner] = view.viewport.querySelectorAll("details");
    expect(outer.open && inner.open).toBe(true);
    inner.querySelector("summary").click();
    expect(outer.open).toBe(true);
    expect(inner.open).toBe(false);
    outer.querySelector("summary").click();
    expect(outer.open).toBe(false);
    outer.querySelector("summary").click();
    expect(inner.open).toBe(false);
  });

  function commands(target) {
    return lumine.contextMenu
      .templateForElement(target)
      .map((item) => item.command)
      .filter(Boolean);
  }
  it("only offers Copy for a selection in the clicked area of the same view", async () => {
    const view = await open();
    const subject = view.header.querySelector("h1");
    const paragraph = view.viewport.querySelector("p");
    const selection = view.element.ownerDocument.getSelection();
    const write = spyOn(lumine.clipboard, "write");
    selection.removeAllRanges();
    expect(commands(subject)).not.toContain("core:copy");
    expect(commands(paragraph)).not.toContain("core:copy");
    view.element.style.cssText = "position:absolute;width:700px;height:520px;top:0;left:0";
    selection.selectAllChildren(paragraph);
    expect(commands(paragraph).slice(0, 2)).toEqual(["core:copy", "core:select-all"]);
    expect(commands(subject)).not.toContain("core:copy");
    lumine.commands.dispatch(paragraph, "core:copy");
    expect(write).toHaveBeenCalledOnceWith(paragraph.textContent);
    selection.collapseToEnd();
    expect(commands(paragraph)).not.toContain("core:copy");
    lumine.commands.dispatch(subject, "core:select-all");
    expect(commands(subject)).toContain("core:copy");
    expect(commands(paragraph)).not.toContain("core:copy");
    expect(selection.toString()).not.toContain("Hello team");
    lumine.commands.dispatch(paragraph, "core:select-all");
    expect(selection.toString()).toContain("Hello team");
    expect(selection.toString()).not.toContain(subject.textContent);
    selection.removeAllRanges();
  });
  it("dispatches scoped commands and restores view preferences without serializing content", async () => {
    const view = await open();
    const subject = view.header.querySelector("h1");
    expect(view.header.querySelector("button:not(.eml-file):not(.eml-load-images)")).toBeNull();
    expect(commands(subject)).toEqual([
      "eml-preview:copy-subject",
      "core:select-all",
      "eml-preview:open-source",
      "eml-preview:toggle-plain-text",
      "eml-preview:toggle-headers",
      "eml-preview:save-all-attachments",
      "eml-preview:print",
    ]);
    const write = spyOn(lumine.clipboard, "write");
    lumine.commands.dispatch(subject, "eml-preview:copy-subject");
    expect(write).toHaveBeenCalledOnceWith("Riverside footbridge review");
    const bodyCommands = ["core:select-all", "eml-preview:print"];
    expect(commands(view.viewport.querySelector("td"))).toEqual(bodyCommands);
    expect(commands(view.viewport)).toEqual(bodyCommands);
    lumine.commands.dispatch(subject, "eml-preview:toggle-plain-text");
    expect(view.element.querySelector(".eml-text")).toBeTruthy();
    expect(commands(view.viewport.querySelector(".eml-text"))).toEqual(bodyCommands);
    expect(commands(view.header)).toContain("eml-preview:toggle-plain-text");
    lumine.commands.dispatch(view.header, "eml-preview:toggle-headers");
    expect(view.element.querySelector(".eml-raw").textContent).toContain("Message-ID");
    expect(view.element.querySelector(".eml-raw").hidden).toBe(false);
    expect(JSON.stringify(view.serialize())).not.toContain("Riverside");
    const copy = view.copy();
    try {
      await copy.ready;
      expect(copy.element).not.toBe(view.element);
      expect(copy.plain && copy.headers).toBe(true);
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
    expect(
      body.querySelectorAll("script,style,img,iframe,[href],[role=link],[style],[onclick]").length,
    ).toBe(0);
    expect(body.querySelector("b").textContent).toBe("Hello");
    expect(view.element.querySelector(".eml-notice").textContent).toContain("1 image");
  });
  it("saves the clicked inline image and keeps header actions out of its context menu", async () => {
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
    expect(images.length).toBe(2);
    expect(commands(images[1])).toContain("eml-preview:copy-link-address");
    expect(commands(images[1])).not.toContain("eml-preview:copy-link-text");
    expect(commands(images[1])).not.toContain("eml-preview:copy-image-address");
    for (const image of images) expectDragBlocked(image);
    const visit = spyOn(view, "visit");
    images[1].click();
    expect(visit).toHaveBeenCalledOnceWith("https://example.org/");
    expect(
      lumine.contextMenu
        .templateForElement(view.viewport.querySelector("p"))
        .some((row) => row.command === "eml-preview:save-image-as"),
    ).toBe(false);
    await saveImage(view, images[1], "second.png", png);
  });
  it("keeps local inline images and attached messages", async () => {
    await fs.writeFile(
      file,
      'Subject: Files\nContent-Type: multipart/related; boundary=m\n\n--m\nContent-Type: text/html\n\n<img src="cid:test">\n--m\nContent-Type: image/png\nContent-ID: <test>\nContent-Transfer-Encoding: base64\n\niVBORw0KGgo=\n--m\nContent-Type: message/rfc822\nContent-Disposition: attachment\n\nSubject: Child\n\nHello\n--m--\n',
    );
    const view = await open();
    expect(view.element.querySelector("img").src).toMatch(/^data:image\/png;base64,/);
    expect(view.message.attachments[1].name).toMatch(/\.eml$/);
    expect(view.message.attachments[1].content.toString()).toContain("Subject: Child");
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
    expect(lumine.scrollbars.getGeometry(view.viewport).layout).toBe("overlay");
    const body = view.viewport.querySelector(".eml-body");
    expect(body.clientWidth).toBeGreaterThan(1500);
    const fileRow = view.header.querySelector(".eml-file");
    const top = fileRow.getBoundingClientRect().top;
    const before = body.getBoundingClientRect().top;
    view.viewport.scrollTop = 500;
    expect(view.serialize().scrollTop).toBe(500);
    expect(fileRow.getBoundingClientRect().top).toBe(top);
    expect(body.getBoundingClientRect().top).toBe(before - 500);
    view.toggleHeaders();
    expect(view.viewport.scrollTop).toBe(500);
    expect(view.header.querySelector(".eml-raw").hidden).toBe(false);
    expect(view.header.querySelector(".eml-raw").clientHeight).toBeGreaterThan(0);
    view.toggleHeaders();
    expect(view.header.querySelector(".eml-raw").clientHeight).toBe(0);
    expect(view.viewport.scrollTop).toBe(500);
  });
  it("limits the bar in a small split and scrolls long metadata separately", async () => {
    const recipients = Array(80).fill("Design Team <team@example.org>").join(", ");
    await fs.writeFile(file, "Subject: Long\nTo: " + recipients + "\n\n" + "Line\n".repeat(300));
    const view = await open();
    view.element.style.cssText = "position:absolute; width:320px; height:300px; top:0; left:0";
    await conditionPromise(() => view.header.scrollHeight > view.header.clientHeight);
    expect(view.viewport.clientHeight).toBeGreaterThanOrEqual(150);
    expect(view.header.scrollWidth).toBeLessThanOrEqual(view.header.clientWidth);
    view.header.scrollTop = 100;
    expect(view.header.scrollTop).toBe(100);
    expect(view.viewport.scrollTop).toBe(0);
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
    expect(view.editor).toBe(editor);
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
    const { safeName, saveAll } = require("../lib/message");
    expect(safeName("../folder\\résumé.pdf", "file")).toBe("résumé.pdf");
    expect(safeName("NUL.txt", "file")).toBe("file.txt");
    const entry = { name: "test.txt", content: Buffer.from("content") };
    await fs.writeFile(path.join(dir, "test.txt"), "original");
    await saveAll(dir, [entry, entry]);
    expect(await fs.readFile(path.join(dir, "test.txt"), "utf8")).toBe("original");
    expect(await fs.readFile(path.join(dir, "test (2).txt"), "utf8")).toBe("content");
  });
  it("decodes international headings, quoted-printable text and attachment names", async () => {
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
    expect(view.element.querySelector("h1").textContent).toBe("Zażółć");
    expect(view.element.querySelector(".eml-body").textContent).toContain("Łódź");
    expect(view.element.querySelector("blockquote").textContent).toContain("Previous message");
    expect(view.message.attachments[0].name).toBe("plan-ł.pdf");
    const host = lumine.workspace.getWindowForElement(view.element);
    const choose = spyOn(host, "showOpenDialog").and.resolveTo({ filePaths: [dir] });
    await view.saveAttachments();
    expect(choose).toHaveBeenCalledOnceWith({
      defaultPath: path.dirname(file),
      properties: ["openDirectory", "createDirectory"],
    });
    expect(await fs.readFile(path.join(dir, "plan-ł.pdf"), "utf8")).toBe("%PDF-");
  });
  it("restores a serialized view and observes changes on disk", async () => {
    const view = await open();
    view.toggleHeaders();
    const state = view.serialize();
    await view.close();
    const restored = await lumine.deserializers.deserialize(state);
    await lumine.workspace.open(restored);
    await restored.ready;
    expect(restored.headers).toBe(true);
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
    expect(item.getPath()).not.toBe(file);
    const target = item.getPath();
    expect(await fs.readFile(target, "utf8")).toContain("deck,3.20");
    await lumine.workspace.paneForItem(item).destroyItem(item);
    await conditionPromise(() => !require("node:fs").existsSync(target), "temporary file cleanup");
  });
  it("uses the right-clicked attachment for menu actions independently of focus", async () => {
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
    expect(rows.length).toBe(2);
    expect(view.header.querySelector(".eml-files .btn")).toBeNull();
    rows[0].focus();
    const target = rows[1].querySelector(".eml-muted");
    const menu = lumine.contextMenu.templateForEvent({ target });
    expect(menu.filter((row) => row.command).map((row) => row.command)).toEqual([
      "eml-preview:open-attachment",
      "eml-preview:copy-file-name",
      "eml-preview:save-attachment-as",
      "eml-preview:save-all-attachments",
    ]);
    const write = spyOn(lumine.clipboard, "write");
    lumine.commands.dispatch(target, "eml-preview:copy-file-name");
    expect(write).toHaveBeenCalledOnceWith("second.txt");
    const host = lumine.workspace.getWindowForElement(view.element);
    const savePath = path.join(dir, "saved.txt");
    const show = spyOn(host, "showSaveDialog").and.resolveTo({ filePath: savePath });
    lumine.commands.dispatch(target, "eml-preview:save-attachment-as");
    expect(show).toHaveBeenCalledOnceWith({
      defaultPath: path.join(path.dirname(file), "second.txt"),
    });
    await conditionPromise(() => require("node:fs").existsSync(savePath), "saved attachment");
    expect((await fs.readFile(savePath, "utf8")).trim()).toBe("Second file");
    const openFile = spyOn(view, "openAttachment");
    lumine.commands.dispatch(target, "eml-preview:open-attachment");
    expect(openFile).toHaveBeenCalledOnceWith(view.message.attachments[1]);
    view.toggleText();
    lumine.commands.dispatch(target, "eml-preview:open-attachment");
    expect(openFile).toHaveBeenCalledTimes(1);
  });
  it("offers saving for unsupported attachment types without executing them", async () => {
    const source = await fs.readFile(file, "utf8");
    await fs.writeFile(file, source.replaceAll("survey.csv", "program.exe"));
    const view = await open();
    const host = lumine.workspace.getWindowForElement(view.element);
    const save = spyOn(host, "showSaveDialog").and.resolveTo({ canceled: true });
    const row = view.header.querySelector(".eml-file");
    const openFile = spyOn(view, "openAttachment");
    lumine.commands.dispatch(row, "eml-preview:open-attachment");
    row.click();
    expect(openFile).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnceWith({
      defaultPath: path.join(path.dirname(file), "program.exe"),
    });
  });
  it("loads remote images only on request, reuses them in this message and retries failures", async () => {
    const https = require("node:https");
    const { Readable } = require("node:stream");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    let fail = true;
    const get = spyOn(https, "get").and.callFake((url, options, resolve) => {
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
    expect(get).not.toHaveBeenCalled();
    const load = view.header.querySelector(".eml-load-images");
    expect(load.textContent).toBe("Load images");
    load.click();
    await conditionPromise(() => load.textContent === "Retry", "retry action", 1700);
    expect(get).toHaveBeenCalledTimes(1);
    fail = false;
    load.click();
    await conditionPromise(
      () => !view.header.querySelector(".eml-notice"),
      "remote image decode",
      1700,
    );
    expect(get).toHaveBeenCalledTimes(2);
    expect(view.viewport.querySelectorAll('img[src^="data:image/png"]').length).toBe(2);
    expect(view.viewport.querySelector("img").alt).toBe("Logo");
    const write = spyOn(lumine.clipboard, "write");
    const image = view.viewport.querySelector("img");
    expect(commands(image)).toContain("eml-preview:copy-image-address");
    lumine.commands.dispatch(image, "eml-preview:copy-image-address");
    expect(write).toHaveBeenCalledOnceWith("https://example.org/a.png");
    for (const image of view.viewport.querySelectorAll("img")) expectDragBlocked(image);
    view.toggleText();
    view.toggleText();
    expect(view.viewport.querySelectorAll("img").length).toBe(2);
    expectDragBlocked(view.viewport.querySelector("img"));
    await saveImage(view, view.viewport.querySelector("img"), "a.png", png);
    await copyImage(view, view.viewport.querySelector("img"));
    expect(get).toHaveBeenCalledTimes(2);
    view.reload();
    await view.ready;
    expect(view.viewport.querySelector("img")).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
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
    expect(view.header.querySelector(".eml-notice").textContent).toContain("6 images blocked");
    expect(view.header.querySelector(".eml-load-images")).toBeNull();
  });
  it("checks remote destinations again after redirects and rejects private DNS answers", async () => {
    const https = require("node:https");
    const dns = require("node:dns");
    const { Readable } = require("node:stream");
    const get = spyOn(https, "get").and.callFake((_url, _options, resolve) => {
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
    expect(get).toHaveBeenCalledTimes(1);
    const options = get.calls.first().args[1];
    expect(options.agent).toBe(false);
    expect(options.headers).toBeUndefined();
    spyOn(dns, "lookup").and.callFake((_host, _options, done) =>
      done(null, [{ address: "192.168.1.1", family: 4 }]),
    );
    const error = await new Promise((resolve) => options.lookup("example.org", {}, resolve));
    expect(error.message).toContain("Local");
    expect(view.viewport.querySelector("img")).toBeNull();
  });
  it("retires open views and registrations on deactivation", async () => {
    const view = await open();
    await lumine.packages.deactivatePackage("eml-preview");
    await conditionPromise(() => view.isDestroyed(), "preview cleanup");
    expect(lumine.workspace.getAvailablePathOpeners(file).some((c) => c.id === "eml-preview")).toBe(
      false,
    );
    await lumine.packages.activatePackage("eml-preview");
    expect((await open()).isDestroyed()).toBe(false);
  });
});
