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
    file = path.join(dir, "Review [2].EML");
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
    expect(view.element.querySelector("details").open).toBe(false);
    expect(view.getMetadata()[0].rows[1].value).toBe(1);
    expect(view.message.attachments[0].content.toString()).toContain("deck,3.20");
    expect(getComputedStyle(view.header.querySelector(".eml-raw")).display).toBe("none");
    expect(await lumine.workspace.open(file)).toBe(view);
    const editor = await view.openSource();
    expect(editor.getPath()).toBe(file);
    expect(editor.getText()).toContain("multipart/mixed");
    expect(view.editor).toBe(editor);
  });
  it("dispatches scoped commands and restores view preferences without serializing content", async () => {
    const view = await open();
    lumine.commands.dispatch(view.element, "eml-preview:toggle-plain-text");
    expect(view.element.querySelector(".eml-text")).toBeTruthy();
    lumine.commands.dispatch(view.element, "eml-preview:toggle-headers");
    expect(view.element.querySelector(".eml-raw").textContent).toContain("Message-ID");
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
    spyOn(host, "showOpenDialog").and.resolveTo({ filePaths: [dir] });
    await view.saveAll();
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
    await view.openAttachment(view.message.attachments[0]);
    const item = lumine.workspace.getActivePaneItem();
    expect(item.getPath()).not.toBe(file);
    const target = item.getPath();
    expect(await fs.readFile(target, "utf8")).toContain("deck,3.20");
    await lumine.workspace.paneForItem(item).destroyItem(item);
    await conditionPromise(() => !require("node:fs").existsSync(target), "temporary file cleanup");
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
